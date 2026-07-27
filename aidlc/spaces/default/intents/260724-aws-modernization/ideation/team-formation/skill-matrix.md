# AWS Debut Modernization Skill Matrix

## Upstream Basis and Scale

이 matrix는 `scope-document.md`의 전체 현대화·불변 UI 계약, `intent-backlog.md`의 기준선/공통 기반/고위험 POC/수직 슬라이스/운영 완성, `feasibility-assessment.md`의 실시간·음성·인증·데이터·AWS 일정 위험에서 필요한 역량을 도출한다.

점수는 개인의 절대 능력 평가가 아니라 이번 intent에서의 provisional delivery readiness다.

- `0`: 합류·평가 전
- `1`: 입문, 상세 지도 필요
- `2`: AI·공식 문서·pair 지원으로 기여 가능
- `3`: 독립 구현·검토 가능
- `4`: 다른 사람을 coaching하고 주요 gate를 독립 승인할 수 있음

사용자 답변은 주 역할 `3`, 교차 학습 영역 `2`의 출발 가설로 변환한다. Reverse Engineering과 첫 POC의 실제 증거로 조정한다.

## Human Skill Matrix

| 역량 | 필요 수준 | 사용자 | 현재 팀원 | 후발 A | 후발 B | 현재 깊은 owner |
|---|---:|---:|---:|---:|---:|---|
| 제품 흐름·UI 기준선 | 3 | 2 | 3 | 0 | 0 | 현재 팀원 |
| Next.js·React·Frontend 구조 | 3 | 2 | 3 | 0 | 0 | 현재 팀원 |
| 시각 회귀·E2E·접근성 검증 | 3 | 2 | 3 | 0 | 0 | 현재 팀원 |
| TypeScript API·BFF | 3 | 3 | 2 | 0 | 0 | 사용자 |
| Python·FastAPI | 3 | 2 | 3 | 0 | 0 | 현재 팀원 |
| PostgreSQL·Prisma·트랜잭션 | 3 | 3 | 2 | 0 | 0 | 사용자 |
| 인증·세션·권한·데이터 이전 | 3 | 3 | 2 | 0 | 0 | 사용자 |
| LLM 평가·구조화 출력 | 3 | 2 | 3 | 0 | 0 | 현재 팀원 |
| 한국어 STT/TTS·실시간 음성 | 3 | 2 | 3 | 0 | 0 | 현재 팀원 |
| Yjs·Socket.IO·WebSocket 복구 | 3 | 2 | 3 | 0 | 0 | 현재 팀원 |
| AWS 아키텍처·계정·IAM | 3 | 3 | 2 | 0 | 0 | 사용자 |
| IaC·컨테이너·CI/CD | 3 | 3 | 2 | 0 | 0 | 사용자 |
| 관측성·SLO·장애 대응·복구 | 3 | 3 | 2 | 0 | 0 | 사용자 |
| 위협 모델·비밀·취약점·최소 권한 | 3 | 3 | 2 | 0 | 0 | 사용자 |
| 비용 모델·태그·예산·FinOps | 2 | 3 | 2 | 0 | 0 | 사용자 |
| ADR·AI-DLC 추적성·기술 문서 | 3 | 3 | 2 | 0 | 0 | 사용자 |
| 운영 인수·runbook·교육 | 3 | 2 | 2 | 0 | 0 | 공동 개발 필요 |

각 점수는 선언을 증거로 바꿔야 한다. 예를 들어 AWS `3`은 IaC synth가 아니라 clean provision, 최소 권한 검토, 배포·rollback·비용 설명까지 수행한 뒤 유지된다.

## Coverage Assessment

| 범위 | 현재 상태 | 판정 |
|---|---|---|
| Required 영역에 최소 1명의 수준 3 | 모든 주요 영역에 존재 | 충족 |
| Required 영역에 인간 Secondary 수준 3 | 대부분 없음 | High gap |
| 후발 인력의 즉시 생산성 | 정보 없음 | capacity 제외 |
| 독립 인간 gate reviewer | 비정기 1명, 정확한 역량 미확정 | Partial |
| AI 증강 | Codex 사용 가능 | 지원 자원, 인간 역량으로 계산 금지 |
| 운영 인수 | 두 사람 모두 전 영역 3은 아님 | 계획된 skill transfer 필요 |

현재 팀은 시작 가능한 breadth를 갖지만, 각 심화 영역이 한 사람에게 집중되어 있다. 이는 “역량 부족”보다 **독립 검토와 부재 대응 부족**이 가장 큰 skill gap임을 의미한다.

## Critical Skill Gaps

### GAP-01. Bus factor 1

- Backend/Data·Cloud/DevOps/Security는 사용자에게 집중된다.
- Frontend/Product·AI/Realtime은 현재 팀원에게 집중된다.
- Primary가 unavailable이면 해당 영역의 설계·복구·승인이 정지할 수 있다.

**대응**: 모든 고위험 결정에 Secondary를 navigator 또는 reviewer로 참여시키고, 각 사람은 상대 영역에서 최소 하나의 POC·배포·복구를 직접 수행한다.

### GAP-02. QA·Reliability 독립 owner 부재

테스트와 신뢰성은 현재 역할에 분산되어 있으며 독립된 검증 책임자가 없다. UI 불변 계약과 prod-like 운영 증거 때문에 “구현자가 테스트도 통과시켰다”만으로는 부족하다.

