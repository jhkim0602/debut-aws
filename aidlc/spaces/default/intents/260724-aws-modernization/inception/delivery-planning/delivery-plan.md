# AWS Debut Delivery Plan

## 1. 목적과 입력

이 문서는 15개 Unit of Work(UoW-01~15)의 DAG, 팀 capacity(2인×42h/주),
walking skeleton 계약, 위험 우선순위를 종합하여 Bolt 실행 순서를 확정한다.

입력: `unit-of-work.md`, `unit-of-work-dependency.md`,
`unit-of-work-story-map.md`, `team-assessment.md`, `team-practices.md`,
`application-design/decisions.md`, `scope-document.md`.

## 2. Git Workflow

### 선택: GitHub Flow + Protected Main

| 항목 | 결정 |
|---|---|
| 기본 전략 | GitHub Flow — `main` 보호, short-lived feature branch |
| 브랜치 명명 | `bolt/{bolt-number}/{uow-name}` (예: `bolt/01/data-contracts`) |
| 통합 방식 | Squash merge to main (linear history) |
| 보호 규칙 | `main`: require PR, 1 review (human 또는 independent Codex context), all CI green |
| 긴급 배포 | hotfix branch → 동일 gate (단, 사유·복구·후속 리뷰 기록) |

### 근거

- trunk-based에 가까운 short-lived branch가 2인 팀에 최적
- PR 단위 = Bolt 단위 (1~5일), 장기 branch 발생 방지
- squash merge로 main history를 Bolt 단위로 clean하게 유지

## 3. Integration Sprint

| 항목 | 결정 |
|---|---|
| 주기 | 1주 (매주 금요일) |
| 내용 | data-contracts canonical로 local type drift 수렴 |
| 책임 | data-contracts UoW 소유자가 drift check CLI 실행 |
| 실패 시 | 충돌하는 PR은 다음 integration까지 merge 차단 |

## 4. Walking Skeleton (Bolt 01)

team-practices.md 확정: 인증+프로필 수직 슬라이스.

| 항목 | 상세 |
|---|---|
| 목표 | UI → API → DB → 공유 AWS 환경 → telemetry → rollback 경로 증명 |
| 포함 UoW | data-contracts (minimal schema), platform-core (auth + profile), web-shell-core (login + profile page), delivery-platform (IaC + CI skeleton) |
| 완료 조건 | 합성 계정 로그인, 프로필 조회, Cognito JWT 검증, ECS 배포, CloudWatch trace, rollback 실행·확인, 결과 보고서 + 인간 승인 |
| 기간 | 5일 (1주) |
| 모드 | Solo, gated (보고서 승인 후 다음 Bolt) |

## 5. Bolt Sequence

DAG 의존성, 위험 우선순위(POC gate), value delivery를 종합한 실행 순서:

### Phase A: Foundation (Week 1-2)

| Bolt | UoW | 기간 | 병렬 | 목표 |
|---|---|---|---|---|
| 01 | data-contracts (minimal) + platform-core (auth) + web-shell-core (login/profile) + delivery-platform (IaC skeleton) | 5d | - | Walking Skeleton |
| 02 | delivery-platform (CI pipeline, Docker Compose, testcontainers) | 3d | Bolt 03과 병렬 | 개발 인프라 완성 |
| 03 | data-contracts (full schema, migration, codegen) | 3d | Bolt 02와 병렬 | 전체 DDL + generated types |

### Phase B: High-Risk POC (Week 2-3)

| Bolt | UoW | 기간 | 병렬 | 목표 |
|---|---|---|---|---|
| 04 | workspace-collaboration (POC: Hocuspocus/Yjs save/reconnect/restart/concurrent) | 4d | Bolt 05와 병렬 | EN-02 POC gate 통과 |
| 05 | interview-runtime (POC: Bedrock/Transcribe/Polly Korean, latency, backpressure) | 4d | Bolt 04와 병렬 | EN-02 POC gate 통과 |

### Phase C: Core Platform (Week 3-4)

| Bolt | UoW | 기간 | 병렬 | 목표 |
|---|---|---|---|---|
| 06 | platform-core (full: identity, profile, community, squad, notification, content-catalog) | 5d | - | U2 기반 모듈 완성 |
| 07 | job-control (state machine, outbox, SQS relay) | 3d | Bolt 08과 병렬 | 비동기 job 인프라 |
| 08 | content-ingestion (library: safe fetch, parser, dedup) | 3d | Bolt 07과 병렬 | ingestion 코어 |

