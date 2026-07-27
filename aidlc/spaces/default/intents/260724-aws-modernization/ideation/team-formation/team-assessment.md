# AWS Debut Modernization Team Assessment

## Upstream Basis

이 평가는 다음 승인 산출물을 팀 실행 계약으로 변환한다.

- `scope-document.md`: 전체 현대화 영역, 불변 UI/UX·기능 계약, 병렬 기반/POC 트랙, 사용자 여정 수직 슬라이스와 4–8주 일정 재승인 규칙
- `intent-backlog.md`: 31개 proto-unit, 6개 Wave, 하드 의존성·위험 우선순위와 포트폴리오 증거
- `feasibility-assessment.md`: 4개 워크로드·약 16만 줄 규모, 2인/4인 capacity 불확실성, 고위험 실시간·음성·인증·데이터 POC와 `CONDITIONAL GO`

팀 구성은 구현 상세를 선결정하지 않고, 위 범위를 안전하게 조사·설계·구현·운영할 수 있는 책임과 검증 경계를 정의한다.

## Executive Assessment

**판정: READY WITH CAPACITY AND BUS-FACTOR GATES**

현재 확정 인력은 같은 장소·시간대에서 이 프로젝트를 최우선으로 수행하는 2명이다. 합류 시점이 정해지지 않은 후발 2명은 명단에는 포함되지만 capacity에는 포함하지 않는다. 현재 2명은 상호 보완적인 주 역할을 독립 수행·리뷰할 수 있으므로 AI-DLC를 시작할 수 있다.

다만 다음 위험 때문에 “4인 팀이 4–8주 동안 수행한다”는 가정은 아직 유효하지 않다.

- 후발 2명의 합류일·역량·가용 시간이 미정이다.
- 각 주요 기술 축의 깊은 인간 전문성이 1명에게 집중되어 bus factor가 1이다.
- 1인 주 60시간 nominal은 지속 가능한 기본 근무가 아니라 2주 단위 집중 실험이다.
- 실제 독립 멘토 리뷰는 일부 게이트에만 비정기적으로 가능하다.
- 31개 proto-unit의 실제 작업량은 Reverse Engineering 전까지 확정할 수 없다.

따라서 일정은 현재 2인의 주 84시간 planned capacity로 계산하고, 후발 인력은 onboarding gate 이후에만 속도 증가로 반영한다.

## Team Availability

| 구성원 | 상태 | 시간대·방식 | Nominal | Planned | 계획 반영 |
|---|---|---|---:|---:|---|
| 사용자 / Project Owner | 현재 확정 | 동일 시간대·장소, 대면 중심 | 60h/주 | 42h/주 | 100% |
| 현재 팀원 | 현재 확정 | 동일 시간대·장소, 대면 중심 | 60h/주 | 42h/주 | 100% |
| 후발 팀원 A | 합류 시점 미정 | 미정 | 미정 | 0h/주 | 합류·skill check 전 제외 |
| 후발 팀원 B | 합류 시점 미정 | 미정 | 미정 | 0h/주 | 합류·skill check 전 제외 |
| 비정기 기술 멘토 | 일부 gate 가능 | 예약 기반 | 해당 없음 | capacity 아님 | Advisory evidence만 |
| Codex | AI 증강 자원 | 필요 시 실행 | 사람 시간으로 환산 금지 | capacity 아님 | 분석·실행·검토 증강 |

초기 2인의 팀 planned capacity는 **84시간/주**, 4주 **336시간**, 8주 **672시간**이다. 이는 작업량 약속이 아니라 Reverse Engineering에서 비교할 상한이다.

각 사람의 nominal 60시간 중 42시간(70%)만 계획에 배정한다. 나머지 18시간은 학습, AI 결과 검증, 예상 밖 문제, 회복과 집중 모델 버퍼이며 미완료 backlog를 밀어 넣는 용도로 선점하지 않는다.

## Capacity Allocation Agreement

### 사용자 — 주 42시간 planned

| 책임 | 주간 기준 |
|---|---:|
| Backend/Data 분석·설계·구현 | 14h |
| Cloud/DevOps/Security 분석·설계·구현 | 14h |
| 팀원 영역 교차 리뷰·회귀 검증 | 4h |
| 고위험 pair/mob·의사결정 | 4h |
| AI-DLC·ADR·포트폴리오 증거 | 4h |
| RAID·계획·멘토 gate 준비 | 2h |

### 현재 팀원 — 주 42시간 planned

