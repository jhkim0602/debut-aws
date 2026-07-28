"""Tests for health check endpoint."""

import time
import pytest
from fastapi.testclient import TestClient

from src.health import app, _health_state, mark_started, mark_poll, mark_shutting_down, mark_job_processed, mark_job_failed


@pytest.fixture(autouse=True)
def reset_health_state():
    """Reset health state before each test."""
    _health_state["started_at"] = None
    _health_state["last_poll_at"] = None
    _health_state["jobs_processed"] = 0
    _health_state["jobs_failed"] = 0
    _health_state["is_shutting_down"] = False
    yield


@pytest.fixture
def client():
    """FastAPI test client."""
    return TestClient(app)


class TestHealthEndpoint:
    def test_healthy_after_start_and_poll(self, client):
        """Should return healthy when recently polled."""
        mark_started()
        mark_poll()

        response = client.get("/health")
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "healthy"
        assert "uptime_seconds" in data

    def test_healthy_shortly_after_start(self, client):
        """Should be healthy in the first 60s even without polls."""
        _health_state["started_at"] = time.time()

        response = client.get("/health")
        assert response.status_code == 200

    def test_shutting_down_returns_503(self, client):
        """Should return 503 when shutting down."""
        mark_started()
        mark_shutting_down()

        response = client.get("/health")
        assert response.status_code == 503
        data = response.json()
        assert data["status"] == "shutting_down"

    def test_stale_poll_returns_503(self, client):
        """Should return 503 when last poll was too long ago."""
        _health_state["started_at"] = time.time() - 200
        _health_state["last_poll_at"] = time.time() - 150  # 150s ago > 120s threshold

        response = client.get("/health")
        assert response.status_code == 503
        data = response.json()
        assert data["status"] == "stale"

    def test_no_polls_after_startup_returns_503(self, client):
        """Should return 503 if never polled after 60s."""
        _health_state["started_at"] = time.time() - 90  # 90s ago > 60s threshold

        response = client.get("/health")
        assert response.status_code == 503
        data = response.json()
        assert data["status"] == "no_polls"

    def test_tracks_job_counts(self, client):
        """Should report job processing counts."""
        mark_started()
        mark_poll()
        mark_job_processed()
        mark_job_processed()
        mark_job_failed()

        response = client.get("/health")
        data = response.json()
        assert data["jobs_processed"] == 2
        assert data["jobs_failed"] == 1

    def test_healthy_with_no_state(self, client):
        """Should return 200 when no state has been set (very early startup)."""
        response = client.get("/health")
        assert response.status_code == 200
