# Domain Entities — ai-jobs

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-11 (ai-jobs service definition, responsibilities, constraints)
- Consumes: `inception/application-design/components.md` §U5 (boundary, ownership, public interface)
- Consumes: `inception/application-design/component-methods.md` §7 U5 (JobConsumer, JobExecutionPort, handler protocols)
- Consumes: `inception/application-design/component-methods.md` §4.4 (JobExecutionPort TypeScript interface on U2 side)
- Consumes: `inception/requirements-analysis/requirements.md` §FR-INT-003 (report generation state/retry), §FR-INT-004 (provider failure preservation), §FR-INT-005 (no silent failure masking), §FR-INT-006 (authenticated principal), §FR-INT-007 (provider POC), §FR-INT-008 (audio non-retention)
- Consumes: `construction/data-contracts/functional-design/domain-entities.md` (canonical DDL authority, migration contract)
- Consumes: `inception/application-design/components.md` §U6 (content-ingestion library ports)

## 1. Purpose and Ownership Boundary

`ai-jobs` (U5) is a **stateless Python SQS consumer** deployed as D4 `ai-job-worker` on ECS Fargate. It owns zero persistent database tables. All durable job state — status, result, outbox, attempt history — is exclusively owned by U2 `job-control`. The entities in this document are either:

- **Transient in-memory value objects** held only during a single message processing cycle
- **Wire-format contracts** defining the shape of messages consumed from SQS or sent to U2's `JobExecutionPort`
- **LangGraph checkpoint state** persisted to DynamoDB by the LangGraph checkpointer (not PostgreSQL)

This service has **no PostgreSQL connection**, **no HTTP listener**, and **no persistent local state** beyond the DynamoDB checkpoint table used by LangGraph.

## 2. DynamoDB Table — LangGraph Checkpoints

### 2.1 `ai_jobs_langgraph_checkpoints`

LangGraph persists graph state for resumable multi-step workflows (report generation and portfolio generation only). This table is managed by the LangGraph `DynamoDBSaver` checkpointer.

| Attribute | DynamoDB Type | Key | Description |
|-----------|--------------|-----|-------------|
| `thread_id` | `S` (String, max 128) | PK | Format: `{graph_name}:{job_id}` e.g. `report:550e8400-e29b-41d4-a716-446655440000` |
| `checkpoint_ns` | `S` (String, max 64) | SK | LangGraph namespace, typically empty string `""` for root |
| `checkpoint_id` | `S` (String, max 128) | — | LangGraph-assigned monotonic checkpoint ID |
| `parent_checkpoint_id` | `S` (String, max 128) | — | Previous checkpoint for resume chain; `NULL` for first |
| `channel_values` | `M` (Map) | — | Serialized graph channel state (JSON-compatible map) |
| `channel_versions` | `M` (Map) | — | Per-channel version counters for conflict detection |
| `versions_seen` | `M` (Map) | — | Versions observed by each node for deduplication |
| `pending_sends` | `L` (List) | — | Enqueued messages to be delivered on resume |
| `created_at` | `S` (ISO 8601) | — | Checkpoint creation timestamp |
| `ttl` | `N` (Number) | — | DynamoDB TTL epoch seconds; set to `created_at + 7 days` |

**Provisioning**: On-demand capacity. TTL enabled on `ttl` attribute.

**GSI**: `checkpoint_id-index` — PK: `thread_id`, SK: `checkpoint_id` (for listing checkpoints by thread).

**Invariants**:
- `thread_id` embeds the `job_id` UUID; one thread per job execution attempt.
- TTL ensures abandoned checkpoints (from failed jobs) are garbage-collected within 7 days.
- No two concurrent writers for the same `thread_id` — lease exclusivity in U2 guarantees this.
- `channel_values` must not contain raw PII; only structured references (snapshot refs, resource refs).

### 2.2 `ai_jobs_langgraph_writes`

Pending writes table for the LangGraph `DynamoDBSaver` (stores intermediate writes before checkpoint commit).

