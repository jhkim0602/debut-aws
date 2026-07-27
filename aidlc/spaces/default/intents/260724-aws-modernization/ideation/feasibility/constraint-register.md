# Dibut Modernization Constraint Register

## Purpose and Upstream

이 등록부는 `ideation/intent-capture/intent-statement.md`와 `ideation/feasibility/feasibility-questions.md`에서 승인된 범위를 실행 가능한 제약으로 변환한다. `Hard` 제약은 후속 단계에서 임의로 완화할 수 없고 사용자 재승인이 필요하다. `Guardrail`은 후보 선택과 검증 방식을 제한한다.

## Constraint Register

| ID | 범주 | 제약 | 유형 | 영향 | 검증·해제 조건 | 책임 단계 |
|---|---|---|---|---|---|---|
| CON-001 | 제품 | 현 UI/UX와 실행 가능한 사용자 기능을 보존 | Hard | 모든 리팩터링·이전에 회귀 기준선 필요 | 시각·기능 기준선과 승인된 변경 목록 | Reverse Engineering / Build & Test |
| CON-002 | 프로그램 | 코드·아키텍처·CI/CD·AWS·운영 전 영역을 완료 | Hard | 설계만 남긴 항목은 완료로 계산 불가 | 영역별 구현·검증 증거 | Scope / Operation |
| CON-003 | 전달 | 전체 AI-DLC와 구현 목표 기간은 4-8주 | Hard target | 일정 위험 매우 높음 | Reverse Engineering 추정과 4인 가용성 통과 또는 일정 재승인 | Reverse Engineering / Delivery Planning |
| CON-004 | 팀 | 4인 팀이 별도 운영팀 없이 개발·운영 | Hard | 운영 복잡도와 호출 부담 제한 | 역할·학습·런북·자동화 인수 계획 | Team Formation / Operation |
| CON-005 | 설계 | 미래지향적 후보는 허용하되 4인 팀의 학습·운영 가능성을 입증 | Guardrail | 기술 과시 목적 채택 금지 | 후보별 운영 시나리오와 인수 테스트 | Feasibility / Architecture |
| CON-006 | 플랫폼 | EKS는 현재 intent 범위에서 제외 | Hard | Kubernetes 전용 설계·리소스·파이프라인 금지 | 현재 intent에서는 해제하지 않음 | All downstream stages |
| CON-007 | AWS | 전 영역을 평가하되 공급자별 유지·교체를 증거로 결정 | Guardrail | 일괄 AWS 교체 금지 | 기능·운영·비용 비교표와 사용자 승인 | Application / Infrastructure Design |
| CON-008 | 계정 | 현재 사용 가능한 기반은 개인 단일 AWS 계정 | Current constraint | 실무 운영 격리와 감사 증명에 한계 | 비운영·운영 분리안 승인 또는 한계 명시 | Feasibility / Infrastructure Design |
| CON-009 | 환경 | 개발·스테이징·프로덕션을 기본으로, 계정·감사·복구는 가치 기반 선별 | Guardrail | 환경별 증거와 승인 흐름 필요 | 환경 전략과 비용·통제 비교 | Infrastructure / Deployment Pipeline |
| CON-010 | 부하 | 설계 기준은 동시 10-500명, 그 이상은 확장 조건 | Assumption | 용량 과다·과소 설계 방지 | 부하 모델과 테스트 결과 | NFR / Performance Validation |
| CON-011 | 신뢰성 | 단일 리전 장애 격리·자동 재시작·백업을 최소 후보로 평가 | Guardrail | 단일 프로세스 복구만으로 완료 불가 가능성 | RTO/RPO와 장애 시험 승인 | NFR / Infrastructure Design |
| CON-012 | 데이터 | 실제 개인정보 대신 합성 데이터만 사용 | Hard | 실제 계정·이력서·음성·채팅 데이터 금지 | 실제 데이터 도입 전 개인정보 게이트 | All downstream stages |
| CON-013 | 데이터 | 기능 범위상 계정, GitHub, 면접, 음성, 협업, 공개 콘텐츠 데이터 유형을 모두 모델링 | Hard | 데이터 흐름과 보안 경계가 넓음 | 데이터 인벤토리·분류·생명주기 | Reverse Engineering / NFR |
| CON-014 | 보안 | 기본 보안·비밀정보 관리·최소 권한·암호화·감사 증거 적용 | Hard | 데모여도 보안 자동화 생략 불가 | 반복 가능한 검사와 치명적·높은 위험 0 | NFR / CI / Operation |
| CON-015 | 개인정보 | 실제 사용자 데이터가 들어오면 현재 기본 수준 승인은 무효 | Hard trigger | 개인정보 보호법·동의·보관·삭제 범위 재개방 | 데이터 분류와 별도 승인 | Requirements / NFR |
| CON-016 | 실시간 | 현재 Yjs·Socket.IO·WebSocket 사용자 동작을 보존 | Hard | 단순 WebSocket 지원만으로 대체 불가 | 연결·재연결·동시 편집·일관성 테스트 | Reverse Engineering / Functional Design |
| CON-017 | AI·음성 | AWS 후보는 현재 한국어 면접·음성 품질과 지연 기준을 통과해야 함 | Hard | AWS 우선만으로 공급자 교체 불가 | 블라인드 품질·지연·오류 POC | Application Design |
| CON-018 | 데이터 저장 | 현재 PostgreSQL·Prisma 관계와 트랜잭션 의미를 보존 | Hard until redesigned | 무근거 NoSQL 전환 금지 | 접근 패턴·스키마·마이그레이션 ADR | Reverse Engineering / Application Design |
| CON-019 | 전달 | 조직 기본은 trunk-based, 80% line coverage, CI merge gate | Org rule | 테스트·브랜치·배포 방식 제한 | 더 엄격한 팀 규칙만 추가 가능 | Practices / CI |
| CON-020 | 배포 | 스테이징은 merge 자동 배포, 프로덕션은 수동 승인 | Org rule | 환경·파이프라인 승인 단계 필요 | 팀이 더 엄격한 정책을 승인 | CI / Deployment Pipeline |
| CON-021 | 비용 | 고정 비용 상한은 없지만 비용·운영 부담을 후보 평가에서 제외하지 않음 | Guardrail | 무제한 지출을 과설계 근거로 사용 금지 | 환경별 추정·태그·예산·이상 감지 | Infrastructure / Feedback |
| CON-022 | 공급자 | App Runner는 신규 고객 후보로 사용할 수 없음 | External | 신규 관리형 컨테이너 후보 조정 | 공식 정책 변경 시 재검증 | Infrastructure Design |
| CON-023 | 외부 API | Gemini·OpenAI·LiveKit·GitHub API의 품질·한도·키 권한에 의존 | Dependency | 장애·비용·공급자 변경 위험 | 어댑터·타임아웃·쿼터·대체 경로 | Application / NFR |
| CON-024 | 현재 기반 | 컨테이너·GitHub Actions 정의가 초기 탐색에서 발견되지 않음 | Current issue | CI/CD·패키징 작업량 증가 | Reverse Engineering에서 재확인 | Reverse Engineering |
| CON-025 | 범위 | 승인되지 않은 기능 추가와 시각 재설계 금지 | Hard | 현대화 중 제품 범위 팽창 방지 | 별도 사용자 승인 | Scope / Construction |

