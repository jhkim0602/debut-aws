import structlog
from ..bedrock import BedrockClient

logger = structlog.get_logger()


class PortfolioGenerateHandler:
    def __init__(self):
        self.bedrock = BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        user_profile = job_input["user_profile"]
        projects = job_input.get("projects", [])
        style = job_input.get("style", "professional")

        prompt = f"""다음 정보를 기반으로 포트폴리오 콘텐츠를 생성해주세요.

## 프로필
{user_profile}

## 프로젝트
{chr(10).join(f'- {p}' for p in projects)}

## 스타일: {style}

## 요구사항
- 전문적이고 인상적인 포트폴리오 섹션 구성
- 소개, 프로젝트, 기술 스택, 연락처 섹션 포함
- 한국어로 자연스럽게 작성
- JSON 형식으로 각 섹션의 콘텐츠 반환"""

        result = await self.bedrock.invoke(prompt)
        logger.info("portfolio_generated", job_id=job_id)
        return {"sections": result}
