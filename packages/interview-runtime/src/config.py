"""Configuration loaded from environment variables."""

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Interview runtime settings from environment."""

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

    # Backpressure
    max_audio_queue_size: int = 50
    transcribe_chunk_size_bytes: int = 8192

    model_config = {"env_prefix": "", "case_sensitive": False}

    @property
    def cognito_jwks_url(self) -> str:
        region = self.cognito_region or self.aws_region
        return (
            f"https://cognito-idp.{region}.amazonaws.com/"
            f"{self.cognito_user_pool_id}/.well-known/jwks.json"
        )


settings = Settings()