| Attribute | DynamoDB Type | Key | Description |
|-----------|--------------|-----|-------------|
| `thread_id` | `S` (String, max 128) | PK | Same format as checkpoints table |
| `checkpoint_ns` | `S` (String, max 64) | SK prefix | Namespace |
| `checkpoint_id` | `S` (String, max 128) | SK suffix | Target checkpoint |
| `task_id` | `S` (String, max 128) | — | LangGraph task identifier |
| `idx` | `N` (Number) | — | Write sequence index |
| `channel` | `S` (String, max 64) | — | Target channel name |
| `type` | `S` (String, max 32) | — | Write type (e.g., `put`, `append`) |
| `value` | `M` (Map) | — | Serialized value |
| `ttl` | `N` (Number) | — | Same TTL policy as checkpoints |

**Provisioning**: On-demand capacity. TTL enabled.

## 3. Transient Value Objects (In-Memory)

### 3.1 `JobLease`

Returned by `JobExecutionPort.claim()`. Represents the worker's exclusive right to execute a job for a bounded time window. Deserialized from U2's HTTP response; never persisted locally.

```python
@dataclass(frozen=True, slots=True)
class JobLease:
    lease_id: UUID                    # Unique per claim attempt; new on retry after expiry
    job_id: UUID                      # The job being executed
    job_type: JobType                 # Discriminated enum (see §3.4)
    worker_id: str                    # Stable ECS task ID: "{cluster}:{task_id}"
    claimed_at: datetime              # UTC; when U2 granted the lease
    expires_at: datetime              # UTC; worker must heartbeat before this
    heartbeat_interval_s: int         # Seconds between required progress calls (typically 30)
    resource_ref: ResourceRef         # Primary resource (resume_id, portfolio_id, etc.)
    actor_subject: str                # Cognito sub of the requesting user
    input_snapshot_ref: SnapshotRef   # S3 ref to immutable input data snapshot
    input_hash: str                   # SHA-256 hex of canonical job input; idempotency key
    prompt_version: str               # Semantic version of prompt template (e.g. "1.2.0")
    schema_version: str               # Message envelope schema version (currently "1")
    correlation_id: str               # End-to-end tracing correlation ID (UUID hex)
    causation_id: Optional[UUID]      # Job that caused this job (None for user-initiated)
    cancel_requested: bool            # True if CANCEL_REQUESTED observed before handler start
    max_execution_s: int              # Hard execution timeout for this job type
```

**Invariants**:
- `expires_at > claimed_at` — enforced by U2 at claim time
- `heartbeat_interval_s` is always between 10 and 120 (U2 validation)
- `lease_id` is globally unique across all claim attempts; never reused
- `cancel_requested=True` at claim time means worker should skip execution and call `fail(CANCELLED)`
- `max_execution_s` bounds total handler wall time; worker raises `JOB_EXECUTION_TIMEOUT` if exceeded

### 3.2 `JobCommand`

The SQS message body after envelope deserialization. Corresponds to the `MessageEnvelope<JobRequest>` schema defined by U7 `data-contracts`.

```python
@dataclass(frozen=True, slots=True)
class JobCommand:
    # Envelope fields
    schema_version: str               # Must equal "1"; reject otherwise
    message_id: UUID                  # SQS message deduplication ID
    type: JobType                     # Job type discriminator enum
    occurred_at: datetime             # UTC; when job was submitted to U2
    correlation_id: str               # End-to-end correlation ID
    causation_id: Optional[UUID]      # Causation chain parent
    idempotency_key: str              # Deterministic key for claim deduplication
    actor_subject: str                # Cognito sub of submitting user
    resource_ref: ResourceRef         # Primary aggregate reference
    input_snapshot_ref: SnapshotRef   # Immutable snapshot of all inputs at submission time
    input_hash: str                   # SHA-256 of canonical input bytes
    deadline_at: datetime             # Hard deadline; fail immediately if past
    capability: AiCapability          # AI capability enum for Bedrock model selection
    prompt_version: str               # Prompt template version
    payload: dict[str, Any]           # Job-type-specific payload (validated per §3.5)
    # SQS metadata (not part of logical contract)
    receipt_handle: str               # SQS receipt handle for ack/nack
    approximate_receive_count: int    # Number of times SQS delivered this message
```

