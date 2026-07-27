# Business Logic Model — web-features

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-13-web-features.md` |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` |
| Component Methods | `inception/application-design/component-methods.md` |
| Services | `inception/application-design/services.md` |

---

## Overview

Web-features business logic lives in custom React hooks and state machines within each feature package. Components are pure UI renderers; they call hooks for state and dispatch. The logic model below covers the key interaction flows per feature package.

---

## Package Architecture Pattern

Every feature package follows the same layering:

```
/career
  /hooks          <- business logic (useResumeList, useResumeEditor, etc.)
  /components     <- pure UI components (consume hooks or receive props)
  /types          <- view model types
  /utils          <- pure functions (completeness scoring, diff calculation, etc.)
  index.ts        <- public API surface (named exports only)
```

Feature packages export only named exports. Barrel `index.ts` exports are the sole dependency boundary; internal files are not imported cross-package.

---

## Career Package: Resume Editor Logic

### useResumeEditor(resumeId: string)

```
STATE:
  resume: ResumeDetail | null
  loadStatus: AsyncOperationState
  saveStatus: AsyncOperationState
  tailoringStatus: AsyncOperationState
  formState: FormState
  localEdits: Partial<ResumeDetail>  // in-memory pending changes

ON MOUNT:
  1. fetchResume(resumeId) via PlatformApiPort
  2. Set resume state
  3. Start job polling if resume.isLocked

FUNCTION: updateField(field, value)
  1. SET localEdits[field] = value
  2. SET formState.isDirty = true
  3. Run client-side validation; update formState.errors

FUNCTION: saveChanges()
  1. IF formState.isSubmitting: RETURN (no double-submit)
  2. SET formState.isSubmitting = true
  3. CALL PlatformApiPort.updateResume({
       resumeId, baseRevision: resume.baseRevision, ...localEdits })
  4. ON success:
     SET resume = response; CLEAR localEdits; SET formState.isDirty = false
  5. ON API validation error:
     SET formState.errors = parseApiErrors(response)
     # Do NOT clear localEdits; user input preserved
  6. ON stale revision error (409 STALE_REVISION):
     SHOW conflict dialog: "Resume was updated elsewhere. Reload?"
  7. SET formState.isSubmitting = false

FUNCTION: dispatchTailoring(targetPostingId, options)
  1. CALL PlatformApiPort.dispatchTailoring({ resumeId, targetPostingId, options })
  2. ON success: SET resume.isLocked = true; start polling
  3. ON error: display error notification

FUNCTION: pollJobStatus()
  # Called every 3 s while resume.isLocked
  job = PlatformApiPort.getJobStatus(resume.lockedBy)
  IF job.status IN [COMPLETED, FAILED, CANCELLED]:
    refetch resume (lock cleared server-side)
    IF job.status = COMPLETED AND job.jobType = AI_RESUME_TAILORING:
      NAVIGATE to tailoring review screen
    STOP polling
```

### Resume Completeness Scoring (pure function)

```
FUNCTION computeCompletenessScore(resume: ResumeDetail): number
  score = 0
  IF resume.personalInfo.fullName: score += 10
  IF resume.personalInfo.email: score += 5
  IF resume.personalInfo.linkedInUrl: score += 5
  IF resume.summary and len(summary) >= 100: score += 15
  IF workExperiences.length >= 1: score += 20
  IF workExperiences.length >= 2: score += 10
  IF educations.length >= 1: score += 10
  IF skills.length >= 5: score += 10
  IF certifications.length >= 1: score += 5
  IF projects.length >= 1: score += 10
  RETURN min(score, 100)
```

---

## Career Package: Tailoring Review Logic

### useTailoringReview(resumeId, tailoringJobId)

```
STATE:
  original: ResumeDetail
  tailored: TailoringResult
  acceptedFields: Set<string>
  reviewStatus: 'reviewing' | 'submitting' | 'done'

ON MOUNT:
  1. Load original resume
  2. Load tailoring result (job must be COMPLETED)
  3. IF result is STALE: show advisory banner; disable accept-all

FUNCTION: toggleAcceptField(fieldKey)
  IF acceptedFields.has(fieldKey): acceptedFields.delete(fieldKey)
  ELSE: acceptedFields.add(fieldKey)

FUNCTION: acceptAll()
  acceptedFields = allTailoredFieldKeys

FUNCTION: submitAccepted()
  1. CALL PlatformApiPort.acceptTailoringResult({
       resumeId, tailoringJobId, acceptedFields: [...acceptedFields] })
  2. ON success: NAVIGATE to resume editor
  3. ON stale error: show advisory warning
```

---

## Career Package: Job Posting Import Logic

### useJobPostingUrlImport()

```
STATE:
  rawUrl: string
  importStatus: AsyncOperationState
  extractedDraft: JobPostingDraftVM | null  // untrusted client extraction
  confirmedValues: Partial<JobPostingDraftVM>  // user-reviewed values
  step: 'input' | 'review' | 'confirmed'

FUNCTION: submitUrl(url)
  1. SET step = 'input' -> loading
  2. CALL PlatformApiPort.importJobPostingUrl({ url })
  3. ON success: SET extractedDraft = response; SET step = 'review'
  4. # extractedDraft is UNTRUSTED; display all fields for user review

FUNCTION: editExtractedField(field, value)
  confirmedValues[field] = value  // user override

FUNCTION: confirmAndCreate()
  1. MERGE extractedDraft with confirmedValues (confirmedValues win)
  2. CALL PlatformApiPort.createJobPosting({ ...mergedValues })
  3. ON success: NAVIGATE to posting detail; SET step = 'confirmed'
```

