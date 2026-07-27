import structlog
from ..bedrock import BedrockClient

logger = structlog.get_logger()


class InterviewFeedbackHandler:
    def __init__(self):
        self.bedrock = BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        session_type = job_input["session_type"]
        questions_and_answers = job_input["questions_and_answers"]

        qa_text = "\n\n".join(
            f"Q{i+1}: {qa['question']}\nA{i+1}: {qa['answer']}"
            for i, qa in enumerate(questions_and_answers)
        )

        prompt = f"""다음 {session_type} 면접 답변에 대한 종합 피드백을 작성해주세요.

## 질문과 답변
{qa_text}

## 평가 항목
1. 전체 점수 (1-100)
2. 강점 (최대 5개)
3. 개선점 (최대 5개)
4. 각 답변별 상세 피드백

JSON 형식으로 반환:
{{"overall_score": int, "strengths": [...], "improvements": [...], "detailed_feedback": [...]}}"""

        result = await self.bedrock.invoke(prompt)
        logger.info("interview_feedback_generated", job_id=job_id)
        return {"feedback": result}
