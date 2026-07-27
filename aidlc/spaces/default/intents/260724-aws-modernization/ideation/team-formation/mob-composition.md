# AWS Debut Modernization Mob Composition Plan

## Upstream Basis

이 계획은 `scope-document.md`의 기준선·고위험 POC·수직 슬라이스 가치 흐름, `intent-backlog.md`의 Wave 0–4와 의존성, `feasibility-assessment.md`의 4인 팀 운영·실시간·음성·인증·데이터 위험을 팀 상호작용 방식으로 변환한다.

현재는 2인 core team이며 후발 2명은 합류 시점이 미정이다. 따라서 “4인 상시 mob”을 전제로 하지 않고 2인 실행 모델과 4인 확장 규칙을 분리한다.

## Operating Model

하나의 stream-aligned team 안에서 다음 세 모드를 작업 위험에 따라 전환한다.

| 모드 | 적용 대상 | 구성 | 종료 조건 |
|---|---|---|---|
| Solo + cross-review | 잘 이해된 독립 작업, 문서 정리, 기계적 리팩터링 | 영역 Primary 1명 + 다른 팀원 review | acceptance evidence와 merge gate 통과 |
| Pair | 두 책임 track이 맞닿는 구현·POC | Driver 1명, Navigator 1명, Codex researcher/reviewer | 계약·기능·운영 판단이 합의됨 |
| Focused mob | 아키텍처 gate, 중대한 POC 결정, 복구 훈련, onboarding | 가용 인간 전체 + Codex, 멘토는 가능할 때 Advisory | decision/ADR, test, rollback·dissent 기록 |

상시 mob은 사용하지 않는다. 불확실성과 지식 전파 가치가 높은 작업에만 집중하고, 반복 작업은 독립 실행해 주 84시간의 병렬성을 확보한다.

## Current Two-Person Composition

### Standard pair

- **사용자**: Backend/Data 및 Cloud/DevOps/Security navigator 또는 driver
- **현재 팀원**: Frontend/Product 및 AI/Realtime navigator 또는 driver
- **Codex**: 공식 근거·저장소 분석·테스트 아이디어를 제공하는 researcher, 세션 후 분리 reviewer

15분마다 인간 Driver를 교대한다. Driver는 입력을 수행하고 Navigator가 다음 의도·edge case·검증을 말한다. Codex가 생성한 변경은 인간 중 한 명이 Driver로 적용·검증하며, Codex가 인간 승인자처럼 동작하지 않는다.

### Primary pairing seams

| Seam | Primary Navigator | Secondary Navigator | 필수 공동 증거 |
|---|---|---|---|
| UI/BFF ↔ Backend contract | 현재 팀원 | 사용자 | 시각/E2E + API contract |
| Auth/session ↔ UI flow | 사용자 | 현재 팀원 | 권한·세션 + 사용자 흐름 |
| AI/voice ↔ AWS runtime | 현재 팀원 | 사용자 | 품질·지연 + 배포·비용 |
| Yjs/Socket.IO ↔ observability | 현재 팀원 | 사용자 | 재연결·일관성 + 로그·경보 |
| Data migration ↔ rollback | 사용자 | 현재 팀원 | 데이터 정합성 + 사용자 회귀 |
| CI/CD ↔ release validation | 사용자 | 현재 팀원 | pipeline + 전체 route/E2E |

## Wave-Aligned Mob Plan

| Scope Wave | Solo 가능한 작업 | Pair/Mob 필수 작업 | 무엇을 증명하는가 |
|---|---|---|---|
| Wave 0 기준선 | 파일·라우트 인벤토리 분담 | 현재 동작의 의도 판정, 회귀 기준선 승인 | 안전한 변경 판정 가능 |
| Wave 1A 공통 기반 | lint·format·문서·반복 IaC | 모듈 경계, CI gate, 환경·권한·rollback | 반복 전달 기반 |
| Wave 1B 고위험 POC | 샘플·측정 harness 준비 | AI/음성, 실시간, 인증, 데이터 최종 비교 | 공급자 결정의 기능·운영 근거 |
| Wave 2 수직 슬라이스 | track 내부 구현 | 계약 seam, 통합·release·rollback | 사용자 가치의 end-to-end 동등성 |
| Wave 3 운영 완성 | dashboard·runbook 초안 | SLO, 장애·복구·보안·인수 훈련 | 4인 팀 운영 가능성 |
| Wave 4 종료 | 레거시 참조·문서 정리 | 제거 승인, 기준 tag/branch, 최종 증거 검토 | 활성 레거시 0과 포트폴리오 |

## Codex Multi-Agent Policy

필요할 때만 하위 에이전트를 사용한다. Team Formation 자체와 단순 문서 편집에는 사용하지 않는다.

모든 하위 에이전트는 다음 고정 계약을 받는다.

- 모델: `gpt-5.6-sol`
- reasoning effort: `high`
- AI-DLC current stage, scope, consumes, produces, sensor와 approval gate를 정밀하게 준수
- UI/UX·기능 불변, EKS 제외, 합성 데이터, 활성 레거시 제거 등 project memory를 준수
- 지정된 bounded subtask만 수행하고 lifecycle transition이나 인간 승인을 대신하지 않음
- 자신의 구현을 자기 컨텍스트에서 최종 승인하지 않음

### Agent roles

| AI 역할 | 책임 | 금지 |
|---|---|---|
| Root Codex orchestrator | 현재 AI-DLC 단계 조정, 컨텍스트·의존성·gate 관리, 사용자와 대화 | 하위 agent 결과를 무검증 승인 |
| Executor agent | 특정 워크로드/POC/검증의 bounded 실행 | 범위 확대, stage 전환, 자기 승인 |
| Reviewer agent | fresh context에서 diff·artifact·test·official evidence 검토 | 구현 결과 수정 후 스스로 승인 |
| Researcher agent | 공식 AWS·기술 근거와 후보 비교 | 근거 없는 서비스 채택 |

