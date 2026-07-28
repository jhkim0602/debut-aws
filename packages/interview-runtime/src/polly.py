"""AWS Polly client for Korean text-to-speech synthesis.

Uses the Seoyeon neural voice for natural Korean speech output.
Tracks synthesis latency for POC validation.
"""

import logging

import boto3

from .config import settings
from .metrics import LatencyTimer, metrics

logger = logging.getLogger(__name__)

# Maximum text length for a single Polly request (3000 chars for neural)
_MAX_TEXT_LENGTH = 3000


class PollyClient:
    """Synthesizes Korean speech using AWS Polly (Seoyeon neural voice).

    Provides standard synthesis, SSML-based synthesis, and speech marks
    for UI synchronization.
    """

    def __init__(self, client: object | None = None) -> None:
        self._client = client or boto3.client("polly", region_name=settings.aws_region)

    def synthesize(self, text: str) -> bytes:
        """Convert text to speech audio bytes.

        Handles Korean text with proper voice selection. Records latency
        metrics for POC validation.

        Args:
            text: Korean text to synthesize.

        Returns:
            Audio bytes in the configured format (mp3 by default).
            Empty bytes if text is empty.
        """
        if not text.strip():
            return b""

        # Truncate to Polly limit if needed (shouldn't happen with well-formed questions)
        synthesis_text = text[:_MAX_TEXT_LENGTH]

        logger.info(
            "Synthesizing speech (voice=%s, format=%s, len=%d)",
            settings.polly_voice_id,
            settings.polly_output_format,
            len(synthesis_text),
        )

        with LatencyTimer(
            metrics, "polly_synthesize", text_length=len(synthesis_text)
        ):
            response = self._client.synthesize_speech(
                Text=synthesis_text,
                OutputFormat=settings.polly_output_format,
                VoiceId=settings.polly_voice_id,
                LanguageCode="ko-KR",
                Engine="neural",
            )

        audio_stream = response["AudioStream"]
        audio_bytes = audio_stream.read()

        metrics.record_latency(
            "polly_audio_size", len(audio_bytes), text_length=len(synthesis_text)
        )

        return audio_bytes

    def synthesize_ssml(self, ssml: str) -> bytes:
        """Convert SSML-formatted text to speech.

        Useful for controlling prosody, pauses, emphasis in Korean speech.

        Args:
            ssml: SSML-formatted text.

        Returns:
            Audio bytes in configured format.
        """
        if not ssml.strip():
            return b""

        with LatencyTimer(metrics, "polly_synthesize_ssml"):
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

    def synthesize_chunked(self, text: str, chunk_size: int = 500) -> list[bytes]:
        """Synthesize long text in chunks for progressive playback.

        Splits text at sentence boundaries (Korean period: 다/요/.) and
        synthesizes each chunk separately. Enables streaming TTS playback.

        Args:
            text: Korean text to synthesize.
            chunk_size: Approximate maximum chars per chunk.

        Returns:
            List of audio byte segments.
        """
        if not text.strip():
            return []

        chunks = self._split_korean_text(text, chunk_size)
        audio_segments = []

        for i, chunk in enumerate(chunks):
            with LatencyTimer(
                metrics, "polly_chunk_synthesize", chunk_index=i
            ):
                audio = self.synthesize(chunk)
                if audio:
                    audio_segments.append(audio)

        return audio_segments

    def get_speech_marks(self, text: str) -> list[dict]:
        """Get speech timing marks for text synchronization.

        Returns word-level timing for UI sync (karaoke-style highlighting).

        Args:
            text: Korean text to get marks for.

        Returns:
            List of speech mark dictionaries with timing info.
        """
        if not text.strip():
            return []

        with LatencyTimer(metrics, "polly_speech_marks"):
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

    @staticmethod
    def _split_korean_text(text: str, max_chunk_size: int) -> list[str]:
        """Split Korean text at sentence boundaries.

        Respects Korean sentence endings (다., 요., 까?, etc.)
        """
        if len(text) <= max_chunk_size:
            return [text]

        chunks = []
        current = ""

        # Split by Korean sentence-ending patterns
        sentences = []
        temp = ""
        for char in text:
            temp += char
            if char in ".?!":
                sentences.append(temp.strip())
                temp = ""
        if temp.strip():
            sentences.append(temp.strip())

        for sentence in sentences:
            if len(current) + len(sentence) + 1 > max_chunk_size and current:
                chunks.append(current.strip())
                current = sentence
            else:
                current = current + " " + sentence if current else sentence

        if current.strip():
            chunks.append(current.strip())

        return chunks if chunks else [text]
