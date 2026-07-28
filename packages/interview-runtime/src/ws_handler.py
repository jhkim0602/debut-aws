"""WebSocket handler orchestrating a full interview session.

Integrates session management, checkpoint/resume, backpressure,
and AWS service clients for a complete interview runtime.
"""

import asyncio
import base64
import json
import logging
import time

from fastapi import WebSocket, WebSocketDisconnect

from .auth import verify_token
from .backpressure import BackpressureGuard
from .bedrock import BedrockClient
from .config import settings
from .metrics import LatencyTimer, metrics
from .polly import PollyClient
from .session import InterviewSession, SessionState
from .session_manager import SessionManager
from .transcribe import TranscribeStreamingClient

logger = logging.getLogger(__name__)


class InterviewWSHandler:
    """Orchestrates a WebSocket-based interview session.

    Protocol:
        Client -> Server messages (JSON):
            {"type": "start", "interview_type": "behavioral"|"technical", "context": "..."}
            {"type": "resume", "session_id": "..."}
            {"type": "audio", "data": "<base64 audio chunk>"}
            {"type": "end_answer"}
            {"type": "pause"}
            {"type": "unpause"}
            {"type": "end_session"}
            {"type": "list_resumable"}

        Server -> Client messages (JSON):
            {"type": "session_started", "session_id": "...", "resumed": false}
            {"type": "session_restored", "session_id": "...", "state": "...", "question_count": N}
            {"type": "question", "text": "...", "index": N}
            {"type": "question_chunk", "text": "...", "index": N}
            {"type": "audio", "data": "<base64 TTS audio>", "format": "mp3"}
            {"type": "transcript_partial", "text": "..."}
            {"type": "transcript_final", "text": "..."}
            {"type": "feedback", "text": "..."}
            {"type": "feedback_chunk", "text": "..."}
            {"type": "report", "text": "..."}
            {"type": "session_ended", "state": "..."}
            {"type": "session_paused"}
            {"type": "session_resumed"}
            {"type": "checkpoint_saved", "session_id": "..."}
            {"type": "resumable_sessions", "sessions": [...]}
            {"type": "error", "message": "..."}
    """

    def __init__(self, session_manager: SessionManager | None = None) -> None:
        self._bedrock = BedrockClient()
        self._polly = PollyClient()
        self._session_manager = session_manager or SessionManager()

    @property
    def session_manager(self) -> SessionManager:
        """Access the session manager for testing."""
        return self._session_manager

    async def handle(self, websocket: WebSocket, token: str) -> None:
        """Handle a WebSocket connection for an interview session."""
        # Authenticate
        try:
            claims = await verify_token(token)
            user_id = claims.get("sub", "unknown")
        except Exception as e:
            await websocket.close(code=4001, reason=f"Authentication failed: {e}")
            return

        await websocket.accept()
        logger.info("WebSocket connected for user=%s", user_id)

        session: InterviewSession | None = None
        transcribe_client: TranscribeStreamingClient | None = None
        transcribe_task: asyncio.Task | None = None
        guard = BackpressureGuard(
            max_pending=settings.outbound_buffer_size,
            high_watermark=settings.outbound_high_watermark,
            low_watermark=settings.outbound_low_watermark,
        )

        async def send_msg(data: dict) -> None:
            """Send a message with backpressure guard."""
            if guard.should_send(data):
                await websocket.send_json(data)

        try:
            while True:
                raw = await websocket.receive_text()
                msg = json.loads(raw)
                msg_type = msg.get("type", "")

                if msg_type == "start":
                    session = self._session_manager.create_session(
                        user_id=user_id,
                        interview_type=msg.get("interview_type", "behavioral"),
                    )
                    session.metadata["context"] = msg.get("context", "")
                    session.start()

                    await send_msg(
                        {
                            "type": "session_started",
                            "session_id": session.session_id,
                            "resumed": False,
                        }
                    )

                    # Save initial checkpoint
                    await self._session_manager.checkpoint_session(
                        session.session_id
                    )

                    # Generate and send first question
                    await self._send_next_question(send_msg, session)

                elif msg_type == "resume":
                    # Resume from checkpoint
                    resume_session_id = msg.get("session_id", "")
                    restored = await self._session_manager.restore_session(
                        resume_session_id, user_id
                    )
                    if restored:
                        session = restored
                        # If paused, transition back to in_progress
                        if session.state == SessionState.PAUSED:
                            session.resume()

                        await send_msg(
                            {
                                "type": "session_restored",
                                "session_id": session.session_id,
                                "state": session.state.value,
                                "question_count": len(session.questions),
                                "current_question_index": session.current_question_index,
                                "interview_type": session.interview_type,
                            }
                        )

                        # If the last question was unanswered, re-send it
                        if (
                            session.current_question
                            and not session.current_question.answer_transcript
                        ):
                            await send_msg(
                                {
                                    "type": "question",
                                    "text": session.current_question.question_text,
                                    "index": session.current_question_index,
                                }
                            )
                            # Re-send audio for current question
                            await self._send_tts(
                                send_msg,
                                session.current_question.question_text,
                            )
                    else:
                        await send_msg(
                            {
                                "type": "error",
                                "message": f"Cannot resume session: {resume_session_id}",
                            }
                        )

                elif msg_type == "list_resumable":
                    sessions = (
                        await self._session_manager.get_resumable_sessions(user_id)
                    )
                    await send_msg(
                        {"type": "resumable_sessions", "sessions": sessions}
                    )

                elif msg_type == "audio" and session and not session.is_terminal:
                    if session.state != SessionState.IN_PROGRESS:
                        continue

                    self._session_manager.record_activity(session.session_id)

                    # Initialize transcribe on first audio chunk
                    if transcribe_client is None:
                        transcribe_client = TranscribeStreamingClient()
                        await transcribe_client.start_stream()
                        transcribe_task = asyncio.create_task(
                            self._process_transcripts(send_msg, transcribe_client)
                        )

                    # Decode and feed audio
                    audio_data = base64.b64decode(msg["data"])
                    await transcribe_client.feed_audio(audio_data)

                elif msg_type == "end_answer" and session:
                    self._session_manager.record_activity(session.session_id)

                    if transcribe_client and transcribe_client.is_active:
                        final_transcript = await transcribe_client.stop_stream()

                        # Wait for transcript processing to finish
                        if transcribe_task:
                            try:
                                await asyncio.wait_for(transcribe_task, timeout=5.0)
                            except asyncio.TimeoutError:
                                pass
                            transcribe_task = None

                        # Use accumulated transcript
                        if not final_transcript:
                            final_transcript = transcribe_client.transcript

                        await send_msg(
                            {"type": "transcript_final", "text": final_transcript}
                        )

                        # Record answer and generate feedback
                        if session.current_question:
                            session.current_question.answer_transcript = (
                                final_transcript
                            )
                            session.current_question.completed_at = time.time()

                            # Store in conversation history
                            self._session_manager.append_conversation(
                                session.session_id, "user", final_transcript
                            )

                            await self._send_feedback(
                                send_msg, session, final_transcript
                            )

                        # Reset transcribe for next question
                        transcribe_client = None

                    # Checkpoint after each Q&A exchange
                    await self._session_manager.checkpoint_session(
                        session.session_id
                    )
                    await send_msg(
                        {
                            "type": "checkpoint_saved",
                            "session_id": session.session_id,
                        }
                    )

                    # Send next question if under limit
                    if (
                        session.current_question_index + 1
                        < settings.max_questions_per_session
                    ):
                        await self._send_next_question(send_msg, session)
                    else:
                        await self._end_session(send_msg, session)

                elif msg_type == "pause" and session:
                    session.pause()
                    await self._session_manager.checkpoint_session(
                        session.session_id
                    )
                    await send_msg({"type": "session_paused"})

                elif msg_type == "unpause" and session:
                    session.resume()
                    self._session_manager.record_activity(session.session_id)
                    await send_msg({"type": "session_resumed"})

                elif msg_type == "end_session" and session:
                    if transcribe_client and transcribe_client.is_active:
                        await transcribe_client.stop_stream()
                    await self._end_session(send_msg, session)
                    break

        except WebSocketDisconnect:
            logger.info("WebSocket disconnected for user=%s", user_id)
            if session and not session.is_terminal:
                # Save checkpoint on disconnect so user can resume
                await self._session_manager.checkpoint_session(
                    session.session_id
                )
                # Mark as paused (not cancelled) so resume is possible
                if session.state == SessionState.IN_PROGRESS:
                    session.pause()
                    await self._session_manager.checkpoint_session(
                        session.session_id
                    )
                logger.info(
                    "Session %s checkpointed on disconnect (state=%s)",
                    session.session_id,
                    session.state.value,
                )
        except json.JSONDecodeError as e:
            await send_msg({"type": "error", "message": f"Invalid JSON: {e}"})
        except Exception as e:
            logger.exception("Unexpected error in WS handler")
            try:
                await send_msg({"type": "error", "message": str(e)})
            except Exception:
                pass
            if session and not session.is_terminal:
                await self._session_manager.checkpoint_session(
                    session.session_id
                )
                session.cancel()
        finally:
            if transcribe_client and transcribe_client.is_active:
                await transcribe_client.stop_stream()
            if transcribe_task and not transcribe_task.done():
                transcribe_task.cancel()

    async def _send_next_question(
        self, send_msg, session: InterviewSession
    ) -> None:
        """Generate and send the next interview question with TTS audio."""
        previous = [q.question_text for q in session.questions]
        context = session.metadata.get("context", "")

        if settings.bedrock_streaming_enabled:
            await self._send_question_streaming(send_msg, session, previous, context)
        else:
            await self._send_question_sync(send_msg, session, previous, context)

    async def _send_question_streaming(
        self,
        send_msg,
        session: InterviewSession,
        previous: list[str],
        context: str,
    ) -> None:
        """Generate question with streaming and send chunks to client."""
        with LatencyTimer(metrics, "question_generation_total"):
            streaming_resp = await asyncio.get_event_loop().run_in_executor(
                None,
                lambda: self._bedrock.generate_question_streaming(
                    session.interview_type, previous, context
                ),
            )

            # Stream text chunks to client
            full_text = ""
            for chunk in streaming_resp.iter_chunks():
                full_text += chunk
                await send_msg(
                    {
                        "type": "question_chunk",
                        "text": chunk,
                        "index": session.current_question_index + 1,
                    }
                )

        question_text = full_text or streaming_resp.full_text
        session.add_question(question_text)

        # Store in conversation history
        self._session_manager.append_conversation(
            session.session_id, "assistant", question_text
        )

        # Send complete question
        await send_msg(
            {
                "type": "question",
                "text": question_text,
                "index": session.current_question_index,
            }
        )

        # Generate TTS and send audio
        await self._send_tts(send_msg, question_text)

    async def _send_question_sync(
        self,
        send_msg,
        session: InterviewSession,
        previous: list[str],
        context: str,
    ) -> None:
        """Generate question synchronously (fallback path)."""
        with LatencyTimer(metrics, "question_generation_total"):
            question_text = await asyncio.get_event_loop().run_in_executor(
                None,
                lambda: self._bedrock.generate_question(
                    session.interview_type, previous, context
                ),
            )

        session.add_question(question_text)

        # Store in conversation history
        self._session_manager.append_conversation(
            session.session_id, "assistant", question_text
        )

        await send_msg(
            {
                "type": "question",
                "text": question_text,
                "index": session.current_question_index,
            }
        )

        # Generate TTS and send audio
        await self._send_tts(send_msg, question_text)

    async def _send_tts(self, send_msg, text: str) -> None:
        """Generate TTS audio and send to client."""
        with LatencyTimer(metrics, "tts_total"):
            audio_bytes = await asyncio.get_event_loop().run_in_executor(
                None, lambda: self._polly.synthesize(text)
            )

        if audio_bytes:
            await send_msg(
                {
                    "type": "audio",
                    "data": base64.b64encode(audio_bytes).decode(),
                    "format": settings.polly_output_format,
                }
            )

    async def _send_feedback(
        self,
        send_msg,
        session: InterviewSession,
        answer: str,
    ) -> None:
        """Generate and send feedback, using streaming if enabled."""
        question_text = session.current_question.question_text

        if settings.bedrock_streaming_enabled:
            with LatencyTimer(metrics, "feedback_generation_total"):
                streaming_resp = await asyncio.get_event_loop().run_in_executor(
                    None,
                    lambda: self._bedrock.generate_feedback_streaming(
                        question_text, answer, session.interview_type
                    ),
                )

                full_feedback = ""
                for chunk in streaming_resp.iter_chunks():
                    full_feedback += chunk
                    await send_msg({"type": "feedback_chunk", "text": chunk})

            feedback = full_feedback or streaming_resp.full_text
        else:
            with LatencyTimer(metrics, "feedback_generation_total"):
                feedback = await asyncio.get_event_loop().run_in_executor(
                    None,
                    lambda: self._bedrock.generate_feedback(
                        question_text, answer, session.interview_type
                    ),
                )

        session.current_question.feedback = feedback

        # Store feedback in conversation history
        self._session_manager.append_conversation(
            session.session_id, "assistant", feedback
        )

        await send_msg({"type": "feedback", "text": feedback})

    async def _end_session(self, send_msg, session: InterviewSession) -> None:
        """Complete the session and send a summary report."""
        session.complete()

        # Build Q&A list for report
        qa_list = [
            {
                "question": q.question_text,
                "answer": q.answer_transcript,
                "feedback": q.feedback,
            }
            for q in session.questions
            if q.answer_transcript
        ]

        if qa_list:
            with LatencyTimer(metrics, "report_generation_total"):
                report = await asyncio.get_event_loop().run_in_executor(
                    None,
                    lambda: self._bedrock.generate_session_report(
                        session.interview_type, qa_list
                    ),
                )
            await send_msg({"type": "report", "text": report})

        await send_msg(
            {"type": "session_ended", "state": session.state.value}
        )

        # Final checkpoint and cleanup
        await self._session_manager.end_session(session.session_id)

    async def _process_transcripts(
        self, send_msg, transcribe_client: TranscribeStreamingClient
    ) -> None:
        """Background task: read transcript results and send to client."""
        try:
            async for result in transcribe_client.process_stream():
                if result.is_partial:
                    await send_msg(
                        {"type": "transcript_partial", "text": result.text}
                    )
                else:
                    await send_msg(
                        {"type": "transcript_final", "text": result.text}
                    )
        except Exception as e:
            logger.error("Transcript processing error: %s", e)
