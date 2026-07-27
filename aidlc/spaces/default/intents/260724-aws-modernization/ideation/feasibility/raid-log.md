# Dibut Modernization RAID Log

## Purpose and Upstream

이 RAID 로그는 `ideation/intent-capture/intent-statement.md`, `ideation/feasibility/feasibility-questions.md`, `feasibility-assessment.md`, `constraint-register.md`를 실행 위험과 추적 항목으로 변환한다.

심각도는 `Critical / High / Medium / Low`, 상태는 `Open / Monitoring / Resolved / Accepted`를 사용한다.

## Risks

| ID | 위험 | 가능성 | 영향 | 심각도 | 대응 | 트리거·증거 | 책임 단계 | 상태 |
|---|---|---:|---:|---|---|---|---|---|
| R-001 | 약 16만 줄·4개 워크로드의 전면 현대화를 4-8주에 완료하지 못함 | 높음 | 매우 높음 | Critical | Reverse Engineering 추정, 병렬 경계, 기능 동결, 일정 재승인 | 추정이 타임박스를 초과하거나 핵심 POC 2개 이상 실패 | Reverse Engineering / Delivery | Open |
| R-002 | 테스트 기준선 부족으로 UI/기능 회귀 발생 | 높음 | 매우 높음 | Critical | 실행 인벤토리, 시각 회귀, 핵심 E2E, 기존 테스트 기준선 | 승인되지 않은 화면·동작 차이 | Reverse Engineering / Quality | Open |
| R-003 | Yjs·Socket.IO 이전 후 연결·재연결·동시 편집 의미가 달라짐 | 중간 | 매우 높음 | High | 프로토콜 POC, 세션 복구·충돌 테스트, 점진 전환 | 재연결 데이터 손실·문서 불일치 | Application / Functional Design | Open |
| R-004 | AWS 음성 후보가 한국어 정확도·자연스러움·지연에서 현재 기준선 미달 | 중간 | 높음 | High | 동일 샘플 블라인드 비교, 현재 공급자 유지 fallback | 품질·지연 하드 게이트 미달 | Application Design | Open |
| R-005 | 모든 외부 공급자 교체가 범위 폭증과 기능 저하를 유발 | 높음 | 높음 | High | 공급자별 점수·POC, 일괄 교체 금지 | AWS 후보가 동등성 없이 채택됨 | Feasibility / Scope | Monitoring |
| R-006 | Supabase 인증·Postgres 이전 중 세션·권한·데이터 의미 손실 | 중간 | 매우 높음 | High | 스키마·권한 인벤토리, 이중 검증, 내보내기·롤백 | 로그인 실패, 권한 상승, 레코드 불일치 | Reverse Engineering / Application | Open |
| R-007 | 개인 단일 AWS 계정이 운영 격리·감사 증거를 제한 | 높음 | 중간 | High | 비운영·운영 분리 후보, 한계 공개 | 실제 프로덕션 주장과 계정 경계 불일치 | Infrastructure Design | Open |
| R-008 | 미래지향적 설계가 4인 팀의 운영 역량을 초과 | 중간 | 높음 | High | 학습 계획, 런북, 자동화, 운영 인수 테스트 | 특정 1인만 운영 가능하거나 수동 복구 불가 | Team / Operation | Open |
| R-009 | 비용 상한 부재가 유휴·과대 자원과 관리 서비스 중복으로 이어짐 | 중간 | 중간 | Medium | 태그·예산·이상 감지·환경 종료·월별 검토 | 예상 대비 비용 급증 | Infrastructure / Feedback | Open |
| R-010 | 합성 데이터가 실제 데이터에서 복제되어 개인정보를 포함 | 낮음 | 높음 | High | 생성 출처 기록, 실제 데이터 import 금지, 샘플 검사 | 실제 이메일·음성·이력서·토큰 발견 | Compliance / Quality | Open |
| R-011 | 실제 사용자가 없어서 부하·사용성·운영 가정이 검증되지 않음 | 높음 | 중간 | Medium | 합성 부하와 시나리오, 가정 명시 | 성능 목표가 근거 없이 확정됨 | NFR / Performance | Monitoring |
| R-012 | 외부 AI·LiveKit·GitHub API의 요금·쿼터·정책 변경 | 중간 | 중간 | Medium | 어댑터, 쿼터 경보, 오류 격리, 공급자 기록 | API 중단·쿼터 초과·가격 변화 | NFR / Operation | Monitoring |
| R-013 | App Runner 등 최신 서비스 정책 변화로 후보가 무효화됨 | 중간 | 중간 | Medium | 설계 게이트마다 공식 문서 재검증 | 신규 계정 생성 불가·리전 미지원 | AWS Platform | Monitoring |
| R-014 | 리팩터링과 마이그레이션을 동시에 수행해 원인 분리가 어려움 | 높음 | 높음 | High | 작은 수직 슬라이스, 한 번에 한 변화축, 회귀 비교 | 실패 원인이 코드·인프라 중 어디인지 판별 불가 | Delivery / Construction | Open |

