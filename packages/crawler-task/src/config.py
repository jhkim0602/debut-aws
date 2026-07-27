from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    aws_region: str = "ap-northeast-2"
    database_url: str = ""
    sqs_queue_url: str = ""
    max_concurrent_requests: int = 3
    request_timeout: int = 30
    user_agent: str = "AWSDebutCrawler/1.0"

    allowed_domains: list[str] = [
        "wanted.co.kr",
        "saramin.co.kr",
        "jobkorea.co.kr",
        "programmers.co.kr",
        "jumpit.saramin.co.kr",
        "rallit.com",
    ]

    class Config:
        env_prefix = ""


settings = Settings()