**Invariants**:
- `deadline_at` must be checked immediately upon receipt — never deferred to handler
- `schema_version != "1"` triggers immediate dead-letter (no parse attempt)
- `approximate_receive_count > max_retries_for_type` triggers dead-letter
- `input_hash` must be a 64-character lowercase hex string
- `payload` is opaque until validated against the type-specific schema

### 3.3 `ResourceRef` and `SnapshotRef` (Shared Value Types)

```python
@dataclass(frozen=True, slots=True)
class ResourceRef:
    kind: str               # e.g. "resume", "portfolio", "job_posting", "interview_session"
    id: UUID                # Aggregate root ID
    revision: Optional[int] # Aggregate revision at submission time (None for new)
    owner_subject: str      # Cognito sub of the resource owner

@dataclass(frozen=True, slots=True)
class SnapshotRef:
    bucket: str             # S3 bucket name
    key: str                # S3 object key (includes prefix and job_id)
    version_id: str         # S3 object version ID for immutability
    content_hash: str       # SHA-256 of snapshot content
    size_bytes: int         # Snapshot size for pre-validation
    content_type: str       # MIME type (e.g. "application/json")
```

### 3.4 `JobType` Enum

```python
class JobType(str, Enum):
    NORMALIZE_RESUME = "NORMALIZE_RESUME"
    GENERATE_TARGET_RESUME = "GENERATE_TARGET_RESUME"
    IMPORT_JOB_POSTING_URL = "IMPORT_JOB_POSTING_URL"
    GENERATE_PORTFOLIO = "GENERATE_PORTFOLIO"
    GENERATE_INTERVIEW_REPORT = "GENERATE_INTERVIEW_REPORT"
```

### 3.5 Job Type Payload Contracts

Each `JobCommand.type` has a strictly validated payload schema. Payloads are deserialized from `JobCommand.payload` using Pydantic models with `model_config = ConfigDict(extra="forbid")`.

**`NormalizeResumePayload`**:
```python
@dataclass(frozen=True, slots=True)
class NormalizeResumePayload:
    document_url: str              # S3 pre-signed URL; max 2048 chars; must match s3.*.amazonaws.com
    document_format: DocumentFormat # Enum: PDF, DOCX, TXT
    resume_id: UUID                # Target resume aggregate ID in U2
    user_id: UUID                  # Internal user ID (derived from actor_subject)
    max_pages: int                 # Maximum pages to process (default 20, max 50)
    language_hint: Optional[str]   # ISO 639-1 hint (e.g. "ko", "en"); None = auto-detect

class DocumentFormat(str, Enum):
    PDF = "PDF"
    DOCX = "DOCX"
    TXT = "TXT"
```

**`GenerateTargetResumePayload`**:
```python
@dataclass(frozen=True, slots=True)
class GenerateTargetResumePayload:
    source_resume_id: UUID         # Base resume aggregate ID
    job_posting_id: UUID           # Target job posting aggregate ID
    source_revision: int           # Resume revision at submission time (positive integer)
    job_posting_revision: int      # Job posting revision at submission time
    tailoring_strategy: str        # "match_keywords" | "rewrite_experience" | "full_optimization"
    output_language: str           # ISO 639-1 output language code
    max_sections: int              # Maximum output sections (default 8, max 15)
```

**`ImportJobPostingUrlPayload`**:
```python
@dataclass(frozen=True, slots=True)
class ImportJobPostingUrlPayload:
    url: str                       # Target URL; max 2048 chars; must pass SafeFetchPort policy
    policy_id: str                 # Allowlist policy identifier (e.g. "job_board_public")
    job_posting_id: UUID           # Target aggregate ID for result attachment
    expected_language: Optional[str]  # Hint for parser selection; None = auto-detect
    extraction_fields: list[str]   # Required fields to extract (validated subset of schema)
```