| 책임 | 주간 기준 |
|---|---:|
| Frontend/Product 기준선·현대화 | 14h |
| AI/Realtime 분석·POC·구현 | 14h |
| 사용자 영역 교차 리뷰·계약 검증 | 4h |
| 고위험 pair/mob·의사결정 | 4h |
| 테스트·AI-DLC·포트폴리오 증거 | 4h |
| RAID·계획·멘토 gate 준비 | 2h |

이 배분은 주 책임의 시간 예산이지 고정 사일로가 아니다. 수직 슬라이스에서는 두 사람의 책임이 같은 완료 단위에 합류한다.

## Capacity Sustainability Gate

2주마다 다음 신호를 검토해 주 60시간 nominal을 다시 승인한다.

| 신호 | 유지 | 경고 | 조정 |
|---|---|---|---|
| planned 대비 완료율 | 80% 이상 | 60–79% | 60% 미만 |
| 회귀·재작업 | 안정 또는 감소 | 증가 추세 | Critical 회귀 또는 반복 rollback |
| 리뷰 지연 | 1일 이내 | 2일 | 2일 초과 |
| 피로·집중도 | 두 사람 모두 유지 가능 | 한 명 부담 신호 | 한 명이라도 지속 불가 |
| 품질 gate | 모두 통과 | 재실행 필요 | gate 완화 압력 발생 |

조정 조건이 하나라도 발생하면 다음 2주를 1인 주 40시간 nominal·28시간 planned 모델로 낮춘다. 품질 gate나 기능 범위를 낮춰 60시간 모델을 유지하지 않는다.

## Team Topology

별도 애플리케이션 팀과 플랫폼 팀을 만들지 않고 하나의 **stream-aligned modernization team**으로 운영한다. 2–4명 규모에서 조직을 둘로 나누면 인수 경계보다 coordination overhead가 커지고 platform ownership이 1인 사일로가 될 가능성이 높다.

팀 내부에는 다음 책임 track만 둔다.

| Track | Primary | Secondary | 가치 스트림 합류점 |
|---|---|---|---|
| Backend/Data | 사용자 | 현재 팀원 | 접근·계정, 면접, 협업, 콘텐츠 데이터 계약 |
| Cloud/DevOps/Security | 사용자 | 현재 팀원 | 모든 수직 슬라이스의 build·deploy·observe·rollback |
| Frontend/Product | 현재 팀원 | 사용자 | 모든 route/viewport와 사용자 상호작용 |
| AI/Realtime | 현재 팀원 | 사용자 | 면접·음성·협업 POC와 수직 슬라이스 |

공통 기반은 내부 platform product가 아니라 모든 수직 슬라이스가 함께 소유하는 shared enablement track이다. 후속 Reverse Engineering이 독립 운영 경계를 입증하기 전에는 팀이나 서비스 수를 늘리지 않는다.

## Decision Rights and RACI

역할:

- **PO**: 사용자 / Project Owner
- **BD**: Backend/Data primary(사용자)
- **CDS**: Cloud/DevOps/Security primary(사용자)
- **FP**: Frontend/Product primary(현재 팀원)
- **AR**: AI/Realtime primary(현재 팀원)
- **CR**: Codex root 및 필요 시 분리된 실행자·리뷰어
- **MR**: 비정기 인간 멘토·시니어
- **NJ**: 합류 후 배치되는 후발 팀원

| 결정·활동 | PO | 주 영역 Primary | 상대 Secondary | CR | MR | NJ |
|---|---|---|---|---|---|---|
| 범위·일정·품질 재승인 | A | C | C | R/C | C | I |
| UI/UX·기능 기준선 승인 | A | FP R | BD C | R/C | 선택 C | 합류 후 C |
| Backend/Data 설계·이관 | A | BD R | FP C | R/C | 선택 C | 합류 후 R/C |
| AI/Realtime POC·결정 | A | AR R | CDS C | R/C | 선택 C | 합류 후 R/C |
| AWS·IaC·CI/CD·보안 | A | CDS R | AR C | R/C | 선택 C | 합류 후 R/C |
| 배포·rollback·복구 | A | CDS R | FP/AR C | R/C | 선택 C | 합류 후 R |
| 코드·테스트 merge gate | A | 변경 Primary R | 상대 Secondary C | 별도 reviewer C | 해당 시 C | 합류 후 R/C |
| 최종 단계 승인 | A | C | C | C | Advisory | I |

`A`는 인간 최종 Accountable이며 Codex가 대체하지 않는다. 멘토가 참여하지 않은 gate를 “독립 인간 리뷰 완료”로 기록하지 않는다.

## Review Topology

모든 변경은 다음 최소 검토를 거친다.