## Conflict Resolution Order

제약이 충돌하면 다음 순서로 판단한다.

1. 사용자 승인 Hard 제약
2. 조직 규칙과 보안·법적 의무
3. 기능·데이터 동등성
4. 4인 팀 운영 가능성
5. 일정
6. 비용
7. 학습·포트폴리오 가치

4-8주 일정이 기능 보존·보안·품질과 충돌하면 일정을 재승인하며 품질을 자동 축소하지 않는다.

## External Basis

- AWS는 계정을 보안·접근·비용의 격리 경계로 사용하고 프로덕션과 비운영 환경 분리를 권장한다. [AWS multi-account principles](https://docs.aws.amazon.com/whitepapers/latest/organizing-your-aws-environment/design-principles-for-your-multi-account-strategy.html)
- AWS 컨테이너 선택은 조직 규모·기술·운영 모델을 고려해야 하며, App Runner는 신규 고객에게 닫혔다. [Container decision guide](https://docs.aws.amazon.com/decision-guides/latest/containers-on-aws-how-to-choose/choosing-aws-container-service.html), [App Runner availability](https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html)
- 실제 개인정보를 처리하면 접근권한 제한 등 안전성 확보 조치가 적용된다. [개인정보 보호법 시행령 제30조](https://www.law.go.kr/LSW/lsLawLinkInfo.do?chrClsCd=010202&lsJoLnkSeq=900079401)

## Open Validations

- 코드·기능·테스트·데이터 스키마 실제 규모
- AWS 대상 리전과 각 후보의 리전 가용성
- 도메인·DNS·GitHub OIDC·외부 API 관리자 권한
- 4인의 역할·가용 시간·AWS 학습 계획
- 4-8주 완료 가능성
- 실시간·음성·인증·데이터 후보 POC 결과