**`GeneratePortfolioPayload`**:
```python
@dataclass(frozen=True, slots=True)
class GeneratePortfolioPayload:
    portfolio_id: UUID             # Target portfolio aggregate ID
    source_revision: int           # Portfolio revision at submission time
    generation_config: PortfolioGenerationConfig  # Section/style configuration
    resume_id: UUID                # Source resume to draw from
    resume_revision: int           # Resume revision to use as source

@dataclass(frozen=True, slots=True)
class PortfolioGenerationConfig:
    sections: list[str]            # Ordered section slugs: hero, about, kpis, projects, experience, education, contact
    style: str                     # "professional" | "creative" | "minimal"
    tone: str                      # "formal" | "conversational" | "technical"
    max_projects: int              # Max projects to include (default 6, max 12)
    include_kpis: bool             # Whether to generate KPI section
```

**`GenerateInterviewReportPayload`**:
```python
@dataclass(frozen=True, slots=True)
class GenerateInterviewReportPayload:
    session_id: UUID               # Completed interview session ID (from U4)
    session_data_ref: SnapshotRef  # S3 reference to serialized session state
    interview_config_ref: SnapshotRef  # S3 reference to interview configuration
    actor_subject: str             # Cognito sub of the interviewee
    completion_sequence: int       # Session completion sequence number (positive integer)
    evaluation_dimensions: list[str]  # Dimension slugs to score (e.g. "technical", "communication")
    report_language: str           # ISO 639-1 output language for the report
```

## 4. Result Value Objects

All results share a common envelope and are discriminated by `job_type`. Results are serialized as JSON and passed to `JobExecutionPort.complete()`.

### 4.1 Common Result Envelope

```python
@dataclass(slots=True)
class JobResultEnvelope:
    job_id: UUID                   # Job that produced this result
    job_type: JobType              # Discriminator
    lease_id: UUID                 # Lease under which execution occurred
    source_revision: Optional[int] # Input resource revision (None when N/A)
    warnings: list[str]            # Non-fatal warnings (empty if clean)
    partial_sections: list[str]    # Sections that could not be fully generated
    ai_invocation_meta: AiInvocationMeta  # Provider/model/cost metadata
    completed_at: datetime         # UTC completion timestamp
    execution_duration_ms: int     # Wall time from claim to completion
    idempotency_key: str           # Echo back for U2 dedup verification

@dataclass(frozen=True, slots=True)
class AiInvocationMeta:
    capability: str                # AiCapability enum value used
    provider: str                  # Always "bedrock" in current design
    model_id: str                  # Bedrock model ID (e.g. "anthropic.claude-sonnet-4-20250514")
    prompt_version: str            # Template version used
    input_tokens: int              # Total input tokens across all invocations
    output_tokens: int             # Total output tokens
    total_invocations: int         # Number of Bedrock calls (including repairs)
    total_latency_ms: int          # Cumulative Bedrock response time
    cache_hit: bool                # True if result came from prompt cache
```

### 4.2 `NormalizedResumeResult`

```python
@dataclass(slots=True)
class NormalizedResumeResult(JobResultEnvelope):
    resume_sections: ResumeStructuredSections  # Fully typed structured output
    detected_skills: list[SkillTag]            # Max 100 items
    detected_experience_years: Optional[int]   # None if indeterminate
    detected_language: str                     # ISO 639-1 code
    confidence_score: float                    # 0.0-1.0; < 0.6 triggers warning
    document_metadata: DocumentMetadata        # Pages, word count, format details

@dataclass(frozen=True, slots=True)
class ResumeStructuredSections:
    personal_info: dict[str, str]   # name, email, phone, location (all optional)
    summary: Optional[str]          # Professional summary text
    experience: list[ExperienceEntry]
    education: list[EducationEntry]
    skills: list[SkillCategory]
    certifications: list[CertificationEntry]
    projects: list[ProjectEntry]
    additional: dict[str, str]      # Catch-all for unclassified sections

@dataclass(frozen=True, slots=True)
class DocumentMetadata:
    page_count: int
    word_count: int
    detected_format: str            # Actual format detected (may differ from claimed)
    extraction_method: str          # "pdfplumber" | "python-docx" | "plaintext"
```

