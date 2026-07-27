# Team Formation Questions

## Context

이 질문은 다음 승인 산출물을 팀 실행 모델로 변환한다.

- `ideation/scope-definition/scope-document.md`
- `ideation/scope-definition/intent-backlog.md`
- `ideation/feasibility/feasibility-assessment.md`

이미 확정된 조건은 4인 팀과 AI의 협업, 4–8주 목표의 Critical 일정 위험, UI/UX·기능 보존, 기준선·공통 기반과 고위험 POC의 병렬 실행, 사용자 여정별 수직 슬라이스, EKS 제외, 4인 팀 누구나 운영 가능한 인수 증거다.

질문은 한 번에 하나씩 대화형으로 진행하며, 실제 인력·가용성·역량·의사결정권을 먼저 확인한 뒤 팀 topology와 mob 구성을 결정한다.

## Q1. 이번 프로젝트에서 “4인 팀”은 실제로 어떤 참여 형태입니까?

A. 사용자 본인과 3명의 실제 팀원이 4–8주 동안 지속적으로 함께 개발·운영 작업에 참여  
B. 사용자 본인이 주도하고 3명의 실제 팀원은 특정 분야나 제한된 시간에만 참여  
C. 실제 구현은 사용자 본인이 주도하고, 4인 팀은 운영·인수 가능한 목표 모델로만 설계  
D. 4명의 명단은 있으나 실제 가용성과 참여 범위는 아직 미정  
E. AI-DLC 실행은 사용자 본인과 Codex가 주도하고, 실제 팀원은 승인·리뷰·학습 세션 중심으로 참여  
X. Other (please specify)

[Answer]: X — 현재 사용자 본인과 팀원 1명이 착수하고, 추후 팀원 2명이 합류하여 최종 4인 팀이 됨

## Q2. 후발 팀원 2명은 언제부터 실제 개발에 참여할 수 있습니까?

A. Team Formation·Ideation 중 합류 — 범위와 팀 규칙부터 4명이 함께 결정  
B. Reverse Engineering 시작 전 합류 — 현재 시스템 조사와 회귀 기준선부터 4명이 함께 수행  
C. Reverse Engineering 완료 후, 설계 단계부터 합류 — 초기 2명이 현황을 정리해 인계  
D. Construction 시작부터 합류 — 초기 2명이 분석·설계를 완료하고 구현을 분담  
E. 합류 시점이 아직 정해지지 않음 — 초기 2인만을 확정 capacity로 계획  
X. Other (please specify)

[Answer]: E — 합류 시점이 아직 정해지지 않음. 초기 2인만 확정 capacity로 계획

## Q3. 현재 착수 가능한 2명의 주당 프로젝트 가용 시간은 어느 정도입니까?

A. 두 사람 모두 주 30시간 이상  
B. 사용자 본인은 주 30시간 이상, 현재 팀원은 주 15–30시간  
C. 두 사람 모두 주 15–30시간  
D. 한 명 이상이 주 15시간 미만  
E. 아직 고정할 수 없음 — 최소 보장 시간과 최대 가능 시간을 범위로 관리  
X. Other (각자 주당 시간을 직접 기재)

[Answer]: X — 시간대 제약 없이 하루 전체 투입 가능. 지속 가능한 확정 capacity는 후속 질문에서 별도 산정

## F1. 일정 산정에 사용할 현재 2인의 지속 가능한 확정 capacity는 어떻게 둘까요?

“24시간 가능”은 연락·작업 시간대의 제약이 없다는 뜻으로 기록한다. 실제 계획에는 수면·학습·리뷰·예상치 못한 문제를 제외한 지속 가능한 시간을 사용해야 한다.

A. **권장** — 1인당 주 40시간 nominal, 그중 주 28시간(70%)만 계획 작업으로 확정하고 나머지는 리뷰·학습·버퍼로 유지  
B. 공격적 — 1인당 주 50시간 nominal, 주 35시간(70%)을 계획 작업으로 확정  
C. 단기 집중 — 1인당 주 60시간 nominal, 주 42시간(70%)을 계획 작업으로 확정하되 2주마다 지속 가능성 재승인  
D. 두 사람의 capacity를 다르게 지정  
X. Other (각자의 주당 nominal 또는 계획 가능 시간을 직접 기재)

