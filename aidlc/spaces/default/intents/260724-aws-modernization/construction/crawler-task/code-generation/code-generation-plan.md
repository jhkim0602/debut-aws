# Code Generation Plan -- crawler-task

## Upstream Coverage

| Artifact | Path |
|---|---|
| Functional Design | `construction/crawler-task/functional-design/business-logic-model.md`, `domain-entities.md`, `business-rules.md` |
| NFR Requirements | `construction/crawler-task/nfr-requirements/security-requirements.md`, `performance-requirements.md`, `reliability-requirements.md`, `scalability-requirements.md`, `tech-stack-decisions.md` |
| NFR Design | `construction/crawler-task/nfr-design/security-design.md`, `logical-components.md`, `performance-design.md`, `reliability-design.md`, `scalability-design.md` |
| Infrastructure Design | `construction/crawler-task/infrastructure-design/deployment-architecture.md`, `infrastructure-services.md`, `monitoring-design.md`, `cicd-pipeline.md` |
| Existing Code | `/Users/junghwan/Desktop/aws-debut/packages/crawler-task/` |

---

## Gap Analysis

### Current State Summary

The existing implementation at `/Users/junghwan/Desktop/aws-debut/packages/crawler-task/` is a minimal prototype:
- **main.py**: Simple async handler that orchestrates fetch/parse/dedup, Lambda entry point
- **fetcher.py**: Basic SSRF validation (scheme + allowlist + private IP) and httpx fetch
- **parser.py**: Two parsers (JobBoardParser, BlogParser) using selectolax with naive CSS selectors
- **dedup.py**: In-memory deduplication only (no DynamoDB, no cross-source)
- **config.py**: Pydantic settings with minimal fields (no ECS/DynamoDB/SQS/Bedrock config)
- **Dockerfile**: Minimal single-stage build (not hardened)
- **Tests**: 19 test cases across 2 files (basic parser and SSRF tests only)

### Critical Gaps vs Design

| Gap | Design Requirement | Current State | Priority |
|---|---|---|---|
| Task orchestration | Full lease-based lifecycle (business-logic-model.md SS1) | Simple lambda handler, no lease | Critical |
| DynamoDB lease management | CAS-based single-writer (BR-CT-01 to BR-CT-03) | Not implemented | Critical |
| DynamoDB deduplication | Primary (source+extid) + secondary (hash) checks (BR-CT-07 to BR-CT-10) | In-memory set only | Critical |
| Source registry | PostgreSQL-backed with health tracking (domain-entities SS1.1) | Not implemented | Critical |
| SQS integration | FIFO queue publish with schema validation (BR-CT-25) | Not implemented | Critical |
| Parser registry | RSS/Atom/JSON Feed/HTML Scrape with canonicalization (business-logic-model SS6) | Only HTML parsers (JobBoard/Blog) | Critical |
| Configuration | Full ECS env vars + Secrets Manager (security-design SS4) | Minimal pydantic settings | High |
| SSRF guard | DNS resolution + IP pinning + redirect chain validation (security-design SS3) | Basic scheme/allowlist only | High |
| Retry with backoff | Exponential + jitter (BR-CT-12) | Not implemented | High |
| Enrichment service | Bedrock invocation with budget (business-logic-model SS4) | Not implemented | High |
| PostgreSQL repository | psycopg3 async pool with TLS (security-design SS2.2) | Not implemented | High |
| Cursor management | Per-source cursor advancement (business-logic-model SS7) | Not implemented | High |
| Source health / circuit breaker | consecutive_failures + auto-disable (BR-CT-15 to BR-CT-17) | Not implemented | High |
| Observability | Structured logging + metrics + tracing (logical-components SS6) | Basic structlog only | Medium |
| Container hardening | Multi-stage, non-root, cert bundle (security-design SS7) | Single-stage, root | Medium |
| Content validation | URL scheme + payload size (BR-CT-18, BR-CT-19) | Not implemented | High |
| Graceful shutdown | SIGTERM handling (logical-components SS1.1) | Not implemented | Medium |
| Test coverage | 80% line coverage minimum per workload | ~20% estimated (19 basic tests) | Critical |

---

## Implementation Plan

### Phase 1: Core Infrastructure (Configuration + AWS Clients + Database)