### 4.3 `TargetResumeDraftResult`

```python
@dataclass(slots=True)
class TargetResumeDraftResult(JobResultEnvelope):
    draft_id: UUID                  # Deterministic: uuid5(NAMESPACE, f"{source_resume_id}:{job_posting_id}:{input_hash}")
    resume_sections: ResumeStructuredSections  # Tailored sections
    match_score: float              # 0.0-1.0 job posting relevance score
    key_matches: list[KeyMatch]     # Matched requirements with evidence
    gaps: list[str]                 # Unmatched requirements from posting
    base_revision: int              # Source resume revision consumed
    operation_id: UUID              # CAS operation ID for apply-draft
    expires_at: datetime            # Draft expiry: submission_time + 7 days

@dataclass(frozen=True, slots=True)
class KeyMatch:
    requirement: str                # From job posting
    evidence: str                   # From resume
    confidence: float               # 0.0-1.0
```

### 4.4 `JobPostingDraftResult`

```python
@dataclass(slots=True)
class JobPostingDraftResult(JobResultEnvelope):
    draft_id: UUID                  # Deterministic from URL + extraction timestamp
    extracted_fields: JobPostingFields  # Structured extraction
    provenance: FetchProvenance     # From content-ingestion library
    extraction_warnings: list[ExtractionWarning]  # Low-confidence fields
    partial: bool                   # True if one or more required fields missing
    url_canonical: str              # Canonicalized URL after redirect resolution

@dataclass(frozen=True, slots=True)
class JobPostingFields:
    title: Optional[str]
    company: Optional[str]
    location: Optional[str]
    employment_type: Optional[str]  # "full_time" | "part_time" | "contract" | "internship"
    description: Optional[str]
    requirements: list[str]
    preferred_qualifications: list[str]
    salary_range: Optional[str]
    application_deadline: Optional[str]  # ISO 8601 date
    posted_date: Optional[str]
    source_language: str            # Detected language of posting

@dataclass(frozen=True, slots=True)
class FetchProvenance:
    requested_url: str
    final_url: str
    redirect_chain: list[str]       # Empty if no redirects
    content_hash: str               # SHA-256 of fetched body
    byte_size: int
    content_type: str               # Detected MIME
    fetched_at: datetime            # UTC fetch timestamp
    parser_id: str                  # Parser that handled extraction

@dataclass(frozen=True, slots=True)
class ExtractionWarning:
    field: str                      # Field name with low confidence
    confidence: float               # 0.0-1.0
    reason: str                     # Why confidence is low
```

### 4.5 `PortfolioGenerationResult`

```python
@dataclass(slots=True)
class PortfolioGenerationResult(JobResultEnvelope):
    sections: dict[str, PortfolioSection]  # Keyed by section slug
    asset_refs: list[AssetRef]      # Generated or referenced CDN assets
    operation_id: UUID              # CAS operation ID for auto-save
    expires_at: datetime            # Draft expiry: submission_time + 7 days
    generation_stats: GenerationStats  # Per-section generation metadata

@dataclass(frozen=True, slots=True)
class PortfolioSection:
    slug: str                       # Section identifier
    title: str                      # Display title
    content: dict[str, Any]         # Section-specific structured content
    generated: bool                 # True if AI-generated; False if copied from source
    confidence: float               # 0.0-1.0 generation quality confidence

@dataclass(frozen=True, slots=True)
class AssetRef:
    asset_id: UUID
    kind: str                       # "tech_logo" | "background" | "project_image"
    cdn_path: str                   # S3+CloudFront path

@dataclass(frozen=True, slots=True)
class GenerationStats:
    sections_generated: int
    sections_skipped: int
    total_tokens_used: int
    generation_time_ms: int
```

