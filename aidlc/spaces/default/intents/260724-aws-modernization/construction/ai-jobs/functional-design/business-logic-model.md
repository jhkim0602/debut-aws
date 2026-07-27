# Business Logic Model — ai-jobs

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-11
- Consumes: `inception/application-design/component-methods.md` §7 U5 JobConsumer, JobExecutionPort, handler protocols
- Consumes: `construction/ai-jobs/functional-design/domain-entities.md`
- Consumes: `construction/ai-jobs/functional-design/business-rules.md`

## 1. Service Architecture

`ai-jobs` is a single-process Python asyncio service. Its main loop pulls messages from SQS and routes them to typed handlers. There is no HTTP server.

```
EntryPoint (main)
  │
  └─> SqsConsumerLoop
        │
        ├─> [for each message] MessageRouter.route(command: JobCommand)
        │      │
        │      ├─> DeadlineCheck (BR-AJ-03)
        │      ├─> SchemaVersionCheck (BR-AJ-04)
        │      ├─> JobExecutionPort.claim → JobLease (BR-AJ-05)
        │      ├─> HeartbeatTask (background, BR-AJ-06)
        │      ├─> HandlerDispatch
        │      │     ├─> ResumeNormalisationHandler
        │      │     ├─> TargetResumeGenerationHandler
        │      │     ├─> JobPostingUrlImportHandler
        │      │     ├─> PortfolioGenerationHandler
        │      │     └─> InterviewReportHandler
        │      │
        │      └─> ResultDelivery
        │            ├─> JobExecutionPort.complete (on success)
        │            └─> JobExecutionPort.fail (on error)
        │
        └─> SQS ack / nack / dead-letter
```

## 2. SQS Consumer Loop

```
ASYNC FUNCTION consumer_loop(consumer: JobConsumer):
  
  async for command in consumer.receive():
    correlation_id = command.correlation_id
    
    TRY:
      result = await process_message(command)
      await consumer.acknowledge(result.receipt)
    
    EXCEPT NonRetryableError AS e:
      await consumer.acknowledge(result.receipt)  # Ack to remove from queue
      logger.error("Non-retryable job failure", job_id=command.job_id, code=e.code)
    
    EXCEPT RetryableError AS e:
      await consumer.retry(result.receipt, delay=compute_backoff(command))
      logger.warning("Retryable job failure", job_id=command.job_id, code=e.code)
```

The consumer runs in a bounded semaphore to limit concurrency (configured per job type). This prevents the service from overloading Bedrock or U2's `JobExecutionPort`.

## 3. Message Processing Algorithm

```
ASYNC FUNCTION process_message(command: JobCommand) -> ProcessResult:
  
  # Step 1: Deadline check (BR-AJ-03)
  IF command.deadline_at < utcnow():
    await job_execution_port.fail(
      worker=service_principal,
      lease=None,  # No lease; special fail path for pre-claim deadline
      error=AppError(code="JOB_DEADLINE_EXCEEDED", retryable=False),
    )
    RETURN ProcessResult(receipt=command.receipt, acked=True)
  
  # Step 2: Schema version check (BR-AJ-04)
  IF command.schema_version != "1":
    logger.error("Unknown schema version", version=command.schema_version)
    RETURN ProcessResult(receipt=command.receipt, acked=True)  # Dead-letter
  
  # Step 3: Claim lease (BR-AJ-05)
  claim_result = await job_execution_port.claim(
    worker=service_principal,
    command=JobClaimRequest(
      job_id=command.job_id,
      job_type=command.type,
      idempotency_key=command.idempotency_key,
      correlation_id=command.correlation_id,
    )
  )
  
  IF claim_result.is_err:
    IF claim_result.error.code in {"JOB_ALREADY_TERMINAL", "JOB_ALREADY_CLAIMED"}:
      # Idempotent: another worker already completed or is running this job
      RETURN ProcessResult(receipt=command.receipt, acked=True)
    ELSE:
      # Retryable claim failure
      RAISE RetryableError(claim_result.error)
  
  lease = claim_result.value
  
  # Step 4: Start heartbeat background task
  heartbeat_task = asyncio.create_task(
    heartbeat_loop(lease, job_execution_port)
  )
  
  TRY:
    # Step 5: Execute handler
    handler = handler_registry.get(command.type)
    IF handler is None:
      RAISE NonRetryableError(AppError(code="JOB_TYPE_UNKNOWN"))
    
    result = await handler.handle(lease, command.payload)
    
    # Step 6: Deliver result
    complete_result = await job_execution_port.complete(
      worker=service_principal,
      lease=lease,
      result=result,
    )
    
    IF complete_result.is_err:
      # U2 rejected completion (e.g. CANCEL_REQUESTED, lease expired)
      logger.warning("Complete rejected by U2", error=complete_result.error.code)
      # Do not retry; U2 owns the decision
    
    RETURN ProcessResult(receipt=command.receipt, acked=True)
  
  EXCEPT Exception AS e:
    # Classify and fail
    app_error = classify_error(e)
    await job_execution_port.fail(
      worker=service_principal,
      lease=lease,
      error=app_error,
    )
    
    IF app_error.retryable:
      RAISE RetryableError(app_error)
    ELSE:
      RAISE NonRetryableError(app_error)
  
  FINALLY:
    heartbeat_task.cancel()
```