[Answer]: C — 1인당 주 60시간 nominal, 주 42시간 계획 작업. 2주마다 지속 가능성 재승인

## Q4. 현재 2명의 가장 가까운 기술 역할은 무엇입니까?

각자 가장 가까운 항목을 최대 2개까지 선택한다. “하고 싶은 역할”이 아니라 현재 독립적으로 작업·검토할 수 있는 역량을 기준으로 한다.

A. Frontend/Product — Next.js, React, UI 동작 이해, 시각 회귀·E2E  
B. Backend/Data — API, Prisma/PostgreSQL, 인증·권한, 데이터 마이그레이션  
C. AI/Realtime — FastAPI, LLM, STT/TTS, Yjs·Socket.IO·WebSocket  
D. Cloud/DevOps/Security — AWS, IaC, CI/CD, 컨테이너, 관측성·보안  
E. Generalist/Learning — 여러 영역을 다룰 수 있지만 아직 독립 리뷰 가능한 전문 영역은 제한적  
X. Other (please specify)

응답 예시: `본인 B+D / 현재 팀원 A+C`

[Answer]: 사용자 본인 B+D+E / 현재 팀원 A+C+E

## F2. 두 사람에게 공통으로 선택한 `E (Generalist/Learning)`의 의미는 무엇입니까?

A. 주 역할은 독립 구현·리뷰가 가능하고, 나머지 영역도 학습하며 지원할 수 있음  
B. 주 역할은 AI·공식 문서와 함께 구현할 수 있지만, 중요한 설계·보안·운영 결정에는 시니어 검토가 필요  
C. 주 역할도 아직 입문 단계여서 모든 주요 작업에 pair/mob과 상세 검증이 필요  
D. 사람마다 수준이 다름 — 사용자와 현재 팀원을 별도로 설명  
X. Other (please specify)

[Answer]: A — 각자의 주 역할은 독립 구현·리뷰가 가능하고, 나머지 영역도 학습하며 지원할 수 있음

## Q5. 주요 기술 게이트에 참여할 실제 독립 리뷰어가 있습니까?

대상 게이트는 AWS 목표 아키텍처, 인증·데이터 마이그레이션, 보안 위협 모델, prod-like 배포·복구 검증이다.

A. 지정된 기술 멘토·시니어가 주요 게이트마다 리뷰 가능  
B. 특정 인물은 있으나 일부 게이트에만 비정기적으로 리뷰 가능  
C. 아직 없으며, Ideation 종료 전 또는 설계 단계까지 리뷰어를 확보할 계획  
D. 외부 리뷰어 없이 두 사람의 교차 리뷰, 공식 문서, 자동 검증과 사용자 승인으로 진행  
E. AWS Support·Professional Services·유료 전문가 검토를 고려  
X. Other (please specify)

[Answer]: B — 특정 실제 인물이 일부 주요 기술 게이트에 비정기적으로 리뷰 가능

## Q6. 현재 2명은 어떤 시간대·근무 방식으로 협업합니까?

A. 같은 시간대·같은 장소에서 주로 대면 협업  
B. 같은 시간대에서 주로 원격 협업  
C. 같은 시간대의 대면·원격 혼합  
D. 서로 다른 시간대에서 비동기 중심 협업  
E. 정해진 방식 없이 필요에 따라 유동적으로 협업  
X. Other (please specify)

[Answer]: A — 같은 시간대·같은 장소에서 주로 대면 협업

## Q7. 현재 2명의 capacity와 경쟁하는 고정 일정·이니셔티브가 있습니까?

A. 없음 — 이 프로젝트가 4–8주 동안 최우선  
B. 수업·업무·취업 준비 등 고정 일정이 있으나 주간 planned capacity의 20% 미만  
C. 다른 일정이 주간 planned capacity의 20–40%를 사용  
D. 특정 주에 시험·마감·면접 등으로 capacity가 크게 감소  
E. 아직 예측할 수 없음 — 매주 capacity를 다시 확정해야 함  
X. Other (please specify)