- [x] **Step 1.1** -- Rewrite `src/config.py` as full configuration model
  - Replace minimal Settings class with comprehensive Pydantic v2 model
  - Add all env vars from business-logic-model SS1.1: `ECS_RUN_ID`, `SCHEDULED_AT`, `TASK_ARN`, `MAX_RUN_DURATION`, `WARNING_BUFFER`, `ENRICHMENT_ENABLED`, `INGESTION_QUEUE_URL`, `AWS_REGION`, `DATABASE_URL`, `DYNAMODB_TABLE_NAME`, `ENRICHMENT_MODEL_ID`, `ENRICHMENT_MAX_CALLS_PER_RUN`, `ENRICHMENT_MAX_TOKENS_PER_RUN`
  - Add `model_config = ConfigDict(strict=True, frozen=True)` per security-design SS3.2
  - Add domain allowlist from existing code
  - **Traces to**: BR-CT-01 (lease config), BR-CT-02 (duration config), BR-CT-22 (enrichment budget config)
  - **File**: `src/config.py`

- [x] **Step 1.2** -- Create `src/infrastructure/secrets.py`
  - Implement `SecretProvider` class per security-design SS4.2
  - Single retrieval at startup, in-memory cache for task lifetime
  - `get_db_credentials() -> dict[str, str]`
  - `get_source_secret(source_id: str) -> dict[str, str] | None`
  - **Traces to**: SEC-SEC-001, PERF-CT-017
  - **File**: `src/infrastructure/secrets.py`

- [x] **Step 1.3** -- Create `src/infrastructure/ssrf_guard.py`
  - Implement full SSRF validation per security-design SS3.3
  - All BLOCKED_NETWORKS from business-logic-model SS5.1 (RFC 1918, link-local, loopback, carrier-grade NAT, multicast, reserved, IPv6)
  - `validate_resolved_ip(ip_str: str) -> None` raises `SSRFBlockedError`
  - `validate_url(url: str) -> None` for scheme + domain + DNS resolution
  - `validate_redirect(original_url: str, redirect_url: str) -> None`
  - **Traces to**: BR-CT-06, SEC-NET-001 to SEC-NET-008
  - **File**: `src/infrastructure/ssrf_guard.py`

- [x] **Step 1.4** -- Create `src/infrastructure/dns_resolver.py`
  - DNS pinning resolver per logical-components SS1.1
  - Resolve once, pin IP for SSRF safety
  - Cache per source (not across sources)
  - **Traces to**: BR-CT-06 (DNS rebinding prevention), PERF-CT-016
  - **File**: `src/infrastructure/dns_resolver.py`

- [x] **Step 1.5** -- Create `src/adapters/dynamodb_client.py`
  - Thin wrapper over aiobotocore DynamoDB operations
  - Methods: `get_item(pk, sk)`, `put_item(item, condition_expr)`, `delete_item(pk, sk, condition_expr)`, `query(pk, sk_prefix)`
  - Adaptive retry (boto3 retry mode)
  - **Traces to**: All DynamoDB operations in business-logic-model SS2, SS5
  - **File**: `src/adapters/dynamodb_client.py`

- [x] **Step 1.6** -- Create `src/adapters/postgresql_repository.py`
  - Async connection pool with psycopg3
  - `sslmode=verify-full` with RDS CA bundle
  - min_size=2, max_size=10, connection_timeout=10s, statement_timeout=30s
  - Methods: `insert_content_item()`, `insert_crawl_run()`, `update_crawl_run()`, `insert_source_run_result()`, `load_enabled_sources()`, `update_source_cursor()`, `update_source_health()`
  - Prepared statement reuse
  - **Traces to**: domain-entities SS1, security-design SS2.2, PERF-CT-006, PERF-CT-015, PERF-CT-020
  - **File**: `src/adapters/postgresql_repository.py`

- [x] **Step 1.7** -- Create `src/adapters/sqs_publisher.py`
  - SQS FIFO queue message publish
  - Pydantic model for message validation (BR-CT-25 schema)
  - `publish(message: CrawlItemMessage) -> str` returns message_id
  - MessageGroupId = source_id, MessageDeduplicationId = item_id
  - **Traces to**: BR-CT-25, PERF-CT-004
  - **File**: `src/adapters/sqs_publisher.py`

### Phase 2: Domain Services

- [x] **Step 2.1** -- Create `src/services/lease_manager.py`
  - Implement lease acquisition per business-logic-model SS2.1
  - DynamoDB PutItem with `ConditionExpression: attribute_not_exists(pk) OR expires_at < :now`
  - Release with conditional DeleteItem
  - Return CONFLICT/ERROR/SUCCESS enum
  - PostgreSQL crawl_run INSERT on acquisition
  - **Traces to**: BR-CT-01, BR-CT-02, BR-CT-03
  - **File**: `src/services/lease_manager.py`

