"""Tests for Polly Korean TTS synthesis with latency validation."""

import json
from io import BytesIO
from unittest.mock import MagicMock, patch

import pytest

from src.metrics import metrics
from src.polly import PollyClient


@pytest.fixture(autouse=True)
def reset_metrics():
    """Reset metrics before each test."""
    metrics.reset()
    yield


@pytest.fixture
def mock_polly_client():
    """Create a mock Polly boto3 client."""
    mock = MagicMock()
    # Default synthesize_speech response with fake audio bytes
    fake_audio = b"\xff\xfb\x90\x00" * 100  # Fake MP3 header repeated
    mock_stream = MagicMock()
    mock_stream.read.return_value = fake_audio
    mock.synthesize_speech.return_value = {"AudioStream": mock_stream}
    return mock


class TestPollySynthesize:
    """Test basic text-to-speech synthesis for Korean."""

    def test_synthesize_korean_text(self, mock_polly_client):
        """Verify Korean text is properly passed to Polly API."""
        client = PollyClient(client=mock_polly_client)
        text = "안녕하세요, 오늘 면접을 시작하겠습니다."

        result = client.synthesize(text)

        assert len(result) > 0
        mock_polly_client.synthesize_speech.assert_called_once_with(
            Text=text,
            OutputFormat="mp3",
            VoiceId="Seoyeon",
            LanguageCode="ko-KR",
            Engine="neural",
        )

    def test_synthesize_empty_text_returns_empty(self, mock_polly_client):
        """Empty text should not call API."""
        client = PollyClient(client=mock_polly_client)

        result = client.synthesize("")
        assert result == b""
        mock_polly_client.synthesize_speech.assert_not_called()

    def test_synthesize_whitespace_only_returns_empty(self, mock_polly_client):
        """Whitespace-only text should not call API."""
        client = PollyClient(client=mock_polly_client)

        result = client.synthesize("   \n\t  ")
        assert result == b""
        mock_polly_client.synthesize_speech.assert_not_called()

    def test_synthesize_records_latency(self, mock_polly_client):
        """Verify synthesis latency is recorded in metrics."""
        client = PollyClient(client=mock_polly_client)
        client.synthesize("테스트 음성 합성")

        latencies = metrics.get_latencies("polly_synthesize")
        assert len(latencies) == 1
        assert latencies[0] >= 0

    def test_synthesize_records_audio_size(self, mock_polly_client):
        """Verify audio size is recorded for analysis."""
        client = PollyClient(client=mock_polly_client)
        client.synthesize("테스트")

        sizes = metrics.get_latencies("polly_audio_size")
        assert len(sizes) == 1
        assert sizes[0] > 0  # Audio bytes returned

    def test_synthesize_korean_special_characters(self, mock_polly_client):
        """Test with Korean special characters and mixed content."""
        client = PollyClient(client=mock_polly_client)
        text = "AWS에서 제공하는 서비스 중 S3, Lambda, DynamoDB를 설명해 주세요."

        client.synthesize(text)

        call_args = mock_polly_client.synthesize_speech.call_args
        assert call_args[1]["Text"] == text
        assert call_args[1]["LanguageCode"] == "ko-KR"

    def test_synthesize_long_korean_text_truncated(self, mock_polly_client):
        """Text exceeding 3000 chars should be truncated."""
        client = PollyClient(client=mock_polly_client)
        # Generate text longer than 3000 chars
        text = "가" * 4000

        client.synthesize(text)

        call_args = mock_polly_client.synthesize_speech.call_args
        assert len(call_args[1]["Text"]) == 3000

    def test_synthesize_uses_seoyeon_voice(self, mock_polly_client):
        """Verify Seoyeon (Korean female neural) voice is used."""
        client = PollyClient(client=mock_polly_client)
        client.synthesize("테스트")

        call_args = mock_polly_client.synthesize_speech.call_args
        assert call_args[1]["VoiceId"] == "Seoyeon"
        assert call_args[1]["Engine"] == "neural"


