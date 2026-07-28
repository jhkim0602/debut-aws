"""FastAPI application for Interview Runtime service."""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Query, WebSocket
from fastapi.middleware.cors import CORSMiddleware

from .checkpoint import CheckpointStore
from .config import settings
from .metrics import metrics
from .session_manager import SessionManager
from .ws_handler import InterviewWSHandler

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Shared instances
_checkpoint_store = CheckpointStore(
    max_checkpoints_per_session=settings.max_checkpoints_per_session
)
_session_manager = SessionManager(checkpoint_store=_checkpoint_store)
_ws_handler = InterviewWSHandler(session_manager=_session_manager)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan: start/stop background tasks."""
    _session_manager.start_background_tasks()
    logger.info("Interview Runtime started (timeout=%ds)", settings.session_timeout_seconds)
    yield
    _session_manager.stop_background_tasks()
    logger.info("Interview Runtime stopped")


app = FastAPI(
    title="Interview Runtime",
    description="AI Mock Interview service using AWS Bedrock, Transcribe, and Polly",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restrict in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict:
    """Health check endpoint."""
    return {
        "status": "healthy",
        "service": "interview-runtime",
        "active_sessions": _session_manager.active_session_count,
    }


@app.get("/metrics")
async def get_metrics() -> dict:
    """Metrics endpoint for latency validation.

    Returns latency percentiles for Bedrock, Transcribe, and Polly operations.
    """
    return {
        "status": "ok",
        "summaries": metrics.get_all_summaries(),
        "backpressure_drops": metrics.backpressure_drops,
        "active_sessions": _session_manager.active_session_count,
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
    Supports session start, resume, pause, and checkpoint.
    """
    await _ws_handler.handle(websocket, token)