1. 변경 영역 Primary가 구현·검증 증거를 준비한다.
2. 다른 인간 팀원이 계약·회귀·운영 영향을 교차 리뷰한다.
3. 고위험 변경은 구현 컨텍스트와 분리된 Codex reviewer가 AI-DLC 산출물·공식 문서·테스트 증거를 검토한다.
4. 사전 예약 가능한 주요 ADR·보안·복구 gate는 실제 멘토에게 비정기 검토를 요청한다.
5. 사용자가 최종 승인한다.

자기 작업의 self-review, 같은 AI 컨텍스트의 재진술, 자동 테스트 단독 통과는 독립 리뷰로 계산하지 않는다.

## Required Human Gate Booking

멘토 가용성은 하드 일정 의존성이 아니지만 다음 우선순위로 리뷰 창을 요청한다.

1. AWS 목표 아키텍처와 단일 계정 prod-like 한계
2. 인증·PostgreSQL 데이터 이전과 rollback
3. 보안 위협 모델·최소 권한·비밀정보
4. 배포·복구·장애 훈련과 포트폴리오 최종 검토

참여하지 못한 항목은 팀 교차 리뷰, 분리된 Codex reviewer, 자동 검증과 공식 근거로 진행하고 리뷰 형태를 정확히 표기한다.

## External Resource Position

현재 AWS Professional Services, 유료 컨설턴트 또는 별도 계약 인력을 필수로 두지 않는다. 실제 멘토의 비정기 리뷰와 Codex 증강으로 시작한다. 다음 조건이 발생할 때만 외부 전문가를 재평가한다.

- Critical/High 보안 또는 데이터 이전 위험을 팀이 해소하지 못함
- AWS 계정·IAM·네트워크 의사결정을 공식 근거로도 검증하지 못함
- POC가 반복 실패하고 4–8주 재계획만으로 해결되지 않음
- 실제 사용자·개인정보 도입으로 법률·보안 전문 검토가 필요해짐

## Risks and Mitigations

| ID | 팀 위험 | 심각도 | 대응 | 재평가 트리거 |
|---|---|---:|---|---|
| TEAM-R01 | 후발 2명을 조기 capacity로 계산 | Critical | 합류·skill check 전 0시간 | 실제 합류일·가용 시간 확정 |
| TEAM-R02 | 각 전문 track의 bus factor 1 | High | 교차 리뷰, pair/mob, runbook, 역할 rotation | Primary 부재 시 작업 중단 |
| TEAM-R03 | 60시간 모델의 피로·품질 저하 | Critical | 70% 계획 배정, 격주 gate, 40시간 fallback | 지속 가능성 신호 1개라도 조정 |
| TEAM-R04 | AI 결과에 대한 과신 | High | 분리 reviewer, 공식 근거, 테스트, 인간 승인 | AI 제안이 계약·테스트와 충돌 |
| TEAM-R05 | 비정기 멘토가 일정 병목 | Medium | Advisory로만 계획, 사전 예약, 대체 검토 경로 | gate가 멘토 일정만 기다림 |
| TEAM-R06 | 후발 인력 즉시 투입으로 재작업 | High | skill check, onboarding, 첫 Bolt pair | 첫 변경에서 기준선·규칙 위반 |
| TEAM-R07 | 대면 구두 결정의 증거 손실 | Medium | 당일 AI-DLC·issue/PR·ADR 반영 | 감사 로그와 실제 결정 불일치 |

## Success Criteria

Team Formation은 다음 조건을 충족하면 실행 가능하다.

- 일정은 후발 인력을 제외한 주 84시간으로 산정된다.
- 모든 proto-unit에 인간 Primary와 Secondary review 축을 배정할 수 있다.
- 고위험 작업과 solo 작업의 mob 기준이 명확하다.
- Codex는 사람 capacity로 환산되지 않고 실행·검토 분리 정책을 따른다.
- 멘토 참여 여부와 무관하게 gate를 진행할 검증 경로가 있다.
- 후발 인력은 skill check·onboarding·첫 Bolt pair 전 독립 owner가 되지 않는다.
- 2주 capacity gate와 40시간 fallback이 일정 계획에 반영된다.
- 결정과 증거가 AI-DLC record 및 GitHub issue/PR에 당일 연결된다.

## Deferred Information

후발 2명의 합류일, 시간대, nominal/planned capacity, 기술 수준과 희망 역할은 아직 알 수 없다. 이 값은 추측해 채우지 않고 합류 시 onboarding checklist에서 수집한다. Reverse Engineering의 실제 작업량과 함께 capacity·RACI·parallel track 배치를 재계획한다.
