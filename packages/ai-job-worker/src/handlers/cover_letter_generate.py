import structlog
from ..bedrock import BedrockClient

logger = structlog.get_logger()


class CoverLetterGenerateHandler:
    def __init__(self):
        self.bedrock = BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        questions = job_input["questions"]
        resume_summary = job_input.get("resume_summary", "")
        company_info = job_input.get("company_info", "")

        prompt = f"""다음 자기소개서 문항들에 대한 답변을 작성해주세요.

## 지원자 요약
{resume_summary}

## 회사 정보
{company_info}

## 문항
{chr(10).join(f'{i+1}. {q}' for i, q in enumerate(questions))}

## 요구사항
- 각 문항에 대해 구체적이고 진정성 있는 답변 작성
- STAR 기법 활용
- 한국어로 자연스럽게 작성
- JSON 배열로 각 문항의 답변 반환"""

        result = await self.bedrock.invoke(prompt)
        logger.info("cover_letter_generated", job_id=job_id)
        return {"answers": result}