## Assumptions

| ID | 가정 | 검증 방법 | 기한 단계 | 소유자 | 상태 |
|---|---|---|---|---|---|
| A-001 | 현재 실행 가능한 애플리케이션이 기능·UI 기준선이다 | 화면·라우트·사용자 흐름 인벤토리와 사용자 승인 | Reverse Engineering | Product | Open |
| A-002 | 4인이 4-8주 동안 병렬 작업할 수 있다 | 역할·가용 시간·의존성 맵 | Team Formation | Project owner | Open |
| A-003 | 실제 사용자가 없고 중요 운영 데이터가 없다 | 배포·DB·로그·계정 조사 | Reverse Engineering | Compliance | Open |
| A-004 | 테스트와 데모에는 실제 개인정보가 아닌 합성 데이터만 사용한다 | fixture 출처와 데이터 검사 | Requirements / Quality | Compliance | Accepted |
| A-005 | 개인 AWS 계정에서 필요한 조직·결제 권한을 확보할 수 있다 | 계정·IAM·청구 설정 확인 | Infrastructure Design | AWS Platform | Open |
| A-006 | 외부 AI·LiveKit·GitHub 관리 키와 테스트 권한을 사용할 수 있다 | 비밀값을 노출하지 않는 권한 점검 | Reverse Engineering | DevSecOps | Open |
| A-007 | 현대화 기간에는 승인되지 않은 기능 추가가 동결된다 | Scope Definition의 제외 목록 | Scope Definition | Product | Open |
| A-008 | EKS 없이 목표 부하·운영·포트폴리오 요구를 충족할 수 있다 | 대체 후보의 부하·운영 검증 | Infrastructure / Performance | Architect | Open |
| A-009 | 현재 PostgreSQL 관계와 Prisma 사용이 핵심 데이터 의미를 충분히 표현한다 | 스키마·쿼리·트랜잭션 분석 | Reverse Engineering | Architect | Open |
| A-010 | 동시 사용자 10-500 시나리오가 포트폴리오 규모에 적절하다 | 부하 모델과 사용자 승인 | NFR Requirements | Product / Quality | Open |

## Issues

| ID | 현재 문제 | 영향 | 즉시 조치 | 소유 단계 | 상태 |
|---|---|---|---|---|---|
| I-001 | 초기 탐색에서 Dockerfile·Compose·GitHub Actions가 발견되지 않음 | 패키징·CI/CD 작업량 증가 | 실제 배포 설정과 숨은 구성 재탐색 | Reverse Engineering | Open |
| I-002 | 개인 단일 AWS 계정만 사용 가능 | 환경 격리·감사·비용 분리에 제약 | 최소 계정 전략 후보 작성 | Infrastructure Design | Open |
| I-003 | 4-8주 전체 완료 추정 근거가 없음 | 일정 약속 신뢰성 부족 | 코드·테스트·의존성 기반 추정 | Reverse Engineering / Delivery | Open |
| I-004 | 실시간·음성·데이터·인증 후보의 기능 동등성 자료가 없음 | 공급자 교체 결정 불가 | POC 기준과 합성 샘플 정의 | Application Design | Open |
| I-005 | 시장 조사가 생략되어 build-vs-buy 근거가 초기 상태 | 후보 과소·과대 평가 가능 | 본 평가의 점수 모델을 후속 ADR에 적용 | Feasibility / Architecture | Monitoring |
| I-006 | App Runner는 신규 고객에게 닫혀 있음 | 과거 AWS 예제의 후보 무효 | 신규 후보에서 제외 | AWS Platform | Resolved |

