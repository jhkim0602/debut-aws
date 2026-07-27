# Business Logic Model — interview-runtime

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-10-interview-runtime.md` |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` |
| Component Methods | `inception/application-design/component-methods.md` |
| Services | `inception/application-design/services.md` |

---

## Overview

The interview-runtime service is a FastAPI application with three surfaces: an HTTP REST API (ticket issuance, session creation, report retrieval), a WebSocket endpoint (real-time audio and state machine), and background task processors (LangGraph plan generation, audio pipeline, report dispatch). LangGraph manages the session-level plan and resume logic. The hot audio path (STT, TTS) is handled by direct SDK calls, not LangGraph graph edges, to minimize latency.

---

## HTTP API: Ticket Issuance Flow

```
POST /api/v1/interviews/ticket

REQUEST: { resumeId, interviewType }
AUTH: Cognito JWT (required)

1. VALIDATE interviewType in allowed values
2. RESOLVE userId from JWT sub claim
3. FIND or CREATE session:
   a. LOAD active session for user if exists (status IN [INITIALIZING, ACTIVE, PAUSED])
   b. IF no active session: CREATE new session (see Session Creation Flow)
   c. sessionId = session.sessionId

4. CHECK session is resumable:
   IF session.status = COMPLETED OR ABANDONED: RETURN 409 (SESSION_TERMINAL)

5. CREATE ticket:
   ticket = { ticketId=newUUID(), sessionId, userId, resumeId,
              interviewType, issuedAt=now(), expiresAt=now()+120s,
              redeemed=False }
   ticketStore.put(ticket)

6. RETURN 200 { ticketId, sessionId, expiresAt }
```

---

## Session Creation Flow

```
FUNCTION createSession(userId, resumeId, interviewType) -> InterviewSession

1. LOAD resume summary from platform-api (userId, focusAreas only)
   IF NOT FOUND: raise 404

2. CREATE session record:
   sessionId = newUUID()
   session = { sessionId, userId, resumeId, interviewType,
               status=INITIALIZING, turns=[], currentTurnIndex=0,
               version=1, createdAt=now() }
   sessionStore.put(session)

3. DISPATCH background task: generateInterviewPlan(sessionId, resumeId, interviewType)
   # Non-blocking; plan is ready before the client sends first audio

4. RETURN session
```

---

## LangGraph: Plan Generation

```
BACKGROUND TASK: generateInterviewPlan(sessionId, resumeId, interviewType)
  # Runs in FastAPI BackgroundTasks or async task queue

1. LOAD resume focus areas from platform-api
2. INVOKE LangGraph graph: plan_generation_graph
   inputs = { resumeId, interviewType, focusAreas }
   checkpoint_saver = DynamoDB checkpoint saver keyed by sessionId
   plan = await plan_generation_graph.ainvoke(inputs, config={"configurable":{"thread_id":sessionId}})

3. BUILD InterviewPlan from graph output:
   { questionCount, questions=[PlannedQuestion(...)], focusAreas, generatedAt, modelVersion }

4. CAS UPDATE session:
   sessionStore.conditionalUpdate(
     pk=sessionId, condition: status=INITIALIZING AND version=session.version,
     set: { plan=plan, status=ACTIVE, startedAt=now(),
            langGraphCheckpoint=checkpoint_saver.get(sessionId),
            version++ }
   )

5. IF session has an active WS connection:
   ws.send({ type: "session_ready", questionCount: plan.questionCount })
```

---

## WebSocket Lifecycle Flow