## 4. Heartbeat Loop

```
ASYNC FUNCTION heartbeat_loop(lease: JobLease, port: JobExecutionPort):
  interval = lease.heartbeat_interval_s
  
  WHILE True:
    await asyncio.sleep(interval * 0.8)  # Renew at 80% of interval
    
    TRY:
      result = await port.progress(
        worker=service_principal,
        lease=lease,
        update=JobProgress(status_message="Heartbeat", percent_complete=None),
      )
      IF result.is_err AND result.error.code == "JOB_LEASE_EXPIRED":
        logger.error("Lease expired; U2 will reclaim", job_id=lease.job_id)
        RETURN  # Let the main task fail
    
    EXCEPT asyncio.CancelledError:
      RETURN  # Normal cancellation on job completion
    
    EXCEPT Exception AS e:
      logger.warning("Heartbeat failed", error=str(e))
      # Continue; let the next heartbeat attempt resolve
```

## 5. Handler Implementations

### 5.1 Resume Normalisation Handler

```
ASYNC FUNCTION handle_normalize_resume(
    lease: JobLease,
    payload: NormalizeResumePayload
) -> NormalizedResumeResult:
  
  # Step 1: Fetch document from S3 (signed URL, not general SSRF)
  # S3 URLs use a specific policy allowing *.s3.amazonaws.com
  document = await safe_fetch_port.fetch(SafeFetchRequest(
    url=payload.document_url,
    policy_id="s3_signed_url",
    allowed_content_types=["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain"],
    total_timeout_ms=30000,
    max_decompressed_bytes=10_485_760,  # 10 MB
    max_redirect_hops=0,  # No redirects from S3 signed URLs
  ))
  
  IF document.is_err:
    RAISE NonRetryableError(document.error)
  
  # Step 2: Extract text from document
  text = extract_text(document.value, format=payload.document_format)
  
  # Step 3: Invoke Bedrock for structured extraction
  # Retry JSON repair up to 2 times (BR-AJ-12)
  structured = await invoke_bedrock_with_schema(
    capability="RESUME_NORMALIZE",
    prompt_version=lease.prompt_version,
    input_text=text,
    max_repair_attempts=2,
  )
  
  RETURN NormalizedResumeResult(
    job_id=lease.job_id,
    resume_sections=structured.sections,
    detected_skills=structured.skills,
    detected_experience_years=structured.experience_years,
    language=structured.language,
    confidence_score=structured.confidence,
    source_revision=None,  # N/A for import
    warnings=structured.warnings,
    partial_sections=structured.partial_sections,
    ai_invocation_meta=structured.meta,
    completed_at=utcnow(),
  )
```

### 5.2 Job Posting URL Import Handler

```
ASYNC FUNCTION handle_import_job_posting_url(
    lease: JobLease,
    payload: ImportJobPostingUrlPayload
) -> JobPostingDraftResult:
  
  # Delegate entirely to content-ingestion library (BR-AJ-08)
  draft_result = await job_posting_url_importer.extract_draft(
    ctx=JobContext(
      job_id=lease.job_id,
      correlation_id=lease.correlation_id,
    ),
    request=JobPostingUrlRequest(
      url=payload.url,
      policy_id=payload.policy_id,
    )
  )
  
  IF draft_result.is_err:
    # Classify: SSRF errors are non-retryable (BR-AJ-11)
    error = draft_result.error
    IF error.code in {"INGESTION_PRIVATE_IP_BLOCKED", "INGESTION_DOMAIN_NOT_ALLOWED", ...}:
      RAISE NonRetryableError(AppError(code=error.code, retryable=False))
    ELIF error.retryable:
      RAISE RetryableError(AppError(code=error.code, retryable=True))
    ELSE:
      RAISE NonRetryableError(AppError(code=error.code, retryable=False))
  
  draft = draft_result.value
  
  RETURN JobPostingDraftResult(
    job_id=lease.job_id,
    draft_id=draft.draft_id,
    extracted_fields=asdict(draft),
    provenance=draft.provenance,
    extraction_warnings=draft.extraction_warnings,
    partial=draft.partial,
    warnings=[],
    partial_sections=[],
    ai_invocation_meta=AiInvocationMeta(capability="JOB_POSTING_EXTRACT", ...),
    completed_at=utcnow(),
  )
```