- [x] **Step 2.2** -- Create `src/services/deduplication_service.py`
  - Two-tier DynamoDB dedup per business-logic-model SS5 (steps 5b, 5c)
  - Primary check: `SRC#{source_id}` + `EXT#{external_id}`
  - Secondary check: `HASH#{content_hash}` + `META`
  - Write dedup records only after SQS ACK (step 5h)
  - Configurable TTL (default 30 days)
  - **Traces to**: BR-CT-07, BR-CT-08, BR-CT-09, BR-CT-10, PERF-CT-003, PERF-CT-005
  - **File**: `src/services/deduplication_service.py`

- [x] **Step 2.3** -- Create `src/services/source_health_service.py`
  - Circuit breaker counter management
  - `update_health(source_id, status) -> None`
  - consecutive_failures logic: increment on FAILED, reset on SUCCESS, no-op on PARTIAL/SKIPPED
  - Auto-disable at threshold=5
  - Alert emission via structured log
  - **Traces to**: BR-CT-15, BR-CT-16, BR-CT-17
  - **File**: `src/services/source_health_service.py`

- [x] **Step 2.4** -- Create `src/services/cursor_manager.py`
  - Cursor build and advancement per business-logic-model SS7
  - Strategy dispatch: ETag, Last-Modified, high_watermark, page_token
  - Dirty cursor detection and recovery (BR-CT-14)
  - Advance only when enqueue success OR all duplicates (BR-CT-13)
  - **Traces to**: BR-CT-13, BR-CT-14, domain-entities SS3.2 (SourceCursor)
  - **File**: `src/services/cursor_manager.py`

- [x] **Step 2.5** -- Create `src/services/enrichment_service.py`
  - Bedrock InvokeModel for classification/summary per business-logic-model SS4
  - Budget tracking: max_calls_per_run, max_tokens_per_run
  - Circuit breaker: 50% failure in 10-call window -> skip remaining
  - Non-blocking: failure never promotes to item failure (BR-CT-21)
  - Insert enrichment_attempt record
  - **Traces to**: BR-CT-21, BR-CT-22, PERF-CT-007
  - **File**: `src/services/enrichment_service.py`

### Phase 3: Fetch Engine and Parsers

- [x] **Step 3.1** -- Rewrite `src/fetcher.py` as `src/adapters/fetch_engine.py`
  - Async httpx client with full retry logic per business-logic-model SS5.2
  - Exponential backoff with jitter: `base_ms * 2^attempt`, cap at 30s, +/-20% jitter
  - SSRF hook on each redirect (re-validate via SSRFGuard)
  - HTTP 304 handling (ETag/Last-Modified)
  - HTTP 429 with Retry-After parsing
  - Response size limit (10MB)
  - Secret injection for authenticated sources
  - Redirect limit (default 5, max 10)
  - Integration with DNSPinningResolver
  - **Traces to**: BR-CT-06, BR-CT-12, PERF-CT-001, business-logic-model SS3.2 step 3
  - **File**: `src/adapters/fetch_engine.py`

- [x] **Step 3.2** -- Rewrite `src/parser.py` as `src/adapters/parser_registry.py`
  - Full parser registry per business-logic-model SS6.1
  - Parsers: RSSParser, AtomParser, JSONFeedParser, HTMLScrapeParser
  - Normalize output to `RawItem` dataclass with: external_id, title, url, published_at, author, content, metadata
  - Canonicalization algorithm per SS6.2: lowercase, collapse whitespace, strip HTML, NFC normalize, SHA-256
  - Encoding detection: UTF-8 -> declared charset -> chardet fallback
  - **Traces to**: FR-CRW-001, PERF-CT-002, business-logic-model SS6
  - **File**: `src/adapters/parser_registry.py`