```
WS CONNECT: ws://host/api/v1/interviews/ws

PHASE 1 — Auth Before Accept (within 5 s):
  1. WAIT for first message
  2. IF timeout (5 s): close(4003, AUTH_TIMEOUT)
  3. PARSE message: { type: "auth", ticketId }
  4. LOAD ticket from ticketStore
  5. VALIDATE:
     - ticket found AND not redeemed AND expiresAt > now() -> else 4001/4002
     - ticket.userId matches connection's JWT userId -> else 4005 (UNAUTHORIZED)
  6. MARK ticket.redeemed = True
  7. ACQUIRE session lease:
     CAS UPDATE session: leaseToken=newUUID(), leaseExpiresAt=now()+30s, connectionId=wsConnId, version++
     condition: (leaseToken IS NULL) OR (leaseExpiresAt < now())
     IF conditionFailed: close(4004, SESSION_IN_USE)
  8. SEND { type: "auth_ok", sessionId, currentTurnIndex, status }

PHASE 2 — Session Loop:
  WHILE connection is open:
    RECEIVE message from client
    ROUTE by message.type:
      "start_turn"    -> handleStartTurn(session, turnIndex)
      "audio_chunk"   -> handleAudioChunk(session, turnIndex, chunkData, sequenceNumber)
      "end_response"  -> handleEndResponse(session, turnIndex)
      "skip_question" -> handleSkipQuestion(session, turnIndex)
      "end_session"   -> handleEndSession(session)
      "heartbeat"     -> sendPong(); extend leaseExpiresAt

ON DISCONNECT:
  SET session.leaseExpiresAt = now() (expire lease immediately)
  IF session.status = ACTIVE: SET session.status = PAUSED
  START reconnect window timer (120 s)
  IF timer expires and session still PAUSED: SET session.status = ABANDONED
```

---

## Turn Processing Pipeline

### handleStartTurn(session, turnIndex)

```
1. VALIDATE turnIndex == session.currentTurnIndex
2. LOAD question = session.plan.questions[turnIndex]
3. UPDATE turn: status=QUESTION_READY, startedAt=now()
4. WRITE LangGraph checkpoint before audio collection
5. SEND { type: "question", turnIndex, questionText=question.questionText,
           competency=question.competency, expectedDuration=question.expectedDuration }
6. UPDATE turn: status=AWAITING_RESPONSE
```

### handleAudioChunk(session, turnIndex, chunkData, sequenceNumber)

```
1. VALIDATE chunk size <= 1 MB: IF > 1 MB -> send { type: "error", code: CHUNK_TOO_LARGE }
2. VALIDATE turn.status = AWAITING_RESPONSE
3. CHECK turn duration: elapsed = now() - turn.startedAt
   IF elapsed > 300 s: send { type: "max_duration_reached" }; handleEndResponse()
4. GENERATE S3 key: sessions/{sessionId}/turns/{turnId}/{chunkId}.webm
5. STREAM chunk bytes to S3 (direct put-object; no local buffer)
6. APPEND AudioChunkRef to turn.audioChunks
```

### handleEndResponse(session, turnIndex)

```
1. UPDATE turn: status=TRANSCRIBING, responseEndedAt=now()
2. DISPATCH async pipeline: processTurn(sessionId, turnIndex)
3. SEND { type: "processing", turnIndex }
```

### processTurn(sessionId, turnIndex) [async pipeline]

```
1. LOAD turn audio chunks from S3 (in sequence order)
2. STT:
   transcript, confidence = await stt_client.transcribe(audioChunks)
   UPDATE turn: transcript=transcript, transcriptConfidence=confidence,
                status=EVALUATING

3. LLM EVALUATION:
   eval_payload = { questionText, transcript, competency, confidence }
   IF confidence < 0.6: eval_payload.lowConfidence = True
   evaluation = await llm_client.evaluate(eval_payload)
   # LLM receives NO PII beyond competency label
   VALIDATE feedback length: truncate > 500; pad < 100
   UPDATE turn: llmEvaluation=evaluation

4. TTS:
   audioData = await tts_client.synthesize(evaluation.feedback)
   s3Key = sessions/{sessionId}/turns/{turnId}/feedback.mp3
   PUT audioData to S3 at s3Key
   UPDATE turn: ttsFeedbackAudio={ s3Key }, status=COMPLETE, completedAt=now()

5. CHECKPOINT session to DynamoDB (full session state)

6. SEND to WS client:
   { type: "turn_complete", turnIndex,
     evaluation: { overallScore, strengths, improvements, feedback },
     feedbackAudioUrl: presignedS3Url(s3Key, ttl=300s) }

7. INCREMENT session.currentTurnIndex
8. IF currentTurnIndex >= plan.questionCount:
   handleSessionComplete(sessionId)
ELSE:
   SEND { type: "next_turn_ready", nextTurnIndex=currentTurnIndex }
```

