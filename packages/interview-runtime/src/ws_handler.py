"""WebSocket handler orchestrating a full interview session."""

import asyncio
import base64
import json
import logging
import time

from fastapi import WebSocket, WebSocketDisconnect

from .auth import verify_token
from .bedrock import BedrockClient
from .config import settings
from .polly import PollyClient
from .session import InterviewSession, SessionState
from .transcribe import TranscribeStreamingClient

logger = logging.getLogger(__name__)


class InterviewWSHandler:
    """Orchestrates a WebSocket-based interview session.

    Protocol:
        Client -> Server messages (JSON):
            {"type": "start", "interview_type": "behavioral"|"technical", "context": "..."}
            {"type": "audio", "data": "<base64 audio chunk>"}
            {"type": "end_answer"}
            {"type": "pause"}
            {"type": "resume"}
            {"type": "end_session"}

        Server -> Client messages (JSON):
            {"type": "session_started", "session_id": "..."}
            {"type": "question", "text": "...", "index": N}
            {"type": "audio", "data": "<base64 TTS audio>", "format": "mp3"}
            {"type": "transcript_partial", "text": "..."}
            {"type": "transcript_final", "text": "..."}
            {"type": "feedback", "text": "..."}
            {"type": "report", "text": "..."}
            {"type": "session_ended", "state": "..."}
            {"type": "error", "message": "..."}
    """

    def __init__(self) -> None:
        self._bedrock = BedrockClient()
        self._polly = PollyClient()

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

        try:
            while True:
                raw = await websocket.receive_text()
                msg = json.loads(raw)
                msg_type = msg.get("type", "")

                if msg_type == "start":
                    session = InterviewSession(
                        user_id=user_id,
                        interview_type=msg.get("interview_type", "behavioral"),
                    )
                    session.metadata["context"] = msg.get("context", "")
                    session.start()

                    await websocket.send_json(
                        {"type": "session_started", "session_id": session.session_id}
                    )

                    # Generate and send first question
                    await self._send_next_question(websocket, session)

                elif msg_type == "audio" and session and not session.is_terminal:
                    if session.state != SessionState.IN_PROGRESS:
                        continue

                    # Initialize transcribe on first audio chunk
                    if transcribe_client is None:
                        transcribe_client = TranscribeStreamingClient()
                        await transcribe_client.start_stream()
                        transcribe_task = asyncio.create_task(
                            self._process_transcripts(websocket, transcribe_client)
                        )

                    # Decode and feed audio
                    audio_data = base64.b64decode(msg["data"])
                    await transcribe_client.feed_audio(audio_data)

                elif msg_type == "end_answer" and session:
                    if transcribe_client and transcribe_client.is_active:
                        final_transcript = await transcribe_client.stop_stream()

                        # Wait for transcript processing to finish
                        if transcribe_task:
                            await asyncio.wait_for(transcribe_task, timeout=5.0)
                            transcribe_task = None

                        # Use accumulated transcript
                        if not final_transcript:
                            final_transcript = transcribe_client.transcript

                        await websocket.send_json(
                            {"type": "transcript_final", "text": final_transcript}
                        )

                        # Record answer and generate feedback
                        if session.current_question:
                            session.current_question.answer_transcript = final_transcript
                            session.current_question.completed_at = time.time()

                            feedback = await asyncio.get_event_loop().run_in_executor(
                                None,
                                lambda: self._bedrock.generate_feedback(
                                    session.current_question.question_text,
                                    final_transcript,
                                    session.interview_type,
                                ),
                            )
                            session.current_question.feedback = feedback

                            await websocket.send_json(
                                {"type": "feedback", "text": feedback}
                            )

                        # Reset transcribe for next question
                        transcribe_client = None

                    # Send next question if under limit
                    if (
                        session.current_question_index + 1
                        < settings.max_questions_per_session
                    ):
                        await self._send_next_question(websocket, session)
                    else:
                        await self._end_session(websocket, session)

                elif msg_type == "pause" and session:
                    session.pause()
                    await websocket.send_json({"type": "session_paused"})

                elif msg_type == "resume" and session:
                    session.resume()
                    await websocket.send_json({"type": "session_resumed"})

                elif msg_type == "end_session" and session:
                    if transcribe_client and transcribe_client.is_active:
                        await transcribe_client.stop_stream()
                    await self._end_session(websocket, session)
                    break

        except WebSocketDisconnect:
            logger.info("WebSocket disconnected for user=%s", user_id)
            if session and not session.is_terminal:
                session.cancel()
        except json.JSONDecodeError as e:
            await websocket.send_json({"type": "error", "message": f"Invalid JSON: {e}"})
        except Exception as e:
            logger.exception("Unexpected error in WS handler")
            await websocket.send_json({"type": "error", "message": str(e)})
            if session and not session.is_terminal:
                session.cancel()
        finally:
            if transcribe_client and transcribe_client.is_active:
                await transcribe_client.stop_stream()
            if transcribe_task and not transcribe_task.done():
                transcribe_task.cancel()

    async def _send_next_question(
        self, websocket: WebSocket, session: InterviewSession
    ) -> None:
        """Generate and send the next interview question with TTS audio."""
        previous = [q.question_text for q in session.questions]
        context = session.metadata.get("context", "")

        # Generate question (CPU-bound, run in executor)
        question_text = await asyncio.get_event_loop().run_in_executor(
            None,
            lambda: self._bedrock.generate_question(
                session.interview_type, previous, context
            ),
        )

        session.add_question(question_text)

        # Send question text
        await websocket.send_json(
            {
                "type": "question",
                "text": question_text,
                "index": session.current_question_index,
            }
        )

        # Generate TTS and send audio
        audio_bytes = await asyncio.get_event_loop().run_in_executor(
            None, lambda: self._polly.synthesize(question_text)
        )

        if audio_bytes:
            await websocket.send_json(
                {
                    "type": "audio",
                    "data": base64.b64encode(audio_bytes).decode(),
                    "format": settings.polly_output_format,
                }
            )

    async def _end_session(
        self, websocket: WebSocket, session: InterviewSession
    ) -> None:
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
            report = await asyncio.get_event_loop().run_in_executor(
                None,
                lambda: self._bedrock.generate_session_report(
                    session.interview_type, qa_list
                ),
            )
            await websocket.send_json({"type": "report", "text": report})

        await websocket.send_json(
            {"type": "session_ended", "state": session.state.value}
        )

    async def _process_transcripts(
        self, websocket: WebSocket, transcribe_client: TranscribeStreamingClient
    ) -> None:
        """Background task: read transcript results and send to client."""
        try:
            async for result in transcribe_client.process_stream():
                if result.is_partial:
                    await websocket.send_json(
                        {"type": "transcript_partial", "text": result.text}
                    )
                else:
                    await websocket.send_json(
                        {"type": "transcript_final", "text": result.text}
                    )
        except Exception as e:
            logger.error("Transcript processing error: %s", e)
