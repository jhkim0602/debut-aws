"""AWS Bedrock client for interview question generation and feedback.

Supports both synchronous invoke and streaming responses for low-latency
interaction during live interviews.
"""

import json
import logging
from collections.abc import AsyncIterator

import boto3

from .config import settings
from .metrics import LatencyTimer, metrics

logger = logging.getLogger(__name__)

_SYSTEM_PROMPT_QUESTION = """당신은 한국어 모의 면접관입니다.
지원자에게 면접 질문을 생성해 주세요.
면접 유형: {interview_type}
질문은 명확하고 구체적이어야 하며, 한국어로 작성해 주세요.
이전 질문 목록이 있다면 중복되지 않는 새로운 질문을 생성하세요."""

_SYSTEM_PROMPT_FEEDBACK = """당신은 한국어 모의 면접 피드백 전문가입니다.
지원자의 답변에 대해 건설적인 피드백을 한국어로 제공해 주세요.
피드백은 다음을 포함해야 합니다:
1. 답변의 강점
2. 개선할 수 있는 부분
3. 구체적인 개선 제안
간결하되 실질적인 도움이 되는 피드백을 작성하세요."""


class BedrockClient:
    """Bedrock Claude client for interview question generation and feedback.

    Provides both sync (invoke_model) and streaming (invoke_model_with_response_stream)
    interfaces for production use.
    """

    def __init__(self, client: object | None = None) -> None:
        self._client = client or boto3.client(
            "bedrock-runtime", region_name=settings.aws_region
        )
        self._model_id = settings.bedrock_model_id

    def _invoke(self, system: str, user_message: str, max_tokens: int = 1024) -> str:
        """Invoke Bedrock Claude model and return the text response."""
        body = json.dumps(
            {
                "anthropic_version": "bedrock-2023-05-31",
                "max_tokens": max_tokens,
                "system": system,
                "messages": [{"role": "user", "content": user_message}],
            }
        )

        with LatencyTimer(metrics, "bedrock_invoke"):
            response = self._client.invoke_model(
                modelId=self._model_id,
                contentType="application/json",
                accept="application/json",
                body=body,
            )

        result = json.loads(response["body"].read())
        return result["content"][0]["text"]

    def _invoke_streaming(
        self, system: str, user_message: str, max_tokens: int = 1024
    ) -> "StreamingResponse":
        """Invoke Bedrock with streaming response.

        Returns a StreamingResponse that yields text chunks as they arrive.
        This provides lower time-to-first-token for real-time interactions.
        """
        body = json.dumps(
            {
                "anthropic_version": "bedrock-2023-05-31",
                "max_tokens": max_tokens,
                "stream": True,
                "system": system,
                "messages": [{"role": "user", "content": user_message}],
            }
        )

        with LatencyTimer(metrics, "bedrock_stream_start") as timer:
            response = self._client.invoke_model_with_response_stream(
                modelId=self._model_id,
                contentType="application/json",
                accept="application/json",
                body=body,
            )

        return StreamingResponse(response, timer.duration_ms)

    def generate_question(
        self,
        interview_type: str,
        previous_questions: list[str] | None = None,
        context: str = "",
    ) -> str:
        """Generate a new interview question in Korean.

        Args:
            interview_type: "behavioral" or "technical"
            previous_questions: List of already-asked questions to avoid repetition
            context: Additional context (e.g., job role, tech stack)

        Returns:
            Generated question text in Korean.
        """
        system = _SYSTEM_PROMPT_QUESTION.format(interview_type=interview_type)

        parts = []
        if context:
            parts.append(f"맥락: {context}")
        if previous_questions:
            parts.append("이전 질문들:\n" + "\n".join(f"- {q}" for q in previous_questions))
        parts.append("새로운 면접 질문 1개를 생성해 주세요.")

        user_message = "\n\n".join(parts)

        logger.info("Generating question for type=%s", interview_type)
        return self._invoke(system, user_message, max_tokens=512)

    def generate_question_streaming(
        self,
        interview_type: str,
        previous_questions: list[str] | None = None,
        context: str = "",
    ) -> "StreamingResponse":
        """Generate a question with streaming response for lower latency.

        Returns a StreamingResponse that yields text chunks.
        """
        system = _SYSTEM_PROMPT_QUESTION.format(interview_type=interview_type)

        parts = []
        if context:
            parts.append(f"맥락: {context}")
        if previous_questions:
            parts.append("이전 질문들:\n" + "\n".join(f"- {q}" for q in previous_questions))
        parts.append("새로운 면접 질문 1개를 생성해 주세요.")

        user_message = "\n\n".join(parts)

        logger.info("Generating question (streaming) for type=%s", interview_type)
        return self._invoke_streaming(system, user_message, max_tokens=512)

    def generate_feedback(
        self, question: str, answer: str, interview_type: str
    ) -> str:
        """Generate feedback on the candidate's answer.

        Args:
            question: The interview question that was asked
            answer: The candidate's transcribed answer
            interview_type: "behavioral" or "technical"

        Returns:
            Feedback text in Korean.
        """
        user_message = (
            f"면접 유형: {interview_type}\n\n"
            f"질문: {question}\n\n"
            f"지원자 답변: {answer}\n\n"
            "위 답변에 대한 피드백을 제공해 주세요."
        )

        logger.info("Generating feedback for answer (len=%d)", len(answer))
        return self._invoke(_SYSTEM_PROMPT_FEEDBACK, user_message, max_tokens=1024)

    def generate_feedback_streaming(
        self, question: str, answer: str, interview_type: str
    ) -> "StreamingResponse":
        """Generate feedback with streaming for lower TTFT."""
        user_message = (
            f"면접 유형: {interview_type}\n\n"
            f"질문: {question}\n\n"
            f"지원자 답변: {answer}\n\n"
            "위 답변에 대한 피드백을 제공해 주세요."
        )

        logger.info("Generating feedback (streaming) for answer (len=%d)", len(answer))
        return self._invoke_streaming(
            _SYSTEM_PROMPT_FEEDBACK, user_message, max_tokens=1024
        )

    def generate_session_report(
        self,
        interview_type: str,
        questions_and_answers: list[dict[str, str]],
    ) -> str:
        """Generate a summary report for the entire interview session.

        Args:
            interview_type: "behavioral" or "technical"
            questions_and_answers: List of {"question": ..., "answer": ..., "feedback": ...}

        Returns:
            Session summary report in Korean.
        """
        system = (
            "당신은 모의 면접 결과를 종합 분석하는 전문가입니다. "
            "전체 면접 세션에 대한 종합 평가와 개선 방향을 한국어로 작성해 주세요."
        )

        qa_text = ""
        for i, qa in enumerate(questions_and_answers, 1):
            qa_text += f"\n### 질문 {i}\n"
            qa_text += f"질문: {qa['question']}\n"
            qa_text += f"답변: {qa['answer']}\n"
            qa_text += f"개별 피드백: {qa.get('feedback', '없음')}\n"

        user_message = (
            f"면접 유형: {interview_type}\n\n"
            f"## 면접 기록\n{qa_text}\n\n"
            "전체 면접에 대한 종합 평가 리포트를 작성해 주세요."
        )

        logger.info("Generating session report (%d questions)", len(questions_and_answers))
        return self._invoke(system, user_message, max_tokens=2048)