### Phase D: Domain Modules (Week 4-5)

| Bolt | UoW | 기간 | 병렬 | 목표 |
|---|---|---|---|---|
| 09 | resume-document | 3d | Bolt 10, 11과 병렬 | 이력서 도메인 |
| 10 | cover-letter-authoring | 3d | Bolt 09, 11과 병렬 | 자소서 도메인 |
| 11 | portfolio-publishing (showcase only) | 4d | Bolt 09, 10과 병렬 | 포트폴리오 도메인 |
| 12 | job-application-tracking | 3d | Bolt 13과 병렬 | 채용공고 도메인 |
| 13 | ai-jobs (SQS worker, handlers) | 4d | Bolt 12와 병렬 | AI worker 완성 |

### Phase E: Realtime & UI (Week 5-6)

| Bolt | UoW | 기간 | 병렬 | 목표 |
|---|---|---|---|---|
| 14 | workspace-collaboration (full: membership, presence, durable) | 4d | Bolt 15와 병렬 | 협업 완성 |
| 15 | interview-runtime (full: WS, state machine, checkpoint, resume) | 5d | Bolt 14와 병렬 | 면접 완성 |
| 16 | crawler-task (EventBridge, per-source, dedup) | 2d | Bolt 14, 15와 병렬 | 크롤러 완성 |

### Phase F: Frontend & Integration (Week 6-7)

| Bolt | UoW | 기간 | 병렬 | 목표 |
|---|---|---|---|---|
| 17 | web-shell-core (full: 62 routes, layouts, adapters, error boundary) | 4d | - | 프론트 셸 완성 |
| 18 | web-features (all feature packages) | 5d | - | 모든 UI 기능 |

### Phase G: Validation & Hardening (Week 7-8)

| Bolt | UoW | 기간 | 병렬 | 목표 |
|---|---|---|---|---|
| 19 | delivery-platform (full: IaC, deployment pipeline, smoke/rollback) | 4d | - | 배포 자동화 완성 |
| 20 | Integration testing + visual regression + accessibility | 3d | - | 품질 게이트 |
| 21 | Performance validation + security scan + migration rehearsal | 3d | - | NFR 검증 |

## 6. Critical Path

```
Bolt 01 → Bolt 03 → Bolt 06 → Bolt 07 → Bolt 09~13 → Bolt 17 → Bolt 18 → Bolt 19~21
                ↘ Bolt 04/05 (POC, can fail-fast) ↗
```

전체 기간: **~8주** (buffer 포함). POC 실패 시 대안 결정으로 1-2주 추가 가능.

## 7. Bolt Autonomy Mode

Walking Skeleton (Bolt 01) 완료 후: **Gated per Phase**
- Phase 내 Bolt는 자율 진행
- Phase 전환 시(A→B, B→C, ...) 결과 보고 + 승인

## 8. Capacity Allocation per Phase

| Phase | 기간 | 인원·역할 |
|---|---|---|
| A Foundation | 2주 | 사용자: Backend/IaC, 팀원: Frontend/Shell |
| B POC | 1주 | 사용자: Workspace POC, 팀원: Interview POC |
| C Core | 1주 | 사용자: job-control/ingestion, 팀원: platform-core |
| D Domain | 1.5주 | 병렬 (각 도메인 solo, cross-review) |
| E Realtime | 1.5주 | 사용자: Workspace full, 팀원: Interview full |
| F Frontend | 1.5주 | 팀원: UI lead, 사용자: API integration support |
| G Validation | 1주 | 공동 (pair/mob) |

## 9. Risk Mitigation

| 위험 | 완화 | Trigger |
|---|---|---|
| POC 실패 (Bolt 04/05) | 대안 공급자 또는 기능 축소 결정 | POC scorecard 미달 |
| Schema drift 충돌 | 주간 integration sprint | drift CLI 경고 |
| 일정 초과 | Phase 단위 재계획, 품질 미축소 | Phase 완료 시 재추정 |
| Bus factor | 교차 리뷰 + 문서화 + pair on critical | 한 명 부재 시 |
