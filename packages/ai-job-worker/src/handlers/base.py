"""Base handler interface for AI job execution."""

from abc import ABC, abstractmethod


class BaseHandler(ABC):
    """Abstract base class for all job handlers."""

    @abstractmethod
    async def execute(self, job_id: str, job_input: dict) -> dict:
        """Execute the job and return the output.

        Args:
            job_id: Unique job identifier for logging/correlation.
            job_input: Job-specific input payload.

        Returns:
            Result dict to be stored as job output.

        Raises:
            ValueError: If input validation fails.
            BedrockInvocationError: If AI model call fails.
        """
        ...

    def validate_input(self, job_input: dict, required_fields: list[str]) -> None:
        """Validate that all required fields are present in the input."""
        missing = [f for f in required_fields if f not in job_input]
        if missing:
            raise ValueError(f"Missing required input fields: {', '.join(missing)}")
