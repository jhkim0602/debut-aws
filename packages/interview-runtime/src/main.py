"""FastAPI application for Interview Runtime service."""

import logging

from fastapi import FastAPI, Query, WebSocket
from fastapi.middleware.cors import CORSMiddleware

from .metrics import metrics
from .ws_handler import InterviewWSHandler

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(
    title="Interview Runtime",
    description="AI Mock Interview service using AWS Bedrock, Transcribe, and Polly",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restrict in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_ws_handler = InterviewWSHandler()


@app.get("/health")
async def health() -> dict:
    """Health check endpoint."""
    return {"status": "healthy", "service": "interview-runtime"}


@app.get("/metrics")
async def get_metrics() -> dict:
    """POC metrics endpoint for latency validation.

    Returns latency percentiles for Bedrock, Transcribe, and Polly operations.
    Used during POC gate review to verify performance targets.
    """
    return {
        "status": "ok",
        "summaries": metrics.get_all_summaries(),
        "backpressure_drops": metrics.backpressure_drops,
    }


@app.post("/metrics/reset")
async def reset_metrics() -> dict:
    """Reset collected metrics (for test isolation)."""
    metrics.reset()
    return {"status": "reset"}


@app.websocket("/ws/interview")
async def ws_interview(
    websocket: WebSocket,
    token: str = Query(..., description="JWT access token"),
) -> None:
    """WebSocket endpoint for real-time interview sessions.

    Connect with a valid Cognito JWT token as a query parameter.
    """
    await _ws_handler.handle(websocket, token)