- [x] **Step 3.3** -- Create `src/domain/models.py`
  - Pydantic v2 domain models (strict=True, frozen=True):
    - `RawItem` -- parser output
    - `CrawlSource` -- source with fetch_config and cursor
    - `SourceRunResult` -- per-source outcome
    - `CrawlItemMessage` -- SQS message schema (BR-CT-25)
    - `EnrichmentBudget` -- mutable budget tracker
    - `SourceCursor` -- cursor state
    - `FetchConfig` -- fetch configuration
    - `EnrichmentResult` -- Bedrock output
    - `RawPayloadEnvelope` -- payload wrapper
    - `LeaseResult` enum (SUCCESS, CONFLICT, ERROR)
  - **Traces to**: domain-entities SS3 (all JSONB contracts), BR-CT-25
  - **File**: `src/domain/models.py`

### Phase 4: Core Orchestration

- [x] **Step 4.1** -- Create `src/core/task_orchestrator.py`
  - Top-level entry point per business-logic-model SS1.1 (CrawlerTaskMain algorithm)
  - Steps: validate env -> init clients -> acquire lease -> load sources -> process loop -> finalize -> release lease
  - Deadline guard: `now() >= lease_expires_at - warning_buffer`
  - Run status determination per SS1.2
  - Error classification (exit 0 for LEASE_CONFLICT, exit 1 for startup failure)
  - **Traces to**: BR-CT-01 to BR-CT-05, PERF-CT-008, PERF-CT-009
  - **File**: `src/core/task_orchestrator.py`

- [x] **Step 4.2** -- Create `src/core/source_processor.py`
  - Per-source processing pipeline per business-logic-model SS3.2
  - Steps: SSRF validate -> inject secrets -> fetch with retry -> parse -> item pipeline -> advance cursor -> update health
  - Per-source error boundary (BR-CT-11)
  - Deadline check before each source
  - **Traces to**: BR-CT-04 to BR-CT-06, BR-CT-11 to BR-CT-14
  - **File**: `src/core/source_processor.py`

- [x] **Step 4.3** -- Create `src/core/item_pipeline.py`
  - Per-item dedup + validate + persist + enqueue + optional enrich
  - Steps per business-logic-model SS3.2 step 5: canonicalize -> primary dedup -> secondary dedup -> validate URL -> sanitize payload -> persist to PG -> enqueue to SQS -> write dedup records -> optional enrich
  - Content validation: URL scheme restriction (BR-CT-18)
  - Payload size enforcement with truncation (BR-CT-19)
  - **Traces to**: BR-CT-07 to BR-CT-10, BR-CT-18, BR-CT-19, BR-CT-21
  - **File**: `src/core/item_pipeline.py`

- [x] **Step 4.4** -- Create `src/core/graceful_shutdown.py`
  - SIGTERM signal handler
  - Set shutdown flag; SourceProcessor checks flag before each source
  - Controlled finalization within 120s grace period
  - **Traces to**: logical-components SS1.1 (GracefulShutdown)
  - **File**: `src/core/graceful_shutdown.py`

### Phase 5: Observability

- [x] **Step 5.1** -- Create `src/observability/structured_logger.py`
  - structlog with JSON output for CloudWatch
  - Correlation ID = run_id bound on all log entries
  - Sensitive data sanitization processor (security-design SS5.2)
  - All observability events from business-logic-model SS11
  - **Traces to**: business-logic-model SS11, security-design SS5
  - **File**: `src/observability/structured_logger.py`

- [x] **Step 5.2** -- Create `src/observability/metrics_publisher.py`
  - CloudWatch custom metrics via PutMetricData
  - Metrics: CrawlerRunDuration, CrawlerItemsDiscovered, CrawlerItemsEnqueued, CrawlerItemsDeduplicated, CrawlerSourceFailures, CrawlerSourceDisabled, CrawlerEnrichmentTokens
  - **Traces to**: business-logic-model SS11 (CloudWatch Metric column)
  - **File**: `src/observability/metrics_publisher.py`

### Phase 6: Entry Point and Container

- [x] **Step 6.1** -- Rewrite `src/main.py`
  - Replace lambda_handler with ECS task entry point
  - Wire TaskOrchestrator with all dependencies
  - asyncio.run() with graceful shutdown
  - No HTTP server (BR-CT-23)
  - **Traces to**: BR-CT-23, business-logic-model SS1.1
  - **File**: `src/main.py`

- [x] **Step 6.2** -- Rewrite `Dockerfile`
  - Multi-stage build: builder + runtime
  - Non-root user (security-design SS7.1)
  - Copy RDS CA bundle
  - No secrets in image layers
  - ENTRYPOINT: `python -m src.main`
  - **Traces to**: security-design SS7.1, SS7.2
  - **File**: `Dockerfile`

