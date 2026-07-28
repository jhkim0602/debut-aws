"""Tests for execution port client."""

import pytest
import httpx
import respx

from src.execution_port import ExecutionPortClient


@pytest.fixture
def port_client():
    """Create an ExecutionPortClient with test base URL."""
    return ExecutionPortClient(base_url="http://test-api:4000", api_key="test-key")


class TestExecutionPortClient:
    @respx.mock
    async def test_start_job(self, port_client):
        """Should POST to /internal/jobs/{id}/start."""
        route = respx.post("http://test-api:4000/internal/jobs/job-001/start").respond(200)

        await port_client.start_job("job-001")

        assert route.called
        await port_client.close()

    @respx.mock
    async def test_complete_job(self, port_client):
        """Should POST output to /internal/jobs/{id}/complete."""
        route = respx.post("http://test-api:4000/internal/jobs/job-001/complete").respond(200)

        await port_client.complete_job("job-001", {"result": "data"})

        assert route.called
        request = route.calls[0].request
        assert b'"output"' in request.content
        await port_client.close()

    @respx.mock
    async def test_fail_job(self, port_client):
        """Should POST error to /internal/jobs/{id}/fail."""
        route = respx.post("http://test-api:4000/internal/jobs/job-001/fail").respond(200)

        await port_client.fail_job("job-001", {"code": "Error", "message": "boom"})

        assert route.called
        request = route.calls[0].request
        assert b'"error"' in request.content
        await port_client.close()

    @respx.mock
    async def test_start_job_server_error(self, port_client):
        """Should raise on 5xx responses."""
        respx.post("http://test-api:4000/internal/jobs/job-001/start").respond(500)

        with pytest.raises(httpx.HTTPStatusError):
            await port_client.start_job("job-001")

        await port_client.close()

    @respx.mock
    async def test_api_key_header(self, port_client):
        """Should include X-Internal-Key header when api_key is set."""
        route = respx.post("http://test-api:4000/internal/jobs/job-001/start").respond(200)

        await port_client.start_job("job-001")

        request = route.calls[0].request
        assert request.headers.get("X-Internal-Key") == "test-key"
        await port_client.close()

    async def test_close_idempotent(self, port_client):
        """Should be safe to call close multiple times."""
        await port_client.close()
        await port_client.close()  # Should not raise
