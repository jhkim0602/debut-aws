"""AWS Polly client for Korean text-to-speech synthesis."""

import logging

import boto3

from .config import settings

logger = logging.getLogger(__name__)


class PollyClient:
    """Synthesizes Korean speech using AWS Polly (Seoyeon voice)."""

    def __init__(self) -> None:
        self._client = boto3.client("polly", region_name=settings.aws_region)

    def synthesize(self, text: str) -> bytes:
        """Convert text to speech audio bytes.

        Args:
            text: Korean text to synthesize.

        Returns:
            Audio bytes in the configured format (mp3 by default).
        """
        if not text.strip():
            return b""

        logger.info(
            "Synthesizing speech (voice=%s, format=%s, len=%d)",
            settings.polly_voice_id,
            settings.polly_output_format,
            len(text),
        )

        response = self._client.synthesize_speech(
            Text=text,
            OutputFormat=settings.polly_output_format,
            VoiceId=settings.polly_voice_id,
            LanguageCode="ko-KR",
            Engine="neural",
        )

        audio_stream = response["AudioStream"]
        return audio_stream.read()

    def synthesize_ssml(self, ssml: str) -> bytes:
        """Convert SSML-formatted text to speech.

        Useful for controlling prosody, pauses, emphasis.
        """
        response = self._client.synthesize_speech(
            Text=ssml,
            TextType="ssml",
            OutputFormat=settings.polly_output_format,
            VoiceId=settings.polly_voice_id,
            LanguageCode="ko-KR",
            Engine="neural",
        )

        audio_stream = response["AudioStream"]
        return audio_stream.read()

    def get_speech_marks(self, text: str) -> list[dict]:
        """Get speech timing marks for text synchronization.

        Returns word-level timing for UI sync.
        """
        response = self._client.synthesize_speech(
            Text=text,
            OutputFormat="json",
            VoiceId=settings.polly_voice_id,
            LanguageCode="ko-KR",
            Engine="neural",
            SpeechMarkTypes=["word", "sentence"],
        )

        import json

        marks = []
        for line in response["AudioStream"].read().decode().strip().split("\n"):
            if line:
                marks.append(json.loads(line))
        return marks