---

## Community Package: Feed Logic

### useCommunityFeed(filter?)

```
STATE:
  posts: FeedPost[]
  cursor: string | null
  hasMore: boolean
  loadStatus: AsyncOperationState

ON MOUNT: fetchPage(cursor=null)

FUNCTION: fetchPage(cursor)
  result = PlatformApiPort.getFeedPosts({ cursor, limit=20, filter })
  IF cursor == null: SET posts = result.items
  ELSE: APPEND result.items to posts
  SET cursor = result.nextCursor; SET hasMore = result.hasMore

FUNCTION: toggleLike(postId)
  # Optimistic update
  1. SET post.isLikedByCurrentUser = !current; adjust likeCount
  2. CALL PlatformApiPort.toggleLike({ postId })
  3. ON failure: REVERT optimistic change; show error notification

FUNCTION: toggleBookmark(postId)
  # Optimistic update (same pattern as toggleLike)
```

---

## Interview Package: Session Launch Logic

### useInterviewSession(sessionId?)

```
STATE:
  session: InterviewSessionVM | null
  launchStatus: AsyncOperationState

FUNCTION: startNewSession(resumeId, interviewType)
  1. ticket = PlatformApiPort.issueInterviewTicket({ resumeId, interviewType })
  2. NAVIGATE to /interview/session/[ticket.sessionId]
  # WebSocket connection is managed by the shell (web-shell-core), not the feature

FUNCTION: viewReport(sessionId)
  1. CALL PlatformApiPort.getInterviewSession(sessionId)
  2. IF session.reportJobStatus.status = COMPLETED:
     NAVIGATE to /interview/report/[sessionId]
  ELSE:
     SHOW "Report is being generated" with job progress
```

---

## Content Package: Feed and Bookmark Logic

### useContentFeed(category?)

```
STATE:
  items: ContentItemVM[]
  cursor: string | null
  hasMore: boolean
  bookmarkedIds: Set<string>

ON MOUNT:
  1. fetchItems(cursor=null)
  2. fetchBookmarkedIds() -> bookmarkedIds

FUNCTION: fetchItems(cursor)
  result = PlatformApiPort.getContentFeed({ cursor, limit=20, category })
  IF cursor == null: SET items = result.items
  ELSE: APPEND result.items
  cursor = result.nextCursor

FUNCTION: toggleBookmark(itemId)
  wasBookmarked = bookmarkedIds.has(itemId)
  # Optimistic
  IF wasBookmarked: bookmarkedIds.delete(itemId)
  ELSE: bookmarkedIds.add(itemId)
  # API call
  result = wasBookmarked
    ? PlatformApiPort.removeBookmark({ itemId })
    : PlatformApiPort.addBookmark({ itemId })
  ON failure: REVERT optimistic change; show error notification
```

---

## Workspace Package: Shared Document Presence Logic

### useWorkspacePresence(workspaceId)

```
STATE:
  members: PresenceMemberVM[]
  connectionStatus: 'connecting' | 'connected' | 'disconnected'

ON MOUNT:
  1. Open presence subscription via PlatformApiPort.subscribePresence(workspaceId)
  2. Handle presence events: member_joined, member_left, member_updated

FUNCTION: updateMyPresence(cursorPosition, selection)
  PlatformApiPort.updatePresence({ workspaceId, cursorPosition, selection })
  # Debounced at 100ms; not throttled on user input
```

---

## Cross-Package Error Handling Pattern

All hooks follow the same error handling contract:

```
1. API errors are caught and mapped to user-facing messages:
   - 401: "Your session has expired. Please sign in again."
         -> call RouterPort.navigate('/auth/login')
   - 403: "You do not have permission to perform this action."
   - 404: "The item was not found."
   - 409: "A conflict occurred. Please reload and try again." (with specific reason message)
   - 422: Display field-level errors from API response
   - 5xx: "Something went wrong. Please try again later."

2. Raw error objects, stack traces, and API error codes are NEVER shown to users.

3. Network failures show: "Unable to connect. Check your connection and try again."

4. All error states set AsyncOperationState.status = 'error' and
   AsyncOperationState.error = userFacingMessage.
```

---

## Notification Polling

```
HOOK: useNotifications()

STATE:
  notifications: NotificationItem[]
  unreadCount: number
  pollInterval: 30000ms (30 s)

ON MOUNT: fetchNotifications()
START polling every 30 s

FUNCTION: markRead(notificationId)
  # Optimistic update
  notification.isRead = true; unreadCount--
  PlatformApiPort.markNotificationRead({ notificationId })
  ON failure: revert

FUNCTION: markAllRead()
  # Optimistic update all
  PlatformApiPort.markAllNotificationsRead()
  ON failure: refetch
```

---

## Review

**Verdict**: READY (gate: false — per-unit iteration, no gate at this step)
