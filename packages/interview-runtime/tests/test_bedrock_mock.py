"""Mock tests for Bedrock question generation and feedback."""

import json
from unittest.mock import MagicMock, patch

import pytest

from src.bedrock import BedrockClient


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


class TestBedrockQuestionGeneration:
    """Test question generation with mocked Bedrock."""

    @patch("src.bedrock.boto3.client")
    def test_generate_question_behavioral(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        expected_question = "팀에서 갈등이 있었던 경험과 어떻게 해결했는지 말씀해 주세요."
        mock_client.invoke_model.return_value = mock_bedrock_response(expected_question)

        client = BedrockClient()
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

        client = BedrockClient()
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

        client = BedrockClient()
        result = client.generate_question("technical")

        assert result == expected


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

        client = BedrockClient()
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

        client = BedrockClient()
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


class TestBedrockSessionReport:
    """Test session report generation."""

    @patch("src.bedrock.boto3.client")
    def test_generate_session_report(self, mock_boto_client, mock_bedrock_response):
        mock_client = MagicMock()
        mock_boto_client.return_value = mock_client

        expected_report = "종합 평가: 전반적으로 우수한 면접 수행을 보여주셨습니다."
        mock_client.invoke_model.return_value = mock_bedrock_response(expected_report)

        client = BedrockClient()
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
