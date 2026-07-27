# AWS Debut Interaction Specification

## 1. 목적과 상위 계약

이 문서는 `mockups.md`의 W1~W10과 62개 라우트 대장을 실제 상호작용·상태 전이·포커스·오류 계약으로 구체화한다. 새 기능을 정의하지 않으며, 현재 코드만 존재하는 동작은 운영 의도가 확인될 때까지 `UNVERIFIED`로 취급한다.

근거:

- `wireframes.md`: 화면별 구조와 상태 경계
- `user-flow.md`: 접근·계정, 면접, 협업, 콘텐츠·커뮤니티, 공통 웹 흐름
- `stories.md`: US-01~11의 Given/When/Then과 전환 종료 계약
- `requirements.md`: FR-BAS-001~005, NFR-UX-001~005, 명시적 오류·보안·복구 요구
- `team-practices.md`: 결정적 합성 데이터, 위험 기반 테스트, 안정 오류와 상관 ID, 레거시 제거 증거

승인된 대표 표시 범위는 라이트 테마, `768×1024`, `1440×900`이다. `390×844` 대표 캡처와 다크 테마는 제외한다. `639/640`, `767/768`, `1023/1024`, `1279/1280`에서는 레이아웃 경계를 검사하며, 390 제거를 모바일·below-md 동작 전체 폐기로 해석하지 않는다.

## 2. 공통 Interaction 상태 모델

모든 비동기 상호작용은 다음 상태를 명시적으로 갖는다.

```text
idle
  └─ user action → validating
       ├─ invalid → validation-error → editing
       └─ valid → submitting
            ├─ confirmed success → success
            ├─ stable expected failure → recoverable-error
            ├─ authorization failure → denied / re-auth
            └─ unexpected failure → system-error + correlation ID
```

실시간 상호작용은 다음 상태를 추가한다.

```text
connecting → connected → degraded → reconnecting
                    └──────────────→ disconnected

local change → pending confirmation → confirmed
                               └────→ failed/recoverable
```

불변식:

1. 서버·DB·공급자 확인 전에는 `success`로 전환하지 않는다.
2. 실패를 빈 목록·0점·완료 화면으로 바꾸지 않는다.
3. 재시도는 중복 mutation·중복 보고서·중복 알림을 만들지 않는다.
4. 인증 실패와 권한 거부를 구별한다.
5. 사용자가 수정할 수 있는 입력은 실패 후 보존한다.
6. 오류는 안정 코드·사람이 이해할 메시지·상관 ID를 가진다.
7. 화면이 바뀌면 새 `h1` 또는 주 콘텐츠 시작점으로, dialog가 닫히면 호출 요소로 포커스를 이동한다.

## 3. 핵심 여정 상호작용

| Story | 시작 | 핵심 상호작용 | 성공 종료 | 실패·복구 |
|---|---|---|---|---|
| US-01 | `/login` 또는 보호 경로 | 로그인 → `next` 복귀 → 프로필 조회 | 승인된 프로필과 세션 상태 | 재로그인, 안전한 기본 경로, 안정 인증 오류 |
| US-02 | Career nav | 경력 목록 → 생성/편집 → 저장 | 변경된 레코드와 확인 상태 | 입력 보존, validation/system error, 재시도 |
| US-03 | resumes/portfolios/jobs | 목록·wizard·공개 미리보기 | 승인된 결과와 공개 범위 | 비공개 차단, 미확인 동작은 처분 대장 |
| US-04 | board list/detail | 읽기·작성·댓글·편집 | 소유권 규칙을 만족한 단일 mutation | 권한 거부, conflict, 입력 보존 |
| US-05 | squad/alerts | 참여 상태 전이·알림 처리 | 허용된 상태와 단일 알림 처리 | 중복 방지, 미확인 동작 보류 |
| US-06 | insights | 필터·목록·상세·외부 출처 | 정규화 콘텐츠와 최신성 상태 | 부분 처리, 출처 실패 격리 |
| US-08 | workspace | 인증·멤버십 확인 → 입장 | 허용된 room 연결 | 입장 전 거부, 권한 철회 시 명시적 종료 |
| US-09 | workspace detail | 편집·채팅·보드 → 확인 → 재연결 | 마지막 영구 상태 복구 | pending/failed 구별, 안전한 재동기화 |
| US-10 | interview setup | 입력·준비 검증 → room → turn | 세션·턴·소유권 연결 | 장치/공급자/인증 오류와 허용된 대안 |
| US-11 | room/result | 장애 → degraded → 재시도/이어하기 → report | 진행·보고서 복구 | 중복 보고서 0, 확인 상태 보존 |

