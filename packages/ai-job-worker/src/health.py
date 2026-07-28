"""Health check HTTP server for ECS task health monitoring.

Runs on a separate port alongside the SQS consumer to report
worker health status to the ECS task health check.
"""

import asyncio
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse
import structlog
import uvicorn

logger = structlog.get_logger()

# Shared state for health reporting
_health_state = {
    "started_at": None,
    "last_poll_at": None,
    "jobs_processed": 0,
    "jobs_failed": 0,
    "is_shutting_down": False,
}


def mark_started() -> None:
    _health_state["started_at"] = time.time()


def mark_poll() -> None:
    _health_state["last_poll_at"] = time.time()


def mark_job_processed() -> None:
    _health_state["jobs_processed"] += 1


def mark_job_failed() -> None:
    _health_state["jobs_failed"] += 1


def mark_shutting_down() -> None:
    _health_state["is_shutting_down"] = True


@asynccontextmanager
async def lifespan(app: FastAPI):
    mark_started()
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)


@app.get("/health")
async def health():
    """ECS health check endpoint.

    Returns 200 if the worker is operational.
    Returns 503 if the worker is shutting down or has not polled recently.
    """
    if _health_state["is_shutting_down"]:
        return JSONResponse(
            status_code=503,
            content={"status": "shutting_down"},
        )

    last_poll = _health_state["last_poll_at"]
    # If we have never polled and started more than 60s ago, unhealthy
    if last_poll is None and _health_state["started_at"]:
        elapsed = time.time() - _health_state["started_at"]
        if elapsed > 60:
            return JSONResponse(
                status_code=503,
                content={"status": "no_polls", "elapsed_seconds": elapsed},
            )

    # If last poll was more than 120s ago (2x long-poll timeout), unhealthy
    if last_poll and (time.time() - last_poll) > 120:
        return JSONResponse(
            status_code=503,
            content={"status": "stale", "seconds_since_poll": time.time() - last_poll},
        )

    return {
        "status": "healthy",
        "uptime_seconds": time.time() - (_health_state["started_at"] or time.time()),
        "jobs_processed": _health_state["jobs_processed"],
        "jobs_failed": _health_state["jobs_failed"],
    }


async def run_health_server(port: int) -> asyncio.Task:
    """Start the health check server as a background task."""
    config = uvicorn.Config(app, host="0.0.0.0", port=port, log_level="warning")
    server = uvicorn.Server(config)

    task = asyncio.create_task(server.serve())
    logger.info("health.started", port=port)
    return task