- [x] **Step 6.3** -- Update `pyproject.toml`
  - Add dependencies per tech-stack-decisions SS2:
    - `aiobotocore>=2.15.0`
    - `psycopg[binary]>=3.2.0` (already present)
    - `psycopg-pool>=3.2.0`
    - `pydantic>=2.9.0` (already present)
    - `pydantic-settings>=2.5.0` (already present)
    - `structlog>=24.4.0` (already present)
    - `httpx>=0.28.0` (update from 0.27)
    - `tenacity>=9.0.0`
    - `opentelemetry-sdk>=1.28.0`
    - `opentelemetry-exporter-otlp>=1.28.0`
    - `feedparser>=6.0.0` (for RSS/Atom)
    - `chardet>=5.0.0`
  - Remove: `selectolax` (replaced by feedparser for RSS/Atom; HTML parsing uses stdlib)
  - Update dev dependencies:
    - `pytest>=8.3.0` (already present)
    - `pytest-asyncio>=0.24.0` (already present)
    - `pytest-cov>=6.0.0`
    - `moto[dynamodb,sqs,secretsmanager]>=5.0.0`
    - `respx>=0.22.0` (already present)
    - `factory-boy>=3.3.0`
    - `testcontainers>=4.8.0`
    - `mypy>=1.13.0`
    - `ruff>=0.8.0`
  - Add mypy config section
  - Add ruff config section
  - Add coverage config (target 80%)
  - **File**: `pyproject.toml`

- [x] **Step 6.4** -- Remove obsolete files
  - Remove `src/dedup.py` (replaced by `src/services/deduplication_service.py`)
  - Remove `src/fetcher.py` (replaced by `src/adapters/fetch_engine.py`)
  - Remove `src/parser.py` (replaced by `src/adapters/parser_registry.py`)
  - Update `src/__init__.py` with new module structure
  - **Traces to**: Project.md "replaced legacy leaves the active source"

### Phase 7: Tests -- Unit Tests

- [x] **Step 7.1** -- `tests/unit/test_config.py` (10 tests)
  - Test all env var parsing and validation
  - Test missing required vars raise ValidationError
  - Test default values
  - Test domain allowlist parsing
  - Test frozen config immutability
  - **File**: `tests/unit/test_config.py`

- [x] **Step 7.2** -- `tests/unit/test_ssrf_guard.py` (15 tests)
  - Test all blocked IPv4 ranges (10.x, 172.16.x, 192.168.x, 169.254.x, 127.x, 0.x, 100.64.x, 198.18.x, 224.x)
  - Test blocked IPv6 ranges (::1, fc00::, fe80::)
  - Test allowed public IPs pass
  - Test scheme validation (ftp/file/javascript rejected)
  - Test domain allowlist enforcement
  - Test redirect chain re-validation
  - Test IPv4-mapped IPv6 detection
  - **File**: `tests/unit/test_ssrf_guard.py`

- [x] **Step 7.3** -- `tests/unit/test_fetch_engine.py` (15 tests)
  - Test successful fetch (200 OK)
  - Test HTTP 304 returns empty (ETag match)
  - Test HTTP 429 with Retry-After header respected
  - Test HTTP 5xx triggers retry with exponential backoff
  - Test HTTP 4xx (400, 401, 403, 404, 410) fails immediately without retry
  - Test max_retries exhaustion returns MAX_RETRIES_EXCEEDED
  - Test response size limit (>10MB rejected)
  - Test redirect chain with SSRF re-validation
  - Test timeout enforcement
  - Test backoff_with_jitter formula correctness
  - Test secret header injection
  - **File**: `tests/unit/test_fetch_engine.py`

- [x] **Step 7.4** -- `tests/unit/test_parser_registry.py` (15 tests)
  - Test RSS parsing (valid feed with 10+ items)
  - Test Atom parsing (valid feed)
  - Test JSON Feed parsing
  - Test HTML scrape with configurable selectors
  - Test canonicalization determinism (same content -> same hash)
  - Test canonicalization normalization (whitespace, case, HTML strip, NFC)
  - Test malformed XML raises ParseError
  - Test malformed JSON raises ParseError
  - Test empty HTML selector returns empty list (not error)
  - Test encoding detection (UTF-8, EUC-KR, shift-JIS)
  - Test external_id extraction per source kind
  - Test published_at ISO 8601 normalization
  - **File**: `tests/unit/test_parser_registry.py`