US-07 크롤러 운영 UI는 `/admin`의 운영 의도가 확인되지 않았으므로 새 운영 화면을 추정하지 않는다. 실행·재처리·감사 요구는 Application/Functional Design에서 CLI·운영 인터페이스를 결정하되, 사용자 화면을 추가하면 별도 UI 승인 대상이다.

## 4. Component Specifications

### 4.1 GlobalShell

| Field | Value |
|---|---|
| Component | `GlobalShell` |
| Description | 전역 header, navigation, main, footer와 인증·알림 진입을 소유 |
| Category | layout / navigation |

#### States

| State | Description | Trigger |
|---|---|---|
| session-loading | 사용자 세션 확인 중 | initial load |
| anonymous | 비로그인 메뉴 | session absent |
| authenticated | 알림·사용자 메뉴 표시 | session valid |
| session-expired | 재인증 필요 | protected request 401 |
| standalone | `/p/*`에서 전역 shell 숨김 | route match |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `pathname` | string | yes | — | active navigation과 standalone 판정 |
| `session` | `SessionState` | yes | — | 인증 표현 |
| `alerts` | `AlertSummary` | no | empty | 알림 상태 |
| `children` | ReactNode | yes | — | route content |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처는 제외하지만 639/767 경계 probe에서 overflow·action·focus를 보호한다. 현재 코드 동작은 운영 의도로 자동 확정하지 않는다. |
| `768–1023` | 겹침·overflow 없이 태블릿 기준선을 만족하고 활성 경로·포커스를 보존한다. |
| `1024–1279` | 경계 검사 대상; 실제 nav 배치는 EN-01 capture로 고정한다. |
| `≥1280` | 데스크톱 header와 footer 구조를 유지한다. |

#### Accessibility

| Requirement | Implementation |
|---|---|
| Landmarks | `header`, 이름 있는 `nav`, `main`, `footer` |
| Keyboard | skip link → header controls → main → footer 순서 |
| Labels | icon-only 알림·사용자 제어에 accessible name |
| Screen reader | active route와 세션 만료를 텍스트로 전달 |
| Focus | route 이동 시 main 시작점, menu 종료 시 trigger 복귀 |

#### Usage Example

```tsx
<GlobalShell pathname={pathname} session={session} alerts={alerts}>
  <RouteContent />
</GlobalShell>
```

### 4.2 AuthDialog

| Field | Value |
|---|---|
| Component | `AuthDialog` |
| Description | 로그인·가입 공급자 선택과 보호 경로 복귀를 처리 |
| Category | dialog / input / feedback |

#### States

| State | Description | Trigger |
|---|---|---|
| closed | 숨김 | initial/dismissed |
| open | action 가능 | login requested |
| authenticating | 중복 action 차단 | provider selected |
| error | 안정 오류와 재시도 | provider/session failure |
| success | 안전한 `next`로 이동 | session confirmed |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `open` | boolean | yes | — | dialog 표시 |
| `nextPath` | string | no | `/` | 검증된 복귀 경로 |
| `providers` | `AuthProvider[]` | yes | — | 승인된 인증 공급자 |
| `onClose` | function | yes | — | 닫기와 포커스 복귀 |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe와 기능·보안 계약은 유지 |
| `768–1023` | viewport 안에서 제목·action·오류가 잘리지 않음 |
| `≥1024` | 승인된 dialog 폭과 중앙 배치 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| ARIA | Radix `Dialog`, 제목·설명 연결 |
| Keyboard | Tab trap, Esc 닫기, Enter/Space activation |
| Error | `aria-describedby` 또는 live region으로 오류 연결 |
| Focus | 열림 시 제목/첫 action, 닫힘 시 호출 요소 |

#### Usage Example

```tsx
<AuthDialog open={open} nextPath={safeNext} providers={providers} onClose={close} />
```

### 4.3 AsyncCollection

| Field | Value |
|---|---|
| Component | `AsyncCollection` |
| Description | Career, Community, Insights, Workspace 목록의 상태를 일관되게 표현 |
| Category | display / feedback |

#### States