### 5.3 Interview Report Handler (LangGraph)

```
ASYNC FUNCTION handle_generate_interview_report(
    lease: JobLease,
    payload: GenerateInterviewReportPayload
) -> InterviewReportResult:
  
  # Load session data from snapshot reference
  session_data = await snapshot_store.load(payload.session_data_ref)
  interview_config = await snapshot_store.load(payload.interview_config_ref)
  
  # Build LangGraph thread ID from job_id for idempotent resumption
  thread_id = f"report:{lease.job_id}"
  
  # Invoke LangGraph report graph
  # Graph handles: turn analysis → dimension scoring → summary generation → report assembly
  graph = build_report_graph(
    bedrock_client=bedrock_client,
    prompt_version=lease.prompt_version,
    checkpointer=langgraph_checkpointer,
  )
  
  # Resume from last checkpoint if available (idempotent re-execution)
  final_state = await graph.ainvoke(
    input={
      "session_data": session_data,
      "interview_config": interview_config,
      "actor_subject": payload.actor_subject,
    },
    config={"configurable": {"thread_id": thread_id}},
  )
  
  # Validate output (BR-AJ-09: no silent zero-score success)
  IF final_state.overall_score == 0.0 AND len(final_state.dimension_scores) == 0:
    RAISE NonRetryableError(AppError(
      code="DEPENDENCY_AI_EMPTY_RESULT",
      message="Report generation produced all-zero scores; not accepted as success",
    ))
  
  # Store full report to S3
  report_ref = await report_store.save(final_state.full_report, lease.job_id)
  
  RETURN InterviewReportResult(
    job_id=lease.job_id,
    overall_score=final_state.overall_score,
    dimension_scores=final_state.dimension_scores,
    strengths=final_state.strengths,
    improvements=final_state.improvements,
    turn_summaries=final_state.turn_summaries,
    full_report_ref=report_ref,
    warnings=final_state.warnings,
    partial_sections=final_state.partial_sections,
    ai_invocation_meta=final_state.meta,
    completed_at=utcnow(),
  )
```

### 5.4 Portfolio Generation Handler (LangGraph)

```
ASYNC FUNCTION handle_generate_portfolio(
    lease: JobLease,
    payload: GeneratePortfolioPayload
) -> PortfolioGenerationResult:
  
  # Load source resume data for context
  resume_snapshot = await snapshot_store.load_resume(payload.resume_id, payload.source_revision)
  
  thread_id = f"portfolio:{lease.job_id}"
  
  graph = build_portfolio_graph(
    bedrock_client=bedrock_client,
    prompt_version=lease.prompt_version,
    checkpointer=langgraph_checkpointer,
  )
  
  final_state = await graph.ainvoke(
    input={
      "portfolio_id": str(payload.portfolio_id),
      "source_revision": payload.source_revision,
      "generation_config": payload.generation_config,
      "resume_data": resume_snapshot,
    },
    config={"configurable": {"thread_id": thread_id}},
  )
  
  # Validate: no empty showcase silently returned (BR-AJ-09)
  IF all(len(v) == 0 for v in final_state.sections.values()):
    RAISE NonRetryableError(AppError(
      code="DEPENDENCY_AI_EMPTY_RESULT",
      message="Portfolio generation produced empty sections; not accepted",
    ))
  
  RETURN PortfolioGenerationResult(
    job_id=lease.job_id,
    sections=final_state.sections,
    asset_refs=final_state.asset_refs,
    source_revision=payload.source_revision,  # BR-AJ-14: CAS by U2
    operation_id=generate_uuid(),
    input_hash=lease.input_hash,
    expires_at=utcnow() + timedelta(days=7),
    warnings=final_state.warnings,
    partial_sections=final_state.partial_sections,
    ai_invocation_meta=final_state.meta,
    completed_at=utcnow(),
  )
```

## 6. Bedrock Invocation with JSON Repair