- [x] **Step 7.5** -- `tests/unit/test_lease_manager.py` (12 tests)
  - Test successful lease acquisition (DynamoDB PutItem succeeds + PG insert)
  - Test lease conflict (ConditionalCheckFailedException -> CONFLICT)
  - Test lease release (conditional DeleteItem)
  - Test lease already reclaimed (release condition fails -> benign warning)
  - Test expired lease allows new acquisition
  - Test lease token stored in process memory
  - Test DynamoDB error returns ERROR
  - Test PostgreSQL partial unique index enforcement
  - **File**: `tests/unit/test_lease_manager.py`

- [x] **Step 7.6** -- `tests/unit/test_deduplication_service.py` (12 tests)
  - Test new item (both checks return None) -> not duplicate
  - Test primary dedup hit (SRC+EXT found) -> duplicate_id
  - Test secondary dedup hit (HASH found) -> duplicate_hash
  - Test dedup record write after SQS ACK
  - Test no dedup record on SQS failure
  - Test TTL calculation (default 30 days)
  - Test cross-source dedup (same hash, different source)
  - **File**: `tests/unit/test_deduplication_service.py`

- [x] **Step 7.7** -- `tests/unit/test_source_health_service.py` (12 tests)
  - Test increment on FAILED status
  - Test reset to 0 on SUCCESS
  - Test no change on PARTIAL
  - Test no change on SKIPPED
  - Test auto-disable at threshold=5
  - Test disabled_reason set on auto-disable
  - Test alert event emitted on auto-disable
  - Test re-enable preserves consecutive_failures counter
  - **File**: `tests/unit/test_source_health_service.py`

- [x] **Step 7.8** -- `tests/unit/test_cursor_manager.py` (12 tests)
  - Test ETag cursor from response header
  - Test Last-Modified cursor
  - Test high_watermark from max published_at
  - Test high_watermark fallback to last external_id
  - Test page_token extraction for HTML scrape
  - Test no advancement when zero enqueued + non-duplicate failures (BR-CT-13)
  - Test advancement when all items are duplicates
  - Test dirty cursor detection (is_clean=false)
  - **File**: `tests/unit/test_cursor_manager.py`

- [x] **Step 7.9** -- `tests/unit/test_enrichment_service.py` (12 tests)
  - Test successful enrichment (Bedrock call + PG persist)
  - Test budget tracking (calls and tokens consumed)
  - Test budget exhaustion -> remaining items skipped
  - Test throttling exception -> enrichment_status='failed', item still valid
  - Test timeout exception -> same
  - Test short content (<50 chars) -> skipped
  - Test circuit breaker triggers (50% failure in 10-call window)
  - Test enrichment failure never promotes to item failure
  - **File**: `tests/unit/test_enrichment_service.py`

- [x] **Step 7.10** -- `tests/unit/test_item_pipeline.py` (15 tests)
  - Test full pipeline: new item -> dedup pass -> validate -> persist -> enqueue -> dedup write
  - Test duplicate item (primary) -> skipped, not enqueued
  - Test duplicate item (secondary/hash) -> skipped
  - Test invalid URL scheme (javascript:) -> rejected, counted in failed
  - Test payload >64KB -> truncated with markers, still enqueued
  - Test SQS failure -> no dedup record, counted in failed
  - Test enrichment enabled and successful
  - Test enrichment disabled -> skipped
  - Test multiple items with mixed outcomes
  - **File**: `tests/unit/test_item_pipeline.py`

- [x] **Step 7.11** -- `tests/unit/test_task_orchestrator.py` (12 tests)
  - Test full successful run (all sources OK -> status=completed)
  - Test partial run (deadline reached -> status=partial)
  - Test lease conflict (exit 0)
  - Test startup validation failure (missing env -> exit 1)
  - Test empty sources (finalize immediately with completed)
  - Test source ordering (by consecutive_failures ASC, last_run_at ASC)
  - Test finalization writes totals to crawl_run
  - Test run status determination algorithm
  - **File**: `tests/unit/test_task_orchestrator.py`

- [x] **Step 7.12** -- `tests/unit/test_source_processor.py` (12 tests)
  - Test successful source processing (fetch -> parse -> items -> cursor advance)
  - Test per-source fault isolation (exception in source A does not affect B)
  - Test SSRF blocked source -> FAILED with SSRF_BLOCKED
  - Test secret injection for authenticated source
  - Test deadline exceeded mid-source
  - Test HTTP 304 (no new content)
  - Test parse error -> source FAILED
  - **File**: `tests/unit/test_source_processor.py`