| State | Description | Trigger |
|---|---|---|
| loading | 데이터 대기 | query pending |
| ready | 1개 이상 결과 | query success |
| empty | 정상 0건 | success with zero |
| partial | 일부 결과와 실패 | partial provider result |
| error | 목록을 만들 수 없음 | query failure |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `status` | `loading\|ready\|empty\|partial\|error` | yes | — | 현재 상태 |
| `items` | object[] | yes | `[]` | 표시 항목 |
| `emptyAction` | `Action` | no | — | 유효한 다음 행동 |
| `retry` | function | no | — | 허용된 재시도 |
| `correlationId` | string | no | — | 오류 추적 |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe에서 상태·action 유실 검사 |
| `768–1023` | 카드 열 수·aside 배치는 EN-01 기준선에 고정 |
| `≥1024` | 현재 grid/list와 desktop aside 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| Structure | `ul/ol` 또는 이름 있는 results region |
| State | 결과 수·빈 상태·오류를 텍스트로 제공 |
| Keyboard | filter 다음 결과로 논리적 이동 |
| Partial | 실패 범위와 성공 범위를 색 이외로 구별 |

#### Usage Example

```tsx
<AsyncCollection status={status} items={items} retry={retry} correlationId={id} />
```

### 4.4 RecordEditor

| Field | Value |
|---|---|
| Component | `RecordEditor` |
| Description | Career·Community의 생성/편집/wizard 입력과 저장 계약 |
| Category | input / feedback |

#### States

| State | Description | Trigger |
|---|---|---|
| editing | 수정 가능 | initial/load success |
| validating | client/server validation | submit |
| invalid | field/summary errors | validation failure |
| saving | 중복 submit 차단 | valid submit |
| conflict | 동시 변경 충돌 | stable conflict |
| saved | 서버·DB 확인 완료 | confirmed response |
| system-error | 입력 보존과 재시도 | unexpected failure |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `schema` | typed schema | yes | — | 단일 검증 계약 |
| `initialValue` | object | yes | — | 합성 또는 승인된 데이터 |
| `version` | string | no | — | optimistic concurrency |
| `onSubmit` | async function | yes | — | 저장 |
| `onCancel` | function | yes | — | 안전한 복귀 |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe에서 입력·오류·action 유실 검사 |
| `768–1023` | label과 입력, 오류가 잘리지 않고 action이 viewport 안에 남음 |
| `≥1024` | 현재 column·wizard·preview 배치 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| Labels | 모든 입력에 visible label 또는 명시적 연결 |
| Errors | field error + error summary + focus 이동 |
| Disabled | 이유 없는 disabled 금지; 상태 설명 제공 |
| Focus | 저장 실패 시 첫 오류 또는 요약, 성공 시 확인 영역 |

#### Usage Example

```tsx
<RecordEditor schema={schema} initialValue={record} version={etag} onSubmit={save} onCancel={back} />
```

### 4.5 TabsAndFilters

| Field | Value |
|---|---|
| Component | `TabsAndFilters` |
| Description | Community, Insights, Career, Result의 section/selection 이동 |
| Category | navigation / input |

#### States

| State | Description | Trigger |
|---|---|---|
| idle | 선택 가능 | render |
| selected | 현재 값 표시 | route/query selection |
| applying | 결과 갱신 중 | value changed |
| no-result | 유효한 0건 | query complete |
| error | 필터 적용 실패 | request failure |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `items` | `NavItem[]` | yes | — | 레이블·href/value |
| `selected` | string | yes | — | 현재 선택 |
| `mode` | `navigation\|filter\|tabs` | yes | — | 의미와 keyboard model |
| `onChange` | function | no | — | client filter |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe에서 현재 항목과 focus 검사 |
| `768–1023` | overflow가 있으면 키보드·스크롤로 현재 항목 노출 |
| `≥1024` | side nav 또는 horizontal tabs의 현재 배치 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| Role | route 이동은 `nav`/link, 같은 문서 panel은 tabs pattern |
| Keyboard | link는 기본 조작; tabs는 arrow/Home/End |
| Current | `aria-current` 또는 `aria-selected` |
| Result | 적용 완료와 결과 수 공지 |

#### Usage Example

```tsx
<TabsAndFilters items={items} selected={selected} mode="navigation" />
```

### 4.6 DestructiveConfirmation

| Field | Value |
|---|---|
| Component | `DestructiveConfirmation` |
| Description | 삭제·면접 종료·workspace 나가기의 영향 확인 |
| Category | dialog / feedback |

#### States

| State | Description | Trigger |
|---|---|---|
| closed | 숨김 | initial |
| open | 영향과 대상 표시 | destructive action |
| executing | action 중복 방지 | confirm |
| failed | 유지된 상태와 오류 | request failure |
| completed | 확인된 결과 | request success |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `targetName` | string | yes | — | 대상 식별 |
| `consequence` | string | yes | — | 복구 가능성·영향 |
| `confirmLabel` | string | yes | — | 구체적 action |
| `onConfirm` | async function | yes | — | 실행 |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe에서 dialog action 검사 |
| `≥768` | dialog가 viewport를 벗어나지 않고 action 순서 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| ARIA | `AlertDialog` 의미, 제목·설명 연결 |
| Keyboard | 취소에 안전한 초기 포커스, Esc 정책 명시 |
| Focus | 실패 시 dialog 유지, 성공/취소 시 호출 요소 또는 다음 화면 |

