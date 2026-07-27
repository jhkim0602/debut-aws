from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    aws_region: str = "ap-northeast-2"
    sqs_queue_url: str = ""
    database_url: str = ""
    bedrock_model_id: str = "anthropic.claude-sonnet-4-20250514"
    max_concurrent_jobs: int = 5
    poll_interval_seconds: int = 5
    visibility_timeout: int = 300

    class Config:
        env_prefix = ""


settings = Settings()