- [x] **Step 7.13** -- `tests/unit/test_sqs_publisher.py` (10 tests)
  - Test message serialization matches BR-CT-25 schema
  - Test MessageGroupId = source_id
  - Test MessageDeduplicationId = item_id
  - Test SQS error handling
  - Test message body validation via Pydantic model
  - **File**: `tests/unit/test_sqs_publisher.py`

- [x] **Step 7.14** -- `tests/unit/test_domain_models.py` (10 tests)
  - Test RawItem validation (required fields)
  - Test CrawlItemMessage schema compliance
  - Test FetchConfig validation (headers must not contain secrets per BR-CT-20)
  - Test SourceCursor kinds
  - Test EnrichmentBudget has_capacity and consume
  - **File**: `tests/unit/test_domain_models.py`

### Phase 8: Tests -- Integration Tests

- [x] **Step 8.1** -- `tests/integration/test_dynamodb_operations.py` (10 tests)
  - Use moto to mock DynamoDB
  - Test lease acquire/release cycle
  - Test dedup write/read cycle
  - Test TTL attribute presence
  - Test conditional expression failures
  - Test concurrent lease acquisition (simulate race)
  - **File**: `tests/integration/test_dynamodb_operations.py`

- [x] **Step 8.2** -- `tests/integration/test_sqs_integration.py` (10 tests)
  - Use moto to mock SQS FIFO queue
  - Test message publish and receive
  - Test deduplication within 5-minute window (same MessageDeduplicationId)
  - Test MessageGroupId ordering guarantee
  - Test message body deserialization from consumer perspective
  - **File**: `tests/integration/test_sqs_integration.py`

- [x] **Step 8.3** -- `tests/integration/test_end_to_end_run.py` (10 tests)
  - Mock all external services (DynamoDB, SQS, HTTP, PostgreSQL)
  - Test complete run lifecycle: startup -> lease -> sources -> process -> finalize -> release
  - Test partial run (deadline triggered)
  - Test run with mixed source outcomes (success + partial + failed)
  - Test run with enrichment enabled
  - Test run with all duplicates (no new items)
  - **File**: `tests/integration/test_end_to_end_run.py`

### Phase 9: Test Configuration and Fixtures

- [x] **Step 9.1** -- Create `tests/conftest.py`
  - Shared fixtures: mock AWS clients (moto), mock config, sample sources, sample items
  - Factory functions for test data
  - async event loop fixture
  - **File**: `tests/conftest.py`

- [x] **Step 9.2** -- Create `tests/__init__.py` and `tests/unit/__init__.py` and `tests/integration/__init__.py`
  - Package markers
  - **Files**: `tests/__init__.py`, `tests/unit/__init__.py`, `tests/integration/__init__.py`

- [x] **Step 9.3** -- Update `pyproject.toml` pytest configuration
  - Add `[tool.pytest.ini_options]` with asyncio_mode, testpaths, markers
  - Add `[tool.coverage.run]` and `[tool.coverage.report]` with 80% threshold
  - Add `[tool.mypy]` strict configuration
  - Add `[tool.ruff]` with security rules enabled
  - **File**: `pyproject.toml`

### Phase 10: Cleanup and Verification

- [x] **Step 10.1** -- Remove old test files
  - Remove `tests/test_parser.py` (replaced by `tests/unit/test_parser_registry.py`)
  - Remove `tests/test_fetcher.py` (replaced by `tests/unit/test_fetch_engine.py` and `tests/unit/test_ssrf_guard.py`)
  - **Files to remove**: `tests/test_parser.py`, `tests/test_fetcher.py`

- [x] **Step 10.2** -- Create `src/__init__.py` package structure
  - Ensure all new subdirectories have `__init__.py`:
    - `src/infrastructure/__init__.py`
    - `src/adapters/__init__.py`
    - `src/services/__init__.py`
    - `src/core/__init__.py`
    - `src/domain/__init__.py`
    - `src/observability/__init__.py`
  - **Files**: 6 `__init__.py` files

- [x] **Step 10.3** -- Verify type safety
  - Run mypy in strict mode across all source files
  - Fix any type errors
  - **Command**: `mypy --strict src/`

- [x] **Step 10.4** -- Verify test suite passes
  - Run full test suite with coverage
  - Verify >= 80% line coverage
  - **Command**: `pytest --cov=src --cov-report=term-missing --cov-fail-under=80`