class TestPollySSML:
    """Test SSML-based synthesis for prosody control."""

    def test_ssml_synthesis(self, mock_polly_client):
        """Verify SSML is passed with correct TextType."""
        client = PollyClient(client=mock_polly_client)
        ssml = '<speak><prosody rate="slow">천천히 말씀해 주세요.</prosody></speak>'

        result = client.synthesize_ssml(ssml)

        assert len(result) > 0
        call_args = mock_polly_client.synthesize_speech.call_args
        assert call_args[1]["TextType"] == "ssml"
        assert call_args[1]["Text"] == ssml

    def test_ssml_empty_returns_empty(self, mock_polly_client):
        """Empty SSML should not call API."""
        client = PollyClient(client=mock_polly_client)
        result = client.synthesize_ssml("")
        assert result == b""


class TestPollyChunked:
    """Test chunked synthesis for progressive TTS playback."""

    def test_chunked_splits_at_sentences(self, mock_polly_client):
        """Long text should be split at sentence boundaries."""
        client = PollyClient(client=mock_polly_client)
        text = (
            "첫 번째 문장입니다. 두 번째 문장입니다. "
            "세 번째로 매우 긴 문장이 여기에 들어갑니다. "
            "마지막 문장입니다."
        )

        segments = client.synthesize_chunked(text, chunk_size=30)
        # Should produce multiple segments
        assert len(segments) >= 1
        # Each call records metrics
        assert len(metrics.get_latencies("polly_synthesize")) >= 1

    def test_chunked_empty_text(self, mock_polly_client):
        """Empty text returns empty list."""
        client = PollyClient(client=mock_polly_client)
        assert client.synthesize_chunked("") == []

    def test_chunked_short_text_no_split(self, mock_polly_client):
        """Short text should not be split."""
        client = PollyClient(client=mock_polly_client)
        text = "짧은 텍스트."

        segments = client.synthesize_chunked(text, chunk_size=500)
        assert len(segments) == 1


class TestPollySpeechMarks:
    """Test speech marks for UI synchronization."""

    def test_get_speech_marks(self, mock_polly_client):
        """Verify speech marks are parsed correctly."""
        marks_data = (
            '{"time":0,"type":"word","start":0,"end":4,"value":"안녕"}\n'
            '{"time":200,"type":"word","start":4,"end":7,"value":"하세요"}\n'
            '{"time":500,"type":"sentence","start":0,"end":7,"value":"안녕하세요"}\n'
        )
        mock_stream = MagicMock()
        mock_stream.read.return_value = marks_data.encode()
        mock_polly_client.synthesize_speech.return_value = {"AudioStream": mock_stream}

        client = PollyClient(client=mock_polly_client)
        marks = client.get_speech_marks("안녕하세요")

        assert len(marks) == 3
        assert marks[0]["type"] == "word"
        assert marks[0]["value"] == "안녕"
        assert marks[2]["type"] == "sentence"

    def test_get_speech_marks_empty_text(self, mock_polly_client):
        """Empty text returns empty marks list."""
        client = PollyClient(client=mock_polly_client)
        assert client.get_speech_marks("") == []


class TestKoreanTextSplitting:
    """Test Korean-specific text splitting logic."""

    def test_split_at_korean_period(self):
        """Split respects Korean sentence endings."""
        chunks = PollyClient._split_korean_text(
            "첫 번째 문장입니다. 두 번째 문장입니다.", max_chunk_size=20
        )
        assert len(chunks) == 2
        assert "첫 번째" in chunks[0]
        assert "두 번째" in chunks[1]

    def test_split_at_question_mark(self):
        """Split respects question marks."""
        chunks = PollyClient._split_korean_text(
            "질문이 있으신가요? 그렇다면 말씀해 주세요.", max_chunk_size=15
        )
        assert len(chunks) >= 2

    def test_no_split_short_text(self):
        """Text under chunk size is not split."""
        text = "짧은 텍스트"
        chunks = PollyClient._split_korean_text(text, max_chunk_size=100)
        assert chunks == [text]

    def test_split_preserves_all_content(self):
        """No content is lost during splitting."""
        text = "가나다라. 마바사아. 자차카타."
        chunks = PollyClient._split_korean_text(text, max_chunk_size=10)
        rejoined = " ".join(chunks)
        # All original sentences should be present
        assert "가나다라." in rejoined
        assert "마바사아." in rejoined
        assert "자차카타." in rejoined