Executor와 Reviewer를 분리할 때 둘 다 같은 산출물 계약을 받되 reviewer는 구현자의 판단 요약이 아니라 원본 artifact·코드·테스트 증거를 확인한다.

## Review and Approval Flow

1. Primary가 작업 목표·acceptance evidence·rollback을 정의한다.
2. Solo 또는 pair로 구현하고 자동 gate를 실행한다.
3. 인간 Secondary가 변경과 사용자·운영 영향을 검토한다.
4. 고위험 항목은 별도 Codex reviewer가 독립 컨텍스트에서 검토한다.
5. 예약 가능한 경우 비정기 멘토가 주요 gate를 Advisory 검토한다.
6. 사용자가 최종 승인한다.

Reviewer 의견이 충돌하면 숨기지 않고 dissent를 ADR 또는 AI-DLC 질문 파일에 남긴다. 기능·보안·데이터 hard gate 충돌은 사용자 재승인 없이는 강행하지 않는다.

## Focused Mob Session Protocol

### 시작

- 목표를 한 문장으로 정의한다.
- 입력 artifact, acceptance criteria, rollback과 종료 시간을 연다.
- Driver/Navigator/Facilitator를 지정한다. 2인일 때 Codex가 timer·parking-lot 보조를 할 수 있지만 인간 중 한 명이 decision owner다.

### 진행

- 15분마다 Driver 교대
- 한 번에 Navigator 한 명만 지시
- 막히면 10분 독립 조사 후 결과 비교
- 논외 항목은 parking lot에 기록
- 60–90분마다 휴식

### 종료

- code/test/artifact를 저장하고 자동 gate를 실행
- 결정·가정·dissent·남은 위험을 기록
- 다음 owner와 rollback 상태를 확인
- 같은 날 AI-DLC record와 GitHub issue/PR을 연결

## Collaboration Cadence

| 주기 | 의식 | 시간 | 결과 |
|---|---|---:|---|
| 매일 | 대면 sync | 15분 | 어제/오늘/blocker, pair 필요 여부 |
| 고위험 gate | focused pair/mob | 60–120분 | ADR·POC·복구 결정과 증거 |
| 매주 | RAID·backlog·dependency review | 45분 | Critical/High, 다음 Wave/Unit, 멘토 예약 |
| 매주 | 지식 transfer·runbook review | 30분 | Primary/Secondary gap 감소 |
| 격주 | capacity sustainability gate | 45분 | 60h 유지 또는 40h fallback |
| 단계 gate | AI-DLC approval | 필요 시간 | 사용자 승인·변경 요청 |
| 후발 합류 | onboarding mob | 첫 1–2일 | skill matrix, role, 첫 pair Bolt |

## Team API

### Owns

- 네 워크로드와 현대화된 사용자 여정의 전체 lifecycle
- UI/UX·기능 기준선, 코드, 데이터 계약, AWS 기반, CI/CD, 운영 증거

### Provides

- 재현 가능한 build/test/deploy/rollback 경로
- route·E2E·contract·POC acceptance evidence
- ADR, RAID, runbook과 portfolio traceability

### Needs

- 사용자 최종 승인
- AWS/GitHub/외부 공급자 권한
- 비정기 멘토 review window
- 합류 시 후발 인력의 실제 capacity·skill 정보

### Interaction Channel

- AI-DLC record: 공식 lifecycle·질문·결정·산출물·감사 기록
- GitHub issue/PR: 실행 단위·diff·자동 gate·review 기록
- 대면 논의: 즉시 협업용이며 공식 결정은 당일 위 두 채널에 반영

## New Joiner Integration

후발 팀원이 합류하면 다음 순서로 진행한다.

1. capacity·time zone·경쟁 일정 확인
2. 90분 skill check와 matrix 갱신
3. 가장 큰 gap과 개인 강점이 겹치는 track에 provisional 배치
4. UI 불변·EKS 제외·합성 데이터·AI-DLC·GitHub 규칙 onboarding
5. 기존 Primary와 첫 Bolt pair
6. test·deploy·rollback·observe teach-back
7. 교차 리뷰 통과 후 독립 작업 허용
8. RACI와 capacity를 재승인

후발 인력을 단순히 신규 여정 owner로 즉시 분리하거나 속도 증가로 선반영하지 않는다. 첫 사용처는 bus factor 감소와 검증 독립성 강화다.

## Escalation Rules

- UI/UX·기능 차이: 작업 중단 후 사용자 gate
- 실제 개인정보 발견: 데이터 작업 중단 후 privacy gate
- EKS 제안: 현재 intent 규칙 위반으로 차단
- POC hard gate 실패: 공급자 결정을 Application Design과 사용자에게 회부
- Critical/High 보안 문제: merge·deploy 차단
- 2주 capacity 조정 신호: 다음 기간 40h/28h 모델로 전환
- 멘토 일정 미확보: 팀+분리 Codex review로 진행하되 인간 독립 리뷰로 표기하지 않음
- 후발 인력 정보 부족: 0 capacity 유지

## Mob Plan Exit Criteria

- 모든 고위험 seam에 pair/mob 구성이 있다.
- solo 작업에도 인간 cross-review가 있다.
- Codex executor와 reviewer의 분리·모델·reasoning·AI-DLC 계약이 명시된다.
- 후발 2인의 onboarding과 독립 owner 허용 조건이 있다.
- cadence, 기록 채널, escalation과 인간 최종 승인이 명확하다.
