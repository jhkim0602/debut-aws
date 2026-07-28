"""Mock tests for Bedrock question generation, feedback, and streaming."""

import json
from io import BytesIO
from unittest.mock import MagicMock, patch

import pytest

from src.bedrock import BedrockClient, StreamingResponse
from src.metrics import metrics


@pytest.fixture(autouse=True)
def reset_metrics():
    """Reset metrics before each test."""
    metrics.reset()
    yield


@pytest.fixture
def mock_bedrock_response():
    """Create a mock Bedrock API response."""

    def _make_response(text: str):
        body_content = json.dumps(
            {"content": [{"type": "text", "text": text}]}
        ).encode()
        mock_body = MagicMock()
        mock_body.read.return_value = body_content
        return {"body": mock_body}

    return _make_response


@pytest.fixture
def mock_streaming_events():
    """Create mock Bedrock streaming events."""

    def _make_events(text_chunks: list[str]):
        events = []
        # Start event
        events.append(
            {
                "chunk": {
                    "bytes": json.dumps(
                        {"type": "message_start", "message": {"id": "msg_test"}}
                    ).encode()
                }
            }
        )
        # Content block start
        events.append(
            {
                "chunk": {
                    "bytes": json.dumps(
                        {
                            "type": "content_block_start",
                            "index": 0,
                            "content_block": {"type": "text", "text": ""},
                        }
                    ).encode()
                }
            }
        )
        # Text deltas
        for chunk in text_chunks:
            events.append(
                {
                    "chunk": {
                        "bytes": json.dumps(
                            {
                                "type": "content_block_delta",
                                "index": 0,
                                "delta": {"type": "text_delta", "text": chunk},
                            }
                        ).encode()
                    }
                }
            )
        # End events
        events.append(
            {
                "chunk": {
                    "bytes": json.dumps(
                        {"type": "content_block_stop", "index": 0}
                    ).encode()
                }
            }
        )
        events.append(
            {
                "chunk": {
                    "bytes": json.dumps(
                        {"type": "message_stop"}
                    ).encode()
                }
            }
        )
        return events

    return _make_events


