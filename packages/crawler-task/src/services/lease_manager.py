"""Lease management for single-writer guarantee using DynamoDB CAS."""

from __future__ import annotations

import time
from uuid import UUID, uuid4

import structlog

from ..adapters.dynamodb_client import ConditionalCheckFailedError, DynamoDBClient
from ..adapters.postgresql_repository import PostgreSQLRepository
from ..domain.models import LeaseResult

logger = structlog.get_logger()


class LeaseManager:
    """Manages lease acquisition and release for crawler task exclusivity."""

    def __init__(
        self,
        dynamodb: DynamoDBClient,
        repository: PostgreSQLRepository,
    ) -> None:
        self._dynamodb = dynamodb
        self._repository = repository
        self._lease_token: UUID | None = None

    @property
    def lease_token(self) -> UUID | None:
        """The current lease token, if held."""
        return self._lease_token

    async def acquire(
        self,
        run_id: UUID,
        scheduled_at: str,
        task_arn: str,
        max_run_duration: int,
    ) -> LeaseResult:
        """Attempt to acquire the crawl lease.

        Uses DynamoDB conditional PutItem:
        - Succeeds if no lease exists OR existing lease is expired
        - Returns CONFLICT if another task holds an active lease
        """
        lease_token = uuid4()
        expires_at = int(time.time()) + max_run_duration

        try:
            await self._dynamodb.put_item(
                item={
                    "pk": "LEASE#active",
                    "sk": "CURRENT",
                    "run_id": str(run_id),
                    "lease_token": str(lease_token),
                    "acquired_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "expires_at": expires_at,
                    "task_arn": task_arn,
                },
                condition_expression="attribute_not_exists(pk) OR expires_at < :now",
                expression_values={":now": {"N": str(int(time.time()))}},
            )
        except ConditionalCheckFailedError:
            logger.info("lease_conflict", run_id=str(run_id))
            return LeaseResult.CONFLICT
        except Exception as e:
            logger.error("lease_acquisition_failed", run_id=str(run_id), error=str(e))
            return LeaseResult.ERROR

        # Record in PostgreSQL
        try:
            await self._repository.insert_crawl_run(
                run_id=run_id,
                scheduled_at=scheduled_at,
                lease_token=lease_token,
                max_run_duration=max_run_duration,
                task_arn=task_arn,
            )
        except Exception as e:
            logger.error("crawl_run_insert_failed", run_id=str(run_id), error=str(e))
            # Try to release the DynamoDB lease
            await self._release_dynamodb_lease(lease_token)
            return LeaseResult.ERROR

        self._lease_token = lease_token
        logger.info("lease_acquired", run_id=str(run_id), lease_token=str(lease_token))
        return LeaseResult.SUCCESS

    async def release(self, run_id: UUID) -> None:
        """Release the lease. Safe to call even if lease was reclaimed."""
        if not self._lease_token:
            return

        await self._release_dynamodb_lease(self._lease_token)
        self._lease_token = None

    async def _release_dynamodb_lease(self, lease_token: UUID) -> None:
        """Release the DynamoDB lease with conditional delete."""
        try:
            await self._dynamodb.delete_item(
                pk="LEASE#active",
                sk="CURRENT",
                condition_expression="lease_token = :expected",
                expression_values={":expected": {"S": str(lease_token)}},
            )
        except ConditionalCheckFailedError:
            logger.warning("lease_already_reclaimed", lease_token=str(lease_token))
        except Exception as e:
            logger.error("lease_release_failed", error=str(e))