class StreamingResponse:
    """Wraps a Bedrock streaming response, yielding text deltas.

    Records time-to-first-token and total streaming duration.
    """

    def __init__(self, response: dict, start_latency_ms: float) -> None:
        self._response = response
        self._start_latency_ms = start_latency_ms
        self._first_token_ms: float | None = None
        self._chunks: list[str] = []

    @property
    def start_latency_ms(self) -> float:
        """Time to initiate the stream (API call latency)."""
        return self._start_latency_ms

    @property
    def time_to_first_token_ms(self) -> float | None:
        """Time from stream start to first content token."""
        return self._first_token_ms

    @property
    def full_text(self) -> str:
        """Accumulated full text from all chunks."""
        return "".join(self._chunks)

    def iter_chunks(self) -> "StreamingChunkIterator":
        """Iterate over text chunks synchronously."""
        return StreamingChunkIterator(self)

    def _process_event(self, event: dict) -> str | None:
        """Extract text from a streaming event."""
        chunk = event.get("chunk")
        if not chunk:
            return None

        payload = json.loads(chunk["bytes"])
        event_type = payload.get("type", "")

        if event_type == "content_block_delta":
            delta = payload.get("delta", {})
            if delta.get("type") == "text_delta":
                text = delta.get("text", "")
                if text:
                    self._chunks.append(text)
                    return text

        return None


class StreamingChunkIterator:
    """Synchronous iterator over streaming response chunks."""

    def __init__(self, streaming_response: StreamingResponse) -> None:
        self._response = streaming_response
        self._started = False
        import time
        self._start_time = time.perf_counter()

    def __iter__(self) -> "StreamingChunkIterator":
        return self

    def __next__(self) -> str:
        import time

        stream = self._response._response.get("body", self._response._response)

        # Handle both EventStream and list-based mocks
        if hasattr(stream, "__iter__") and not hasattr(stream, "__next__"):
            if not self._started:
                self._started = True
                self._iter = iter(stream)
            stream_iter = self._iter
        else:
            if not self._started:
                self._started = True
                self._iter = iter(stream)
            stream_iter = self._iter

        while True:
            try:
                event = next(stream_iter)
            except StopIteration:
                raise StopIteration

            text = self._response._process_event(event)
            if text is not None:
                if self._response._first_token_ms is None:
                    elapsed = (time.perf_counter() - self._start_time) * 1000
                    self._response._first_token_ms = elapsed
                    metrics.record_latency(
                        "bedrock_ttft", elapsed
                    )
                return text