[Answer]: A — 경쟁 일정 없음. 이 프로젝트가 4–8주 동안 최우선

## Q8. 2인에서 4인으로 확장되는 팀의 기본 운영 topology는 무엇으로 할까요?

A. **권장** — 하나의 stream-aligned team으로 운영하고 역할 track만 분리. 고위험 설계·POC·복구·onboarding은 pair/mob, 독립 검증 가능한 작업은 solo + 교차 리뷰  
B. 애플리케이션 팀과 Cloud/Platform 팀으로 즉시 분리하고 통합 gate에서 합류  
C. 네 사용자 여정에 개인 owner를 두고 각자 비동기 개발, 통합 시점에만 협업  
D. 모든 주요 작업을 항상 전체 mob으로 수행  
E. 초기 2인은 pair 중심, 4인 합류 후 두 개의 pair로 고정 분할  
X. Other (please specify)

[Answer]: A — 하나의 stream-aligned team, 역할 track 분리, 고위험 작업 pair/mob, 나머지는 solo + 교차 리뷰

## Remaining Decision Pack

남은 팀 구조 결정을 한 번에 확정한다. 모든 권장안이 적절하면 `전부 권장`으로 답하고, 다른 항목만 `Q9 B`처럼 지정한다.

### Q9. 후발 2명의 역할 배정

A. **권장** — 합류 시 skill check 후 당시 가장 큰 gap에 배치하고, 처음 1개 Bolt는 기존 팀원과 pair로 수행  
B. 미리 `QA/Reliability` 1명과 `Platform/Security` 1명으로 지정  
C. 사용자 여정 2개를 각각 독립 소유하도록 즉시 배정  
X. Other

[Answer]: A — 합류 시 skill check 후 가장 큰 gap에 배치하고 첫 Bolt는 기존 팀원과 pair

### Q10. 최종 의사결정·책임 구조

A. **권장** — 사용자가 Product Owner·최종 Accountable, 현재 팀원은 Frontend/AI-Realtime 공동 책임, 각 영역 상대방이 교차 리뷰, 비정기 멘토는 Advisory, Codex는 실행·기술 검토하되 인간 최종 승인을 대체하지 않음  
B. 두 현재 팀원이 모든 결정을 공동 승인  
C. 영역별 책임자가 자기 영역 최종 승인  
X. Other

[Answer]: A — 사용자 최종 Accountable, 영역 공동 책임·교차 리뷰, 멘토 Advisory, Codex 실행·기술 검토

### Q11. Codex 멀티 에이전트 운영

A. **권장** — root Codex가 AI-DLC를 조정하고, 필요할 때 실행자·리뷰어를 별도 컨텍스트로 분리. 모든 하위 에이전트는 `gpt-5.6-sol`, reasoning `high`, 동일 AI-DLC 단계·규칙·산출물 계약을 준수하며 자기 작업을 스스로 최종 승인하지 않음  
B. 하위 에이전트 없이 root Codex만 사용  
C. 실행자만 하위 에이전트로 사용하고 리뷰는 root가 수행  
X. Other

[Answer]: A — root 조정, 필요 시 `gpt-5.6-sol` reasoning `high` 실행자·리뷰어 분리, 전원 AI-DLC 준수

### Q12. 협업 cadence

A. **권장** — 매일 15분 동기화, 고위험 gate마다 pair/mob, 주 1회 RAID·backlog 검토, 2주마다 60시간 집중 모델 재승인  
B. 주 2회만 동기화하고 나머지는 비동기  
C. 모든 작업을 상시 pair/mob으로 진행  
X. Other

[Answer]: A — 일일 15분, 고위험 gate pair/mob, 주간 RAID·backlog, 격주 집중 모델 재승인

### Q13. 공식 작업·증거 채널