### 4.6 `InterviewReportResult`

```python
@dataclass(slots=True)
class InterviewReportResult(JobResultEnvelope):
    overall_score: float            # 0.0-1.0; must be > 0 for valid result
    dimension_scores: dict[str, DimensionScore]  # Keyed by dimension slug
    strengths: list[str]            # Max 10 items
    improvements: list[str]         # Max 10 items
    turn_analyses: list[TurnAnalysis]  # Per-turn breakdown
    full_report_ref: SnapshotRef    # S3 reference to complete formatted report
    summary_text: str               # One-paragraph executive summary

@dataclass(frozen=True, slots=True)
class DimensionScore:
    dimension: str                  # e.g. "technical_depth", "communication", "problem_solving"
    score: float                    # 0.0-1.0
    reasoning: str                  # Brief justification
    evidence_turn_indices: list[int]  # Which turns contributed to this score

@dataclass(frozen=True, slots=True)
class TurnAnalysis:
    turn_index: int                 # 0-based index in session
    speaker: str                    # "interviewer" | "candidate"
    topic: str                      # Topic being discussed
    quality_signal: str             # "strong" | "adequate" | "weak" | "off_topic"
    note: str                       # Brief analysis note
```

## 5. Error Domain Objects

### 5.1 `AppError`

```python
@dataclass(frozen=True, slots=True)
class AppError:
    code: str                       # Stable error code (see §5.2)
    message: str                    # Human-readable description (never contains PII)
    retryable: bool                 # Whether SQS should redeliver
    details: dict[str, Any]         # Structured context (correlation_id, job_type, etc.)
    occurred_at: datetime           # UTC error timestamp
    source: str                     # Component that raised: "worker" | "bedrock" | "ingestion" | "port"
```

### 5.2 Error Code Catalog

| Code | Retryable | Source | Description |
|------|-----------|--------|-------------|
| `JOB_DEADLINE_EXCEEDED` | No | worker | `deadline_at` in the past at receipt |
| `JOB_SCHEMA_VERSION_MISMATCH` | No | worker | Unrecognized `schema_version` |
| `JOB_TYPE_UNKNOWN` | No | worker | No registered handler for `type` |
| `JOB_PAYLOAD_INVALID` | No | worker | Payload fails Pydantic validation |
| `JOB_ALREADY_TERMINAL` | No | port | U2 says job already completed/failed |
| `JOB_ALREADY_CLAIMED` | No | port | Another worker holds the lease |
| `JOB_LEASE_EXPIRED` | Yes | port | Lease expired during execution |
| `JOB_CANCEL_REQUESTED` | No | port | User cancelled; worker must stop |
| `JOB_EXECUTION_TIMEOUT` | No | worker | Handler exceeded `max_execution_s` |
| `DEPENDENCY_BEDROCK_THROTTLED` | Yes | bedrock | Bedrock 429 response |
| `DEPENDENCY_BEDROCK_ERROR` | Yes | bedrock | Bedrock 5xx response |
| `DEPENDENCY_BEDROCK_ACCESS_DENIED` | No | bedrock | Bedrock 4xx auth error |
| `DEPENDENCY_AI_OUTPUT_INVALID` | No | bedrock | Output fails schema validation after repair attempts |
| `DEPENDENCY_AI_EMPTY_RESULT` | No | bedrock | Zero/empty output that cannot be a valid result |
| `INGESTION_DOMAIN_NOT_ALLOWED` | No | ingestion | URL domain not in allowlist |
| `INGESTION_PRIVATE_IP_BLOCKED` | No | ingestion | DNS resolved to private/reserved IP |
| `INGESTION_FETCH_TIMEOUT` | Yes | ingestion | HTTP fetch timed out |
| `INGESTION_CONTENT_TOO_LARGE` | No | ingestion | Response exceeds max bytes |
| `INGESTION_PARSE_FAILED` | No | ingestion | Document parsing failed |
| `PORT_NETWORK_ERROR` | Yes | port | Network error calling JobExecutionPort |
| `PORT_TIMEOUT` | Yes | port | JobExecutionPort call timed out |
| `PORT_REJECTED` | No | port | U2 rejected the operation (non-specific) |
| `INTERNAL_UNEXPECTED` | No | worker | Unclassified exception |