class TestBedrockQuestionGeneration:
    """Test question generation with mocked Bedrock."""

    @patch("src.bedrock.boto3.client")
    def test_generate_question_behavioral(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        expected_question = "팀에서 갈등이 있었던 경험과 어떻게 해결했는지 말씀해 주세요."
        mock_client.invoke_model.return_value = mock_bedrock_response(expected_question)

        client = BedrockClient(client=mock_client)
        result = client.generate_question("behavioral")

        assert result == expected_question
        mock_client.invoke_model.assert_called_once()

        call_args = mock_client.invoke_model.call_args
        body = json.loads(call_args[1]["body"])
        assert body["anthropic_version"] == "bedrock-2023-05-31"
        assert "behavioral" in body["system"]

    @patch("src.bedrock.boto3.client")
    def test_generate_question_with_previous(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        expected = "새로운 기술 질문입니다."
        mock_client.invoke_model.return_value = mock_bedrock_response(expected)

        client = BedrockClient(client=mock_client)
        result = client.generate_question(
            "technical",
            previous_questions=["이전 질문 1", "이전 질문 2"],
            context="백엔드 개발자, Python/AWS",
        )

        assert result == expected
        call_args = mock_client.invoke_model.call_args
        body = json.loads(call_args[1]["body"])
        user_msg = body["messages"][0]["content"]
        assert "이전 질문 1" in user_msg
        assert "백엔드 개발자" in user_msg

    @patch("src.bedrock.boto3.client")
    def test_generate_question_technical(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        expected = "RESTful API 설계 시 고려해야 할 사항을 설명해 주세요."
        mock_client.invoke_model.return_value = mock_bedrock_response(expected)

        client = BedrockClient(client=mock_client)
        result = client.generate_question("technical")

        assert result == expected

    @patch("src.bedrock.boto3.client")
    def test_generate_question_records_latency(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client
        mock_client.invoke_model.return_value = mock_bedrock_response("질문")

        client = BedrockClient(client=mock_client)
        client.generate_question("behavioral")

        latencies = metrics.get_latencies("bedrock_invoke")
        assert len(latencies) == 1
        assert latencies[0] >= 0

    @patch("src.bedrock.boto3.client")
    def test_korean_characters_in_system_prompt(self, mock_boto_client, mock_bedrock_response):
        """Verify Korean text is properly encoded in the API request."""
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client
        mock_client.invoke_model.return_value = mock_bedrock_response("결과")

        client = BedrockClient(client=mock_client)
        client.generate_question("behavioral")

        call_args = mock_client.invoke_model.call_args
        body = json.loads(call_args[1]["body"])
        # Verify Korean characters survive JSON encoding
        assert "한국어" in body["system"]
        assert "면접관" in body["system"]


class TestBedrockStreaming:
    """Test streaming response from Bedrock."""

    @patch("src.bedrock.boto3.client")
    def test_streaming_collects_chunks(
        self, mock_boto_client, mock_streaming_events
    ):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        korean_chunks = ["안녕하세요, ", "오늘 면접을 ", "시작하겠습니다."]
        events = mock_streaming_events(korean_chunks)
        mock_client.invoke_model_with_response_stream.return_value = {"body": events}

        client = BedrockClient(client=mock_client)
        streaming = client.generate_question_streaming("behavioral")

        collected = []
        for chunk in streaming.iter_chunks():
            collected.append(chunk)

        assert collected == korean_chunks
        assert streaming.full_text == "".join(korean_chunks)

    @patch("src.bedrock.boto3.client")
    def test_streaming_records_ttft(
        self, mock_boto_client, mock_streaming_events
    ):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        events = mock_streaming_events(["첫 번째 토큰", "두 번째"])
        mock_client.invoke_model_with_response_stream.return_value = {"body": events}

        client = BedrockClient(client=mock_client)
        streaming = client.generate_question_streaming("technical")

        for _ in streaming.iter_chunks():
            pass

        # TTFT should be recorded
        assert streaming.time_to_first_token_ms is not None
        assert streaming.time_to_first_token_ms >= 0

        ttft_records = metrics.get_latencies("bedrock_ttft")
        assert len(ttft_records) == 1

    @patch("src.bedrock.boto3.client")
    def test_streaming_korean_multibyte_chars(
        self, mock_boto_client, mock_streaming_events
    ):
        """Verify Korean multibyte characters are not corrupted in streaming."""
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        # Mixed Korean, English, special chars
        chunks = [
            "프로젝트에서 ",
            "AWS Lambda를 ",
            "사용한 경험이 있으신가요? ",
            "구체적인 사례를 말씀해 주세요.",
        ]
        events = mock_streaming_events(chunks)
        mock_client.invoke_model_with_response_stream.return_value = {"body": events}

        client = BedrockClient(client=mock_client)
        streaming = client.generate_question_streaming("technical")

        result = []
        for chunk in streaming.iter_chunks():
            result.append(chunk)

        full = "".join(result)
        assert "AWS Lambda" in full
        assert "프로젝트" in full
        assert "경험이 있으신가요?" in full


class TestBedrockFeedback:
    """Test feedback generation with mocked Bedrock."""

    @patch("src.bedrock.boto3.client")
    def test_generate_feedback(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        expected_feedback = (
            "답변의 강점: STAR 기법을 활용하여 구체적인 사례를 제시했습니다.\n"
            "개선점: 결과에 대한 수치적 성과를 추가하면 더 설득력이 있을 것입니다."
        )
        mock_client.invoke_model.return_value = mock_bedrock_response(expected_feedback)

        client = BedrockClient(client=mock_client)
        result = client.generate_feedback(
            question="팀 갈등 해결 경험을 말씀해 주세요.",
            answer="저는 이전 프로젝트에서 팀원 간 의견 충돌이 있었을 때 중재자 역할을 했습니다.",
            interview_type="behavioral",
        )

        assert result == expected_feedback
        call_args = mock_client.invoke_model.call_args
        body = json.loads(call_args[1]["body"])
        user_msg = body["messages"][0]["content"]
        assert "팀 갈등 해결" in user_msg
        assert "중재자" in user_msg

    @patch("src.bedrock.boto3.client")
    def test_generate_feedback_includes_question_context(
        self, mock_boto_client, mock_bedrock_response
    ):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client
        mock_client.invoke_model.return_value = mock_bedrock_response("피드백 내용")

        client = BedrockClient(client=mock_client)
        client.generate_feedback(
            question="테스트 질문",
            answer="테스트 답변",
            interview_type="technical",
        )

        call_args = mock_client.invoke_model.call_args
        body = json.loads(call_args[1]["body"])
        user_msg = body["messages"][0]["content"]
        assert "테스트 질문" in user_msg
        assert "테스트 답변" in user_msg
        assert "technical" in user_msg

    @patch("src.bedrock.boto3.client")
    def test_feedback_streaming(self, mock_boto_client, mock_streaming_events):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        chunks = ["강점: ", "구체적 사례. ", "개선: ", "수치 추가 필요."]
        events = mock_streaming_events(chunks)
        mock_client.invoke_model_with_response_stream.return_value = {"body": events}

        client = BedrockClient(client=mock_client)
        streaming = client.generate_feedback_streaming(
            question="질문", answer="답변", interview_type="behavioral"
        )

        result = []
        for chunk in streaming.iter_chunks():
            result.append(chunk)

        assert result == chunks
        assert "강점" in streaming.full_text


class TestBedrockSessionReport:
    """Test session report generation."""

    @patch("src.bedrock.boto3.client")
    def test_generate_session_report(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        expected_report = "종합 평가: 전반적으로 우수한 면접 수행을 보여주셨습니다."
        mock_client.invoke_model.return_value = mock_bedrock_response(expected_report)

        client = BedrockClient(client=mock_client)
        result = client.generate_session_report(
            interview_type="behavioral",
            questions_and_answers=[
                {
                    "question": "질문 1",
                    "answer": "답변 1",
                    "feedback": "피드백 1",
                },
                {
                    "question": "질문 2",
                    "answer": "답변 2",
                    "feedback": "피드백 2",
                },
            ],
        )

        assert result == expected_report
        call_args = mock_client.invoke_model.call_args
        body = json.loads(call_args[1]["body"])
        assert body["max_tokens"] == 2048
        user_msg = body["messages"][0]["content"]
        assert "질문 1" in user_msg
        assert "질문 2" in user_msg

    @patch("src.bedrock.boto3.client")
    def test_report_korean_formatting(self, mock_boto_client, mock_bedrock_response):
        """Verify report request correctly formats Korean Q&A."""
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client
        mock_client.invoke_model.return_value = mock_bedrock_response("리포트")

        client = BedrockClient(client=mock_client)
        client.generate_session_report(
            interview_type="technical",
            questions_and_answers=[
                {
                    "question": "마이크로서비스 아키텍처의 장단점을 설명해 주세요.",
                    "answer": "마이크로서비스는 각 서비스를 독립적으로 배포할 수 있어 확장성이 좋습니다.",
                    "feedback": "기본 개념은 잘 이해하고 계시나, 단점도 언급하면 좋겠습니다.",
                }
            ],
        )

        call_args = mock_client.invoke_model.call_args
        body = json.loads(call_args[1]["body"])
        user_msg = body["messages"][0]["content"]
        assert "마이크로서비스" in user_msg
        assert "독립적으로 배포" in user_msg
