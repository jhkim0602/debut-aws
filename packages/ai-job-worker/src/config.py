from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    aws_region: str = "ap-northeast-2"
    sqs_queue_url: str = ""
    bedrock_model_id: str = "anthropic.claude-sonnet-4-20250514"
    max_concurrent_jobs: int = 5
    visibility_timeout: int = 300
    execution_port_base_url: str = "http://localhost:4000"
    execution_port_api_key: str = ""
    health_port: int = 8080
    max_receive_count: int = 5

    model_config = {"env_prefix": ""}


settings = Settings()
