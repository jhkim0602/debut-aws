import structlog
from ..bedrock import BedrockClient

logger = structlog.get_logger()


class ResumeTailorHandler:
    def __init__(self):
        self.bedrock = BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        resume_content = job_input["resume_content"]
        job_description = job_input["job_description"]

        prompt = f"""다음 이력서를 주어진 채용공고에 맞게 맞춤화해주세요.

## 이력서
{resume_content}

## 채용공고
{job_description}

## 요구사항
- 기존 경력과 스킬을 유지하면서 채용공고의 키워드와 요구사항에 맞게 강조점을 조정
- 한국어로 자연스럽게 작성
- JSON 형식으로 섹션별 수정된 내용 반환"""

        result = await self.bedrock.invoke(prompt)
        logger.info("resume_tailored", job_id=job_id)
        return {"tailored_content": result}