---

## Execution Order and Dependencies

```
Phase 1 (infra) ──┐
                  ├──> Phase 2 (services) ──> Phase 4 (orchestration) ──> Phase 6 (entry/container)
Phase 3 (fetch/parse) ─┘                                                          │
                                                                                   v
Phase 5 (observability) ──────────────────────────────────────────────> Phase 10 (verify)
                                                                                   ^
Phase 7 (unit tests) ─────────────────────────────────────────────────────────────┘
Phase 8 (integration tests) ──────────────────────────────────────────────────────┘
Phase 9 (test config) ────────────────────────────────────────────────────────────┘
```

---

## Test Coverage Summary

| Category | Files | Estimated Tests | Coverage Target |
|---|---|---|---|
| Unit tests (14 files) | `tests/unit/test_*.py` | ~174 tests | 80%+ line coverage on src/ |
| Integration tests (3 files) | `tests/integration/test_*.py` | ~30 tests | Critical paths |
| **Total** | **17 test files** | **~204 tests** | **80% minimum** |

---

## Business Rule Traceability

| Business Rule | Implementation Step | Test Step |
|---|---|---|
| BR-CT-01 Single concurrent run | Step 2.1 (lease_manager) | Step 7.5 |
| BR-CT-02 Lease duration bound | Step 4.1 (task_orchestrator) | Step 7.11 |
| BR-CT-03 Lease release | Step 2.1 (lease_manager) | Step 7.5 |
| BR-CT-04 Enabled sources only | Step 4.1 (load_enabled_sources) | Step 7.11 |
| BR-CT-05 Processing order by health | Step 4.1 (source ordering) | Step 7.11 |
| BR-CT-06 Runtime SSRF validation | Step 1.3, 1.4, 3.1 | Step 7.2, 7.3 |
| BR-CT-07 Primary dedup | Step 2.2 | Step 7.6 |
| BR-CT-08 Secondary dedup | Step 2.2 | Step 7.6 |
| BR-CT-09 Dedup window TTL | Step 2.2 | Step 7.6 |
| BR-CT-10 Dedup after SQS ACK | Step 2.2, 4.3 | Step 7.6, 7.10 |
| BR-CT-11 Per-source fault isolation | Step 4.2 | Step 7.12 |
| BR-CT-12 Retry with backoff | Step 3.1 | Step 7.3 |
| BR-CT-13 Cursor advancement | Step 2.4 | Step 7.8 |
| BR-CT-14 Dirty cursor recovery | Step 2.4 | Step 7.8 |
| BR-CT-15 Consecutive failure counting | Step 2.3 | Step 7.7 |
| BR-CT-16 Auto-disable at threshold | Step 2.3 | Step 7.7 |
| BR-CT-17 Partial success no circuit break | Step 2.3 | Step 7.7 |
| BR-CT-18 URL scheme restriction | Step 4.3 | Step 7.10 |
| BR-CT-19 Payload size enforcement | Step 4.3 | Step 7.10 |
| BR-CT-20 No secrets in stored config | Step 3.3 (FetchConfig validation) | Step 7.14 |
| BR-CT-21 Enrichment non-blocking | Step 2.5 | Step 7.9 |
| BR-CT-22 Enrichment budget | Step 2.5 | Step 7.9 |
| BR-CT-23 No HTTP server | Step 6.1 | Step 7.11 |
| BR-CT-24 Shared library isolated exec | Step 6.3 (separate deps) | N/A (infrastructure) |
| BR-CT-25 SQS message schema | Step 1.7, 3.3 | Step 7.13, 7.14 |

---

## Requirement Traceability

| Requirement | Implementation Steps |
|---|---|
| FR-CRW-001 (fetch, normalize, deduplicate, store) | Steps 3.1, 3.2, 2.2, 1.6, 4.3 |
| FR-CRW-002 (daily schedule, operator re-process) | Step 4.1, 6.1 (ECS+EventBridge entry) |
| FR-CRW-003 (retry, isolation, no blocking) | Steps 3.1, 4.2 (retry + fault isolation) |
| FR-CRW-004 (enrichment failure != content loss) | Step 2.5 (non-blocking enrichment) |
| FR-CRW-005 (operator visibility: metrics, dashboards) | Step 5.1, 5.2 (observability) |
| FR-CRW-006 (source disable + reason) | Step 2.3 (circuit breaker + auto-disable) |
