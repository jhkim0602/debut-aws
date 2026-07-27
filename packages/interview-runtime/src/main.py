"""FastAPI application for Interview Runtime service."""

import logging

from fastapi import FastAPI, Query, WebSocket
from fastapi.middleware.cors import CORSMiddleware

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


@app.websocket("/ws/interview")
async def ws_interview(
    websocket: WebSocket,
    token: str = Query(..., description="JWT access token"),
) -> None:
    """WebSocket endpoint for real-time interview sessions.

    Connect with a valid Cognito JWT token as a query parameter.
    """
    await _ws_handler.handle(websocket, token)