**대응**: 변경 Primary와 다른 사람이 regression owner가 되고, 분리된 Codex reviewer가 acceptance evidence를 검토한다. 후발 인력의 skill check에서 QA automation·reliability가 강하면 첫 우선 배치 후보로 삼는다.

### GAP-03. AI·Realtime와 AWS 통합의 교차 전문성

AI/Realtime owner와 AWS owner가 분리되어 POC가 기능 품질 또는 운영성 한쪽만 최적화할 수 있다.

**대응**: MOD-020~025 POC는 두 사람이 pair로 수행하며 기능 하드 게이트와 AWS 운영·비용 기준을 같은 결과표에 서명한다.

### GAP-04. 독립 시니어 리뷰의 비정기성

실제 멘토는 일부 gate만 검토할 수 있다.

**대응**: 가장 위험한 4개 gate를 사전 예약하고, 미참여 gate는 인간 독립 리뷰라고 과장하지 않는다. 팀 cross-review, 공식 문서, 자동 검증, 분리 Codex reviewer와 사용자 승인을 기록한다.

### GAP-05. 60시간 집중 모델 운영 경험

주 60시간 nominal은 장기간 운영 역량이 아니다.

**대응**: 2주마다 처리량·회귀·리뷰 지연·피로를 검사하고 신호가 나쁘면 40시간 모델로 낮춘다. 후발 합류로 생긴 capacity는 속도보다 pairing·bus factor 개선에 먼저 사용한다.

## Codex Capability Boundary

Codex는 다음 역량을 증강할 수 있다.

- 대규모 저장소 탐색, 코드·의존성·AWS 후보 조사
- 테스트·IaC·CI/CD·문서 초안과 자동 검증
- 공식 근거 비교, ADR 대안·위험 분석
- 구현자와 분리된 reviewer 컨텍스트에서 증거 검토

Codex는 다음을 대신하지 않는다.

- 인간의 최종 범위·비용·위험 승인
- 실제 팀원의 운영 인수와 학습
- 실제 멘토의 독립 인간 리뷰
- AWS 계정 권한·비밀정보·결제 책임
- 실제 사용자·개인정보 처리에 대한 법률·조직 책임

## Skill Gap Remediation Plan

| ID | 조치 | 대상 | 시점 | 통과 증거 |
|---|---|---|---|---|
| SK-01 | 상대 영역 POC navigator 및 reviewer 수행 | 현재 2명 | Reverse Engineering/POC | 같은 결정의 Primary·Secondary 서명 |
| SK-02 | UI 회귀와 데이터 계약 harness 교차 운영 | 현재 2명 | 첫 코드 변경 전 | 서로 상대 harness를 실행·해석 |
| SK-03 | AWS clean provision·deploy·rollback pair | 현재 2명 | 첫 수직 슬라이스 | 두 사람 모두 runbook으로 재현 |
| SK-04 | 장애·복구 tabletop과 실제 복원 rotation | 현재 2명, 후발 합류 시 포함 | 운영 완성 | Primary 없이도 복구 성공 |
| SK-05 | 멘토 gate packet 사전 준비 | 사용자 | 주요 ADR 전 | 질문·대안·증거·dissent 기록 |
| SK-06 | 합류 당일 skill check | 후발 2명 | 합류 즉시 | matrix 갱신과 gap-based 배치 |
| SK-07 | 첫 Bolt pair 및 teach-back | 각 후발 인력 | 합류 후 첫 Bolt | 본인이 설명·테스트·rollback 수행 |
| SK-08 | 주간 지식 분산 review | 전체 가용 팀 | 매주 | bus-factor matrix와 runbook 갱신 |

## New Joiner Skill Check

후발 팀원은 다음 90분 evidence-based check를 거친다.

1. 저장소와 사용자 여정 설명 15분
2. 본인 강점 영역의 작은 코드·테스트 탐색 20분
3. CI 또는 로컬 통합 검증 실행 15분
4. AWS·보안·데이터·실시간 중 한 위험 시나리오 분석 20분
5. 선택한 변경의 rollback·관측 설명 10분
6. 희망 역할·학습 목표·주당 capacity 확인 10분

점수는 자기 평가가 아니라 수행 증거로 입력한다. 가장 큰 gap과本人의 강점이 겹치는 track에 우선 배치하고, 첫 Bolt는 기존 Primary와 pair로 수행한다.

## Onboarding Checklist

- [ ] 합류일, 시간대, nominal/planned capacity 기록
- [ ] AI-DLC scope, UI/UX 불변 계약, EKS 제외, 합성 데이터 규칙 확인
- [ ] 현재 아키텍처·기준선·RAID·ADR walkthrough
- [ ] GitHub·AWS·비밀정보 최소 권한 접근 승인
- [ ] skill check와 matrix 갱신
- [ ] Primary·Secondary·review 책임 배정
- [ ] 첫 Bolt pair와 driver/navigator rotation 예약
- [ ] 테스트·배포·rollback·관측 runbook teach-back
- [ ] Codex 결과를 공식 근거·테스트로 검증하는 규칙 확인
- [ ] 2주 capacity gate와 공식 기록 채널 확인

## Exit Criteria

- 현재 2명의 모든 Required 영역 Primary가 명시된다.
- level 3이 한 명뿐인 영역에 Secondary transfer 계획이 있다.
- 후발 2명은 평가 전 0점·0시간으로 처리된다.
- Codex capability와 인간 책임의 경계가 명확하다.
- gap마다 소유자·시점·증거가 있다.
- 합류자 onboarding이 독립 owner 배정보다 선행한다.