#### Usage Example

```tsx
<DestructiveConfirmation targetName={name} consequence={copy} confirmLabel="삭제" onConfirm={remove} />
```

### 4.7 ConnectionStatus

| Field | Value |
|---|---|
| Component | `ConnectionStatus` |
| Description | Interview·Workspace의 연결, 마지막 확인, pending 변경을 표현 |
| Category | feedback / control |

#### States

| State | Description | Trigger |
|---|---|---|
| connecting | 최초 연결 | session start |
| connected | transport와 권한 유효 | handshake success |
| degraded | 일부 기능만 안전 | provider/transport partial failure |
| reconnecting | 자동/사용자 재연결 | disconnect |
| denied | 권한 철회·비회원 | authz failure |
| offline | 연결 종료 | cap exhausted/user choice |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `status` | `ConnectionState` | yes | — | 현재 연결 |
| `lastConfirmedAt` | timestamp | no | — | 마지막 영구 확인 |
| `pendingCount` | number | yes | `0` | 미확인 변경 |
| `retry` | function | no | — | 허용된 복구 |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe에서 상태·복구 action 검사 |
| `768–1023` | 상태 텍스트와 주요 복구 action을 축약 없이 제공 |
| `≥1024` | header/status bar 내 배치 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| Status | 색+텍스트/아이콘, 변경을 debounced live region으로 공지 |
| Keyboard | retry/leave action reachable |
| Safety | 사용할 수 없는 action은 숨기지 말고 이유를 설명 |

#### Usage Example

```tsx
<ConnectionStatus status={status} lastConfirmedAt={confirmedAt} pendingCount={pending} retry={reconnect} />
```

### 4.8 InterviewControls

| Field | Value |
|---|---|
| Component | `InterviewControls` |
| Description | 마이크·카메라·반복·제출·종료를 세션 상태에 맞게 제어 |
| Category | input / feedback |

#### States

| State | Description | Trigger |
|---|---|---|
| ready | 턴 수행 가능 | connected + question ready |
| recording | 음성 입력 중 | mic start |
| transcribing | 입력 처리 중 | mic stop |
| submitting | 답변 확인 대기 | submit |
| degraded | 허용된 text/retry만 가능 | provider failure |
| ended | 모든 turn action 비활성 | confirmed end |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `sessionState` | `InterviewSessionState` | yes | — | 제어 허용 여부 |
| `permissions` | `MediaPermissionState` | yes | — | mic/camera 상태 |
| `pendingTurn` | `TurnState` | no | — | 미확인 답변 |
| `onAction` | function | yes | — | 안정 command |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe에서 질문·제어·transcript 접근 검사 |
| `768–1023` | 주요 제어와 현재 질문이 잘리지 않고 transcript와 구별됨 |
| `≥1024` | W7 2-column room과 bottom control 배치 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| Name | icon 제어에 동작·현재 상태를 포함한 이름 |
| Keyboard | 모든 action Tab/Enter/Space, 단축키가 있으면 충돌·설명 검증 |
| State | recording/transcribing/submitting을 programmatic name/status에 반영 |
| Error | 장치 거부와 공급자 실패를 분리하고 대안 action 연결 |

#### Usage Example

```tsx
<InterviewControls sessionState={session} permissions={permissions} pendingTurn={turn} onAction={dispatch} />
```

### 4.9 ResultAnalysis

| Field | Value |
|---|---|
| Component | `ResultAnalysis` |
| Description | 면접 점수·분석·근거·부분 결과를 접근 가능한 형태로 표시 |
| Category | display / navigation |

#### States

| State | Description | Trigger |
|---|---|---|
| generating | 보고서 작업 중 | session ended |
| ready | 전체 결과 | report success |
| partial | 일부 축/근거 실패 | partial success |
| failed | 보고서 없음 | job failure |
| missing | 유효 session 없음 | invalid/missing id |

#### Props / Inputs

| Prop | Type | Required | Default | Description |
|---|---|---:|---|---|
| `report` | `InterviewReport` | no | — | 결과 |
| `status` | `ReportState` | yes | — | 생성 상태 |
| `selectedAxis` | string | no | first | 현재 분석 |
| `onRetry` | function | no | — | idempotent retry |

#### Responsive Behaviour

