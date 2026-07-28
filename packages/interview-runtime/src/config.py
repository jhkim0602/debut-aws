"""Configuration loaded from environment variables."""

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Interview runtime settings from environment.

    All settings can be overridden via environment variables.
    Defaults are tuned for Korean language processing.
    """

    aws_region: str = "ap-northeast-2"
    bedrock_model_id: str = "anthropic.claude-sonnet-4-20250514"
    cognito_user_pool_id: str = ""
    cognito_region: str = ""
    polly_voice_id: str = "Seoyeon"
    polly_output_format: str = "mp3"
    transcribe_language_code: str = "ko-KR"
    transcribe_sample_rate: int = 16000

    # Session limits
    max_questions_per_session: int = 10
    session_timeout_seconds: int = 1800  # 30 min

    # Checkpoint
    checkpoint_interval_seconds: float = 30.0  # Save checkpoint every 30s
    max_checkpoints_per_session: int = 5
    resume_window_seconds: int = 3600  # Allow resume within 1 hour

    # Backpressure tuning
    max_audio_queue_size: int = 50
    transcribe_chunk_size_bytes: int = 8192
    outbound_buffer_size: int = 100
    outbound_high_watermark: float = 0.8
    outbound_low_watermark: float = 0.5

    # Streaming configuration
    bedrock_streaming_enabled: bool = True
    polly_chunked_threshold: int = 200  # chars above which to chunk TTS

    # Latency thresholds for POC validation (ms)
    latency_bedrock_p95_target: int = 5000
    latency_polly_p95_target: int = 2000
    latency_transcribe_p95_target: int = 500

    model_config = {"env_prefix": "", "case_sensitive": False}

    @property
    def cognito_jwks_url(self) -> str:
        region = self.cognito_region or self.aws_region
        return (
            f"https://cognito-idp.{region}.amazonaws.com/"
            f"{self.cognito_user_pool_id}/.well-known/jwks.json"
        )


settings = Settings()