---

## Session Completion Flow

```
FUNCTION handleSessionComplete(sessionId)

1. CAS UPDATE session: status=COMPLETED, completedAt=now(), version++
2. RELEASE lease: leaseToken=null, leaseExpiresAt=null

3. DISPATCH report job via job-control:
   IF session.reportJobId IS NULL:
     jobId = newUUID()
     jobControlClient.createJob({ jobId, jobType=INTERVIEW_REPORT,
       payload={ sessionId, userId=session.userId } })
     UPDATE session: reportJobId=jobId

4. SEND to WS client: { type: "session_complete", reportJobId }
5. CLOSE WS connection gracefully (code 1000)
```

---

## Session Resume (Reconnect) Flow

```
ON RECONNECT (new WS connection after disconnect):

1. Auth-before-accept succeeds (new ticket required)
2. LOAD session: status must be PAUSED (not ABANDONED)
3. RESTORE LangGraph state from session.langGraphCheckpoint
4. CHECK current turn status:
   IF currentTurn.status IN [AWAITING_RESPONSE, TRANSCRIBING]:
     # Partial turn; restart it
     DISCARD partial audio chunks from S3
     RESET turn: status=QUESTION_READY, audioChunks=[], responseEndedAt=null
     SEND { type: "turn_restart", turnIndex=currentTurnIndex }
   IF currentTurn.status = EVALUATING:
     # Pipeline is running; re-attach and wait for turn_complete
     SEND { type: "turn_in_progress", turnIndex=currentTurnIndex }
5. SET session.status = ACTIVE
6. SEND { type: "session_resumed", currentTurnIndex, plan.questionCount }
```

---

## Report Generation (Background Job, processed by job-control worker)

```
JOB: INTERVIEW_REPORT (worker outside FastAPI process)

1. LOAD InterviewSession from DynamoDB (sessionId from payload)
2. VALIDATE session.status = COMPLETED
3. AGGREGATE turn evaluations:
   overallScore = weighted_average(turns.llmEvaluation.overallScore)
   competencyProfile = merge_average(turns.llmEvaluation.competencyScore)
4. IDENTIFY top strengths and development areas across all turns
5. GENERATE recommendedPracticeAreas based on lowest competency scores
6. CREATE InterviewReport: persist to DynamoDB
7. RETURN report summary as job result to job-control (CompleteJob)
```

---

## Observability Events

| Event | Trigger |
|---|---|
| `ticket.issued` | Ticket creation |
| `ticket.redeemed` | WS auth success |
| `ticket.expired` | WS auth with expired ticket |
| `session.created` | New session |
| `session.plan_ready` | LangGraph plan generated |
| `session.active` | Session enters ACTIVE |
| `session.paused` | Client disconnect |
| `session.resumed` | Reconnect within window |
| `session.abandoned` | Reconnect window expired |
| `session.completed` | All turns done |
| `turn.started` | Turn enters AWAITING_RESPONSE |
| `turn.transcribed` | STT complete |
| `turn.evaluated` | LLM evaluation complete |
| `turn.feedback_ready` | TTS complete |
| `turn.low_confidence` | STT confidence < 0.6 |
| `report.dispatched` | Report job created |

---

## Review

**Verdict**: READY (gate: false — per-unit iteration, no gate at this step)