| Breakpoint | Behaviour |
|---|---|
| `<768` | 390 대표 캡처 제외; 639/767 경계 probe에서 결과 navigation·내용 검사 |
| `768–1023` | 분석 navigation과 내용이 순차적으로 읽히고 잘리지 않음 |
| `≥1024` | W8 navigation/content 2-column 보존 |

#### Accessibility

| Requirement | Implementation |
|---|---|
| Charts | 점수·축·추세를 같은 의미의 텍스트/표로 제공 |
| Selection | link/tabs 의미 중 실제 interaction에 맞는 패턴 사용 |
| Partial | 누락 영역과 사용 가능한 영역을 명시 |
| Retry | 중복 보고서 방지 상태를 사용자에게 설명 |

#### Usage Example

```tsx
<ResultAnalysis report={report} status={status} selectedAxis={axis} onRetry={retryReport} />
```

## 5. Feedback와 오류 표현

| 분류 | 화면 표현 | 다음 행동 | 금지 |
|---|---|---|---|
| field validation | 해당 입력 아래 + 요약 | 입력 수정 | toast만 표시 |
| authentication | 로그인 필요와 복귀 목적 | 로그인/안전한 취소 | 권한 없음과 혼용 |
| authorization | 행위 불가와 안전한 복귀 | 목록/소유 화면 | 보호 데이터 일부 노출 |
| conflict | 변경 충돌·현재 버전 | 다시 불러오기/병합 정책 | 마지막 쓰기로 조용히 덮기 |
| external/provider | 내부 성공 범위와 공급자 실패 범위 | 안전한 재시도/대안 | 정상 빈 상태 |
| realtime disconnect | 마지막 확인·pending 수·연결 상태 | 재연결/종료 | 저장됐다고 추정 |
| unexpected | 사용자 메시지 + 상관 ID | 재시도/지원 경로 | raw stack/exception |

Toast는 보조 피드백일 뿐, 중요한 오류·권한·저장 결과의 유일한 표현이 될 수 없다. page/dialog 내부의 지속 가능한 상태와 함께 사용한다.

## 6. 포커스와 키보드 계약

1. route 이동: `main`의 제목 또는 시작점으로 포커스를 이동한다.
2. dialog/drawer: trigger → dialog 첫 의미 요소 → trap → trigger 복귀.
3. validation: 오류 요약 또는 첫 invalid field로 이동하며 모든 오류는 입력과 연결한다.
4. async 완료: 사용자의 현재 작업 위치를 강제로 빼앗지 않고 상태를 공지한다.
5. tab pattern: arrow/Home/End를 지원하고, route navigation은 기본 link 동작을 사용한다.
6. 메뉴: Enter/Space 열기, Esc 닫기, 현재 항목과 확장 상태 제공.
7. realtime: 현재 질문/active tool이 첫 작업 지점이며 connection banner가 반복적으로 포커스를 탈취하지 않는다.
8. destructive action: 안전한 취소에 초기 포커스를 두고 영향·대상을 제목/설명으로 연결한다.

## 7. 다크 테마 제거 상호작용

`next-themes`의 OS 추종, theme context, dark 전용 toast·component 분기, `.dark` 토큰과 `dark:*` utility는 `REMOVE-APPROVED`다. 제거 시 다음을 확인한다.

1. theme 공급자 제거 후 hydration warning과 초기 flash가 없다.
2. OS가 dark여도 DOM·색·toast·editor·chart가 라이트 기준선과 동일하다.
3. theme toggle이나 저장된 theme 값이 있다면 소비자를 먼저 추적하고 안전하게 무시/제거한다.
4. dark class 제거가 비색상 interaction 상태·focus·disabled 표현을 없애지 않는다.
5. light token 변경은 자동 허용되지 않으며 눈에 보이면 별도 승인 대상이다.

## 8. 검증 증거

각 Interaction 계약은 다음 식별자를 남긴다.

| Evidence | 최소 내용 |
|---|---|
| route manifest | R001~R062, archetype, 상태, fixture, viewport, disposition |
| screenshot | commit, Chromium version, viewport, fixture version, route/state ID |
| E2E | story/requirement ID, 시작 상태, action, 기대·실제 결과 |
| accessibility | axe version/rules, critical·serious 수, keyboard 결과, 예외 |
| error contract | transport code, stable app code, message, correlation ID, mutation count |
| realtime recovery | disconnect point, last confirmed hash, pending count, recovered hash |

필수 판정은 route ID 집합 차이 0, 보호 여정 100% 통과, 승인되지 않은 시각 차이 0, 적용 가능한 `axe-core` critical·serious 0, 키보드 함정 0이다.