## 6. Worker Identity Object

### 6.1 `ServicePrincipal`

```python
@dataclass(frozen=True, slots=True)
class ServicePrincipal:
    service_name: str               # "ai-job-worker" (static)
    worker_id: str                  # "{ecs_cluster}:{ecs_task_id}" — stable for task lifetime
    scopes: frozenset[str]          # Must include "execute:jobs"
    iam_role_arn: str               # ECS task role ARN for audit trail
    started_at: datetime            # When this worker process started (for staleness detection)
```

**Authentication**: The worker authenticates to U2's `JobExecutionPort` using IAM Signature V4. The ECS task role is configured with exactly the permissions needed: `execute:jobs` scope mapped via API Gateway resource policy or internal service mesh authorization.

## 7. Configuration Objects

### 7.1 `WorkerConfig`

```python
@dataclass(frozen=True, slots=True)
class WorkerConfig:
    sqs_queue_url: str              # Main job queue URL
    sqs_dlq_url: str                # Dead letter queue URL
    sqs_visibility_timeout_s: int   # Default 300 (5 min); must > max handler time
    sqs_max_messages: int           # Long-poll batch size (1-10, default 5)
    sqs_wait_time_s: int            # Long-poll wait (20s default)
    concurrency_limit: int          # Max parallel message handlers (default 5)
    job_execution_port_base_url: str  # U2 internal endpoint
    job_execution_port_timeout_s: int  # HTTP timeout for port calls (default 10)
    bedrock_model_id: str           # Primary Bedrock model
    bedrock_region: str             # AWS region for Bedrock calls
    bedrock_max_retries: int        # SDK-level retries (default 3)
    checkpoint_table_name: str      # DynamoDB table for LangGraph
    snapshot_bucket: str            # S3 bucket for input/output snapshots
    report_bucket: str              # S3 bucket for full report storage
    graceful_shutdown_timeout_s: int  # Time to finish in-flight before SIGKILL (default 60)
    log_level: str                  # "DEBUG" | "INFO" | "WARNING" | "ERROR"

@dataclass(frozen=True, slots=True)
class JobTypeConfig:
    job_type: JobType
    max_sqs_retries: int            # Before dead-letter
    max_model_repair_attempts: int  # JSON repair re-asks
    max_execution_s: int            # Hard timeout per handler
    concurrency_weight: int         # Semaphore slots consumed (1 for light, 2 for heavy)
    bedrock_model_override: Optional[str]  # Override model for this type (None = use default)
```

### 7.2 Per-Type Configuration Defaults

| Job Type | max_sqs_retries | max_model_repair | max_execution_s | concurrency_weight |
|----------|----------------|------------------|-----------------|-------------------|
| `NORMALIZE_RESUME` | 3 | 2 | 120 | 1 |
| `GENERATE_TARGET_RESUME` | 3 | 2 | 180 | 1 |
| `IMPORT_JOB_POSTING_URL` | 2 | 1 | 60 | 1 |
| `GENERATE_PORTFOLIO` | 3 | 2 | 300 | 2 |
| `GENERATE_INTERVIEW_REPORT` | 3 | 2 | 300 | 2 |

## 8. Entity Relationship Map