```
ASYNC FUNCTION invoke_bedrock_with_schema(
    capability: str,
    prompt_version: str,
    input_text: str,
    output_schema: dict,
    max_repair_attempts: int = 2,
) -> StructuredOutput:
  
  prompt = load_prompt_template(capability, prompt_version)
  messages = prompt.build_messages(input_text)
  
  repair_count = 0
  
  WHILE True:
    response = await bedrock_client.converse(
      model_id=BEDROCK_MODEL_ID,
      messages=messages,
      inference_config={
        "maxTokens": prompt.max_tokens,
        "temperature": 0.0,  # Deterministic output
      },
    )
    
    raw_text = extract_text_from_response(response)
    
    TRY:
      parsed = parse_and_validate(raw_text, output_schema)
      
      # Record invocation metadata
      meta = AiInvocationMeta(
        capability=capability,
        provider="bedrock",
        model=BEDROCK_MODEL_ID,
        prompt_version=prompt_version,
        input_hash=sha256(input_text.encode()).hexdigest(),
        latency_ms=response.latency_ms,
        usage=response.usage,
      )
      RETURN StructuredOutput(parsed, meta)
    
    EXCEPT JsonParseError OR SchemaValidationError:
      IF repair_count >= max_repair_attempts:
        # BR-AJ-09: Do not silently succeed with empty/invalid result
        RAISE NonRetryableError(AppError(
          code="DEPENDENCY_AI_OUTPUT_INVALID",
          message=f"Output schema validation failed after {repair_count} repair attempts",
        ))
      
      # Add repair request to messages
      messages = append_repair_request(messages, raw_text, output_schema)
      repair_count += 1
    
    EXCEPT BedrockThrottlingError:
      # Retryable (BR-AJ-11)
      RAISE RetryableError(AppError(code="DEPENDENCY_BEDROCK_THROTTLED", retryable=True))
    
    EXCEPT BedrockServiceError:
      RAISE RetryableError(AppError(code="DEPENDENCY_BEDROCK_ERROR", retryable=True))
```

## 7. Error Classification Table

```
FUNCTION classify_error(exception: Exception) -> AppError:
  
  MATCH exception:
    CASE IngestionError where code starts with "INGESTION_PRIVATE_IP_BLOCKED":
      RETURN AppError(code=exception.code, retryable=False)
    CASE IngestionError where code starts with "INGESTION_DOMAIN_NOT_ALLOWED":
      RETURN AppError(code=exception.code, retryable=False)
    CASE IngestionError where retryable=True:
      RETURN AppError(code=exception.code, retryable=True)
    CASE BedrockThrottlingError:
      RETURN AppError(code="DEPENDENCY_BEDROCK_THROTTLED", retryable=True)
    CASE BedrockServiceError (5xx):
      RETURN AppError(code="DEPENDENCY_BEDROCK_ERROR", retryable=True)
    CASE BedrockAccessError (4xx auth):
      RETURN AppError(code="DEPENDENCY_BEDROCK_ACCESS_DENIED", retryable=False)
    CASE SchemaValidationError:
      RETURN AppError(code="DEPENDENCY_AI_OUTPUT_INVALID", retryable=False)
    CASE DeadlineExceededError:
      RETURN AppError(code="JOB_DEADLINE_EXCEEDED", retryable=False)
    CASE JobExecutionPortError(code="JOB_LEASE_EXPIRED"):
      RETURN AppError(code="JOB_LEASE_EXPIRED", retryable=True)
    CASE _:
      RETURN AppError(code="INTERNAL_UNEXPECTED", retryable=False)
```

## 8. Concurrency and Resource Management

| Concern | Design |
|---------|--------|
| SQS message concurrency | Bounded semaphore per job type (configurable; default 5) |
| Bedrock calls per process | Shared async HTTP client with connection pool (max 20) |
| Heartbeat tasks | One `asyncio.Task` per active lease; cancelled on completion/failure |
| LangGraph checkpoint backend | DynamoDB or S3 (configurable; determined at infrastructure design) |
| Memory pressure | Handlers release document bytes after extraction; no large buffer retention |

## 9. Key Algorithm Invariants

1. A handler is never invoked without a valid `JobLease` from U2 (claim-before-execute).
2. `complete` is called with `source_revision` in all relevant result types to enable U2's CAS.
3. All Bedrock output is schema-validated before being wrapped in a result; empty/zero results are rejected.
4. LangGraph is used only for `GENERATE_INTERVIEW_REPORT` and `GENERATE_PORTFOLIO` handlers.
5. All URL fetches delegate to `content-ingestion` `SafeFetchPort` with a registered `policy_id`.
6. Non-retryable errors ack the SQS message; retryable errors nack.
7. Heartbeat renewal fires at 80% of the lease interval to leave a safety margin.
8. No database connection is opened; all state persistence goes through `JobExecutionPort`.

## Review

Verdict: READY (gate: false — per-unit iteration)