A. **권장** — AI-DLC record와 GitHub issue/PR을 공식 기록으로 사용하고, 구두 결정은 같은 날 ADR·질문·감사 로그에 반영  
B. AI-DLC record만 사용  
C. 별도 Notion/문서 도구를 추가해 팀 운영 기록을 분리  
X. Other

[Answer]: A — AI-DLC record와 GitHub issue/PR을 공식 기록으로 사용하고 구두 결정은 당일 반영

## Consolidated Decision Summary

1. 현재는 사용자와 팀원 1명의 2인 core team이며, 합류 시점이 정해지지 않은 후발 2명은 확정 capacity에 포함하지 않는다.
2. 현재 2인은 같은 시간대·장소에서 이 프로젝트를 최우선으로 수행한다.
3. 1인당 주 60시간 nominal, 주 42시간 planned capacity를 2주 단위로 사용하여 초기 팀 capacity는 주 84시간이다.
4. 사용자는 Backend/Data 및 Cloud/DevOps/Security, 현재 팀원은 Frontend/Product 및 AI/Realtime의 1차 책임을 맡으며 서로를 교차 리뷰한다.
5. 두 사람 모두 주 역할을 독립 구현·리뷰할 수 있는 T-shaped Generalist다.
6. 한 명의 실제 멘토·시니어가 일부 주요 게이트에 비정기적으로 독립 리뷰한다.
7. 팀은 하나의 stream-aligned team이며 고위험 설계·POC·복구·onboarding만 pair/mob, 나머지는 solo + 교차 리뷰로 수행한다.
8. 후발 2명은 합류 시 skill check 후 가장 큰 gap에 배치하고 첫 Bolt를 기존 팀원과 pair로 수행한다.
9. 사용자가 최종 Accountable이며 Codex와 팀원은 실행·기술 검토, 멘토는 Advisory다.
10. 필요 시 Codex root가 `gpt-5.6-sol`, reasoning `high`의 실행자·리뷰어 하위 에이전트를 분리하고 모든 에이전트가 동일 AI-DLC 규칙을 따른다.
11. 일일 동기화, 주간 RAID·backlog 검토, 격주 capacity 재승인을 수행한다.
12. AI-DLC record와 GitHub issue/PR을 공식 증거 채널로 사용한다.

[Answer]: 전부 권장 — 위 결정을 Team Formation 산출물 생성 기준으로 확정

## Learnings Confirmation

AI-DLC가 21개 후보를 추출했다. 중복·일회성 사실을 합쳐 다음 6개 프로젝트 규칙만 유지하는 것을 권장한다.

1. 확정된 현재 인력만 capacity에 반영하고 후발 인력은 합류·skill check·onboarding 후 재계획한다. (`c3`, `c4`, `c16`)
2. capacity는 nominal의 70%만 계획하며 현재 60h/42h 집중 모델은 격주 재승인하고 품질·피로 신호 시 40h/28h로 낮춘다. (`c6`, `c17`, `c18`)
3. 하나의 stream-aligned team에서 고위험 작업만 pair/mob, 나머지는 solo + 교차 리뷰로 수행한다. (`c15`, `c20`)
4. Codex 하위 에이전트는 `gpt-5.6-sol`, reasoning `high`, AI-DLC 준수를 고정하고 인간 책임·승인을 대체하지 않는다. (`c2`)
5. 동일 팀·동일 AI의 self-review를 독립 리뷰로 과장하지 않고 별도 reviewer 컨텍스트와 자동 증거를 정확히 표기한다. (`c19`)
6. 관련 결정은 권장안 묶음으로 한 번에 질문하고, 이미 확인된 사실은 다시 묻지 않는다. (`c14`, `c21`)

다음 실행을 위해 어떻게 저장할까요? 추가 규칙이 있으면 Other에 함께 적어주세요.

A. 추천 6개 규칙 저장 + 추가 없음  
B. 추출된 21개 후보 전부 저장 + 추가 없음  
C. 저장하지 않음 + 추가 없음  
X. Other

[Answer]: A — 추천 6개 규칙 저장 + 추가 없음