```
SQS Queue
  |
  | (delivers)
  v
JobCommand [transient, deserialized from SQS message body]
  |
  | (pre-flight checks: deadline, schema, receive count)
  |
  | (claim via HTTP to U2)
  v
JobLease [transient, returned by JobExecutionPort.claim()]
  |
  +---> HeartbeatTask [asyncio.Task, periodic progress() calls]
  |
  | (dispatch to typed handler)
  v
Handler [one of 5 registered handlers]
  |
  +---> (NORMALIZE_RESUME) ---> SafeFetchPort ---> Bedrock ---> NormalizedResumeResult
  +---> (GENERATE_TARGET_RESUME) ---> SnapshotStore ---> Bedrock ---> TargetResumeDraftResult
  +---> (IMPORT_JOB_POSTING_URL) ---> JobPostingUrlImporter ---> JobPostingDraftResult
  +---> (GENERATE_PORTFOLIO) ---> LangGraph[portfolio] ---> DynamoDB checkpoint ---> PortfolioGenerationResult
  +---> (GENERATE_INTERVIEW_REPORT) ---> LangGraph[report] ---> DynamoDB checkpoint ---> InterviewReportResult
  |
  v
JobResultEnvelope [transient, delivered to U2 via JobExecutionPort.complete()]
  |
  | (or)
  v
AppError [transient, delivered to U2 via JobExecutionPort.fail()]
```

## 9. SQS Message Lifecycle State Machine

```
                    +------------------+
                    |    IN_QUEUE       |
                    | (SQS invisible   |
                    |  timer starts)   |
                    +--------+---------+
                             |
                    SQS delivers to worker
                             |
                             v
                    +------------------+
                    |   RECEIVED       |
                    | (pre-flight      |
                    |  checks begin)   |
                    +--------+---------+
                             |
              +--------------+--------------+
              |              |              |
         deadline_at    schema !=     receive_count
          expired        "1"          > max_retries
              |              |              |
              v              v              v
        +----------+  +----------+  +----------+
        | DEADLINE |  | SCHEMA   |  | EXHAUST  |
        | REJECTED |  | REJECTED |  | DLQ      |
        | (ack)    |  | (ack+DLQ)|  | (ack+DLQ)|
        +----------+  +----------+  +----------+

              (all checks pass)
                             |
                             v
                    +------------------+
                    |   CLAIMING       |
                    | (HTTP to U2)     |
                    +--------+---------+
                             |
              +--------------+--------------+
              |              |              |
          claim OK     ALREADY_TERMINAL  ALREADY_CLAIMED
              |              |              |
              v              v              v
        +----------+  +----------+  +----------+
        | EXECUTING|  | SKIP     |  | SKIP     |
        | (handler |  | (ack)    |  | (ack)    |
        |  running)|  +----------+  +----------+
        +----+-----+
             |
      +------+------+
      |             |
   success       failure
      |             |
      v             v
+----------+  +----------+
| COMPLETED|  | FAILED   |
| (complete|  | (fail    |
|  + ack)  |  |  + ack/  |
+----------+  |  nack)   |
              +----------+
```

## 10. Invariants Summary

1. **No persistent local state**: All durable state lives in U2 (PostgreSQL) or DynamoDB (LangGraph checkpoints). Worker process restart loses zero committed work.
2. **Single writer per job**: U2's lease mechanism guarantees at most one worker executes a given job at any time. DynamoDB checkpoint writes are serialized under this guarantee.
3. **Deadline monotonicity**: Once `deadline_at` passes, no path leads to successful completion. Worker fails immediately; U2 records terminal failure.
4. **Heartbeat liveness**: A live worker must call `progress()` within `heartbeat_interval_s`. Failure to do so means U2 may reclaim the lease and assign to another worker.
5. **Result completeness**: No result type may have all-zero scores, all-empty sections, or zero-length content and still be reported as success.
6. **Schema forward-compatibility**: Unknown `schema_version` values are dead-lettered, never partially parsed.
7. **PII containment**: No PII (resume text, transcript, personal info) appears in logs, traces, or DynamoDB checkpoint `channel_values` in cleartext. Only typed references to S3 snapshots.
8. **Idempotent completion**: Calling `complete()` with the same `idempotency_key` on an already-completed job returns the existing terminal state without side effects.

## Review

**Verdict**: READY — Opus 4.6 max quality pass