## Dependencies

| ID | 의존성 | 필요 이유 | 제공자 | 필요한 시점 | 실패 시 대응 | 상태 |
|---|---|---|---|---|---|---|
| D-001 | Reverse Engineering 산출물 | 실제 범위·결합도·테스트·데이터 흐름 확정 | AI-DLC Inception | Scope·일정 확정 전 | 4-8주 약속 재승인 | Open |
| D-002 | 기능·시각 기준선 | 리팩터링·이전 회귀 판단 | Product / Quality | 첫 코드 변경 전 | Construction 금지 | Open |
| D-003 | AWS 계정·IAM·청구 접근 | IaC·환경·비용 검증 | Project owner | Infrastructure Design 전 | 로컬 synth만 수행, 배포 보류 | Open |
| D-004 | 실시간 프로토콜 POC | Yjs·Socket.IO 후보 선택 | Architect / Developer | Application Design | 현재 공급자 유지 | Open |
| D-005 | AI·음성 비교 샘플 | AWS 후보 품질 판단 | Product / Quality | Application Design | 현재 공급자 유지 | Open |
| D-006 | 인증·데이터 마이그레이션 POC | Supabase 유지·교체 판단 | Architect / Developer | Application Design | 현 공급자 유지 | Open |
| D-007 | GitHub OIDC·환경 승인 권한 | 장기 키 없는 CI/CD | Project owner | CI Pipeline | 임시 로컬 배포, 운영 금지 | Open |
| D-008 | 도메인·DNS·TLS 권한 | 단계적 트래픽 전환과 롤백 | Project owner | Deployment Execution | 내부 도메인에서 검증 | Open |
| D-009 | 외부 API 테스트 계정·쿼터 | 기능 기준선과 POC | External vendors | Reverse Engineering | 녹화·mock 기준선 사용 | Open |
| D-010 | 기술 멘토·시니어 리뷰 | 과소·과대 설계 독립 검증 | Project owner | 주요 ADR 게이트 | 사용자 승인과 유지된 dissent 기록 | Open |

## Decision Triggers

다음 사건이 발생하면 즉시 사용자 승인 게이트를 다시 연다.

- 실제 사용자 데이터 또는 실제 개인정보 도입
- EKS 재도입 제안
- 4-8주 전체 완료 불가능 판정
- UI/UX 또는 기능 변경 필요
- 멀티리전·감사 인증·대규모 마이크로서비스 제안
- 현재 AI·음성·데이터·인증 공급자 교체가 기능 동등성 시험에서 실패

## Review Cadence

- 각 Ideation·Inception 게이트: Open Critical/High 항목 검토
- 각 Construction Bolt 시작: 관련 위험·의존성 소유자와 검증 증거 확인
- 배포 전: 실제 개인정보 0건, EKS 0개, 치명적·높은 보안 발견 0건 확인
- Operation 완료 전: 장애·복구·비용·관측 증거와 잔여 위험 승인

## External References

- [AWS container decision guide](https://docs.aws.amazon.com/decision-guides/latest/containers-on-aws-how-to-choose/choosing-aws-container-service.html)
- [AWS App Runner availability change](https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html)
- [AWS Well-Architected Migration Lens](https://docs.aws.amazon.com/wellarchitected/latest/migration-lens/well-architected-framework-pillars.html)
- [AWS multi-account principles](https://docs.aws.amazon.com/whitepapers/latest/organizing-your-aws-environment/design-principles-for-your-multi-account-strategy.html)
- [개인정보 보호법 시행령 제30조](https://www.law.go.kr/LSW/lsLawLinkInfo.do?chrClsCd=010202&lsJoLnkSeq=900079401)
