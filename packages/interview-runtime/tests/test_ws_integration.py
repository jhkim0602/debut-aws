"""Integration tests for the WebSocket interview handler with mocked AWS services.

These tests verify the full interview flow including Korean language handling,
latency tracking, and backpressure behavior.
"""

import base64
import json
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from src.main import app, _ws_handler
from src.metrics import metrics


@pytest.fixture(autouse=True)
def reset_metrics():
    """Reset metrics before each test."""
    metrics.reset()
    yield


@pytest.fixture
def mock_auth():
    """Mock JWT verification to always succeed."""
    with patch("src.ws_handler.verify_token") as mock:
        mock.return_value = {"sub": "test-user-123", "token_use": "access"}
        yield mock


@pytest.fixture
def mock_aws_clients():
    """Patch the handler's AWS clients so no real boto3 calls are made."""
    mock_bedrock = MagicMock()
    mock_polly = MagicMock()

    # Default Polly response
    mock_stream = MagicMock()
    mock_stream.read.return_value = b"\xff\xfb\x90\x00" * 50
    mock_polly.synthesize_speech.return_value = {"AudioStream": mock_stream}

    # Patch clients on the module-level handler instance
    original_bedrock_client = _ws_handler._bedrock._client
    original_polly_client = _ws_handler._polly._client
    _ws_handler._bedrock._client = mock_bedrock
    _ws_handler._polly._client = mock_polly

    yield {"bedrock": mock_bedrock, "polly": mock_polly}

    # Restore
    _ws_handler._bedrock._client = original_bedrock_client
    _ws_handler._polly._client = original_polly_client


def _bedrock_response(text: str):
    """Helper to create a Bedrock invoke_model response."""
    body_content = json.dumps(
        {"content": [{"type": "text", "text": text}]}
    ).encode()
    mock_body = MagicMock()
    mock_body.read.return_value = body_content
    return {"body": mock_body}


class TestHealthEndpoint:
    """Test the health check endpoint."""

    def test_health_returns_ok(self):
        client = TestClient(app)
        response = client.get("/health")
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "healthy"
        assert data["service"] == "interview-runtime"


class TestMetricsEndpoint:
    """Test the metrics endpoint."""

    def test_metrics_returns_summaries(self):
        # Record some test data
        metrics.record_latency("bedrock_invoke", 1000.0)
        metrics.record_latency("polly_synthesize", 200.0)

        client = TestClient(app)
        response = client.get("/metrics")
        assert response.status_code == 200
        data = response.json()
        assert "summaries" in data
        assert "bedrock_invoke" in data["summaries"]
        assert "polly_synthesize" in data["summaries"]

    def test_metrics_reset(self):
        metrics.record_latency("test", 100.0)

        client = TestClient(app)
        response = client.post("/metrics/reset")
        assert response.status_code == 200

        response = client.get("/metrics")
        summaries = response.json()["summaries"]
        assert summaries.get("test") is None


class TestWSSessionStart:
    """Test WebSocket session initialization."""

    @patch("src.ws_handler.settings")
    def test_session_start_sends_korean_question(
        self, mock_settings, mock_auth, mock_aws_clients
    ):
        """Starting a session should generate and send a Korean question."""
        mock_settings.bedrock_streaming_enabled = False
        mock_settings.max_questions_per_session = 10
        mock_settings.polly_output_format = "mp3"

        korean_question = "자기소개를 해 주시겠습니까?"
        mock_aws_clients["bedrock"].invoke_model.return_value = _bedrock_response(
            korean_question
        )

        client = TestClient(app)
        with client.websocket_connect("/ws/interview?token=test-jwt") as ws:
            ws.send_json({
                "type": "start",
                "interview_type": "behavioral",
                "context": "백엔드 개발자 면접",
            })

            # Should receive session_started
            msg = ws.receive_json()
            assert msg["type"] == "session_started"
            assert "session_id" in msg

            # Should receive question
            msg = ws.receive_json()
            assert msg["type"] == "question"
            assert msg["text"] == korean_question
            assert msg["index"] == 0

            # Should receive audio
            msg = ws.receive_json()
            assert msg["type"] == "audio"
            assert msg["format"] == "mp3"
            assert len(msg["data"]) > 0  # Base64 audio

            ws.send_json({"type": "end_session"})


class TestWSKoreanFlow:
    """Test full Korean interview flow."""

    @patch("src.ws_handler.settings")
    def test_korean_session_records_metrics(
        self, mock_settings, mock_auth, mock_aws_clients
    ):
        """Full session flow records latency metrics."""
        mock_settings.bedrock_streaming_enabled = False
        mock_settings.max_questions_per_session = 1
        mock_settings.polly_output_format = "mp3"

        mock_aws_clients["bedrock"].invoke_model.return_value = _bedrock_response(
            "팀워크 경험을 말씀해 주세요."
        )

        client = TestClient(app)
        with client.websocket_connect("/ws/interview?token=test-jwt") as ws:
            ws.send_json({"type": "start", "interview_type": "behavioral"})

            # Receive session_started, question, audio
            msg = ws.receive_json()
            assert msg["type"] == "session_started"

            msg = ws.receive_json()
            assert msg["type"] == "question"
            assert "팀워크" in msg["text"]

            msg = ws.receive_json()
            assert msg["type"] == "audio"

            # End session directly
            ws.send_json({"type": "end_session"})
            msg = ws.receive_json()
            assert msg["type"] == "session_ended"

        # Metrics should have been recorded
        assert len(metrics.get_latencies("bedrock_invoke")) >= 1
        assert len(metrics.get_latencies("polly_synthesize")) >= 1


class TestWSAuthFailure:
    """Test authentication failure handling."""

    def test_invalid_token_closes_connection(self):
        """Invalid JWT should close the WebSocket."""
        with patch("src.ws_handler.verify_token") as mock:
            mock.side_effect = Exception("Invalid token")

            client = TestClient(app)
            with pytest.raises(Exception):
                with client.websocket_connect("/ws/interview?token=bad") as ws:
                    pass


class TestWSErrorHandling:
    """Test error handling in WebSocket messages."""

    def test_invalid_json_returns_error(self, mock_auth, mock_aws_clients):
        client = TestClient(app)
        with client.websocket_connect("/ws/interview?token=test") as ws:
            ws.send_text("not valid json{{{")
            msg = ws.receive_json()
            assert msg["type"] == "error"
            assert "Invalid JSON" in msg["message"]


class TestWSPauseResume:
    """Test session pause/resume flow."""

    @patch("src.ws_handler.settings")
    def test_pause_and_resume(
        self, mock_settings, mock_auth, mock_aws_clients
    ):
        """Session can be paused and resumed."""
        mock_settings.bedrock_streaming_enabled = False
        mock_settings.max_questions_per_session = 10
        mock_settings.polly_output_format = "mp3"

        mock_aws_clients["bedrock"].invoke_model.return_value = _bedrock_response(
            "질문입니다."
        )

        client = TestClient(app)
        with client.websocket_connect("/ws/interview?token=test-jwt") as ws:
            ws.send_json({"type": "start", "interview_type": "behavioral"})

            # Consume startup messages
            ws.receive_json()  # session_started
            ws.receive_json()  # question
            ws.receive_json()  # audio

            # Pause
            ws.send_json({"type": "pause"})
            msg = ws.receive_json()
            assert msg["type"] == "session_paused"

            # Resume
            ws.send_json({"type": "resume"})
            msg = ws.receive_json()
            assert msg["type"] == "session_resumed"

            # End
            ws.send_json({"type": "end_session"})
            msg = ws.receive_json()
            assert msg["type"] == "session_ended"
