# Dibut Modernization Feasibility Assessment

## Executive Verdict

**판정: CONDITIONAL GO**

`intent-statement.md`가 정의한 UI/UX·기능 보존, 코드·아키텍처·CI/CD·AWS·운영 전면 현대화는 기술적으로 가능하다. 다만 4인 팀이 AI-DLC 전체 플로우와 구현을 4-8주 안에 완료한다는 일정은 현재 근거만으로 확정할 수 없다. 초기 저장소 계측에서 TypeScript·Python 코드가 약 161,586줄, 주요 워크로드가 4개이고, 테스트 파일은 25개 수준이며 컨테이너와 GitHub Actions 정의는 발견되지 않았다. 따라서 일정은 가장 높은 프로그램 위험으로 취급하고 Reverse Engineering의 기능·코드·테스트 인벤토리로 재검증해야 한다.

다음 다섯 조건을 모두 충족하면 Scope Definition으로 진행할 수 있다.

1. 현재 실행 동작을 기준으로 핵심 사용자 흐름과 시각적 기준선을 고정한다.
2. 실시간 협업, 음성 면접, 인증·데이터 이전의 기능 동등성을 작은 검증으로 먼저 입증한다.
3. 단일 개인 AWS 계정에서 시작하더라도 운영 환경과 비운영 환경의 격리 방안을 승인한다.
4. 실제 개인정보는 사용하지 않고 출처가 명확한 합성 데이터만 사용한다.
5. Reverse Engineering 결과가 4-8주 목표를 지지하지 않으면 품질 게이트를 줄이지 않고 일정 또는 실행 순서를 재승인한다.

## Inputs and Evidence Baseline

이 평가는 다음 근거를 사용한다.

- 상위 의도: `ideation/intent-capture/intent-statement.md`
- 사용자 답변: `ideation/feasibility/feasibility-questions.md`
- 현재 구조: 루트 및 네 워크로드의 README, `package.json`, `pyproject.toml`
- 초기 계측: `web` 922개 파일, `ai-interview` 78개, `workspace-server` 18개, `crawler` 29개; 테스트 파일 25개; TypeScript·Python 약 161,586줄
- 외부 사실: 아래 공식 AWS 및 대한민국 개인정보 보호 자료

Market Research는 사용자 결정으로 생략했다. 제품 경쟁·시장 규모는 이 평가에 포함하지 않았고, 필요한 build-vs-buy와 AWS 기술 대안만 이 단계로 이관했다.

## Current Workload Boundary

| 워크로드 | 현재 책임 | 현재 운영 기반 | 주요 이전 불확실성 |
|---|---|---|---|
| `web` | Next.js UI, BFF, 인증·데이터 접근 | Vercel + Supabase | SSR/BFF 동작, UI 기준선, 인증 세션, 많은 API 라우트 |
| `ai-interview` | FastAPI 면접, LLM, 실시간 음성 | Render + Gemini/OpenAI/Google 음성 | 한국어 음성 품질, 장시간 연결, 모델 응답 차이 |
| `workspace-server` | Socket.IO, Yjs, 채팅·협업 | Render + Supabase Postgres | 장시간 WebSocket, 연결 복구, 문서 일관성 |
| `crawler` | RSS·행사 수집, 선택적 AI 태깅 | 수동·스케줄 + Supabase/JSON | 재시도, 중복 방지, 스케줄·실패 관측 |

이 네 경계는 Reverse Engineering에서 검증하기 전까지 임시 경계다. 마이크로서비스 개수나 최종 배포 단위를 미리 확정하지 않는다.

## Feasibility by Transformation Area

| 영역 | 판정 | 위험 | 조건 |
|---|---|---:|---|
| UI/UX·기능 보존 | 조건부 가능 | 높음 | 실행 기준선, 시각 회귀, 핵심 흐름 E2E 필요 |
| 코드 대규모 리팩터링 | 조건부 가능 | 높음 | 기능 동결, 모듈별 변경, 테스트 기준선 선행 |
| AWS 실행 기반 이전 | 가능 | 중간 | 서비스별 후보 비교와 되돌릴 수 있는 전환 |
| 실시간 협업 이전 | 조건부 가능 | 높음 | Yjs·Socket.IO 프로토콜과 재연결 동작 검증 |
| AI·음성 공급자 이전 | 조건부 가능 | 높음 | 한국어 품질·지연·비용·동시성 동등성 검증 |
| 데이터·인증 이전 | 조건부 가능 | 높음 | 세션·권한·관계형 데이터 호환 및 롤백 검증 |
| IaC·CI/CD 구축 | 가능 | 중간 | 계정 경계, 비밀정보, 환경별 승인 모델 확정 |
| 관측성·복구 체계 | 가능 | 중간 | SLI/SLO·RTO/RPO 수치와 복구 시험 정의 |
| 기본 보안 | 가능 | 중간 | 최소 권한, 암호화, 비밀정보, 감사·취약점 검사 |
| 4-8주 전체 완료 | 검증 전 조건부 | 매우 높음 | Reverse Engineering 추정과 4인 역할·병렬성 확인 |

## AWS Candidate Landscape

아래는 채택안이 아니라 다음 단계에서 비교할 후보군이다.

| 역량 | 현재 기준선 | 평가할 AWS 후보군 | Feasibility 권고 |
|---|---|---|---|
| 웹 전달 | Vercel | 관리형 웹 호스팅·CDN·서버 측 실행 조합 또는 컨테이너 | UI/BFF 동등성과 배포 속도를 같은 테스트로 비교 |
| API 실행 | Render | 관리형 컨테이너 또는 서버리스 실행 | EKS 제외; 운영 부담이 낮은 후보부터 검증 |
| 실시간 서버 | Render 장기 실행 프로세스 | 관리형 컨테이너, 양방향 WebSocket 게이트웨이와 백엔드 조합 | Yjs·Socket.IO 호환성 POC 전에는 선택 금지 |
| 관계형 데이터 | Supabase Postgres | 관리형 PostgreSQL 계열 또는 현 공급자 유지 | 스키마·Prisma·트랜잭션 보존을 우선 |
| 인증 | Supabase Auth | 관리형 OIDC 사용자 디렉터리 또는 현 공급자 유지 | UI·세션·소셜 로그인 동등성 검증 |
| AI 생성 | Gemini·OpenAI | AWS 관리형 파운데이션 모델 또는 현 공급자 유지 | 질문 품질·구조화 출력·비용을 블라인드 비교 |
| 음성 | Gemini/Google/LiveKit | 관리형 STT/TTS·미디어 후보 또는 현 공급자 유지 | 한국어 정확도·지연·중단 복구가 하드 게이트 |
| 수집 작업 | 수동·스케줄 프로세스 | 예약형 서버리스·관리형 배치·컨테이너 작업 | 가장 작은 운영 단위로 실행·재시도 검증 |
| 관측성 | 분산된 플랫폼 로그 | AWS 관리형 로그·지표·추적·경보 | 공통 상관관계 ID와 핵심 흐름 대시보드 필수 |
| CI/CD | 플랫폼 Git Hook | GitHub 기반 연합 인증과 AWS 배포 파이프라인 | 장기 AWS 키 없이 비운영 자동·운영 수동 승인 |

AWS의 컨테이너 결정 가이드는 조직 규모·기술·운영 모델을 핵심 선택 기준으로 제시하며, 관리형 서비스가 비차별적 운영 작업을 줄일 수 있다고 설명한다. 또한 AWS App Runner는 신규 고객에게 닫혔으므로 신규 아키텍처 후보에서 제외하고, 공식 안내가 제시한 ECS 계열 대안을 검토한다. [AWS 컨테이너 결정 가이드](https://docs.aws.amazon.com/decision-guides/latest/containers-on-aws-how-to-choose/choosing-aws-container-service.html), [App Runner availability change](https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html)

## Build-vs-Buy Decision Model

각 역량의 후보를 1-5점으로 평가하고 가중 합계로 비교한다.

| 기준 | 가중치 | 하드 게이트 |
|---|---:|---|
| 기존 기능·UI·프로토콜 동등성 | 25% | 4점 미만 탈락 |
| 4인 팀의 운영·인수 가능성 | 20% | 3점 미만 탈락 |
| 보안·신뢰성·복구 가능성 | 15% | 치명적 미해결 위험이 있으면 탈락 |
| 4-8주 내 전달 가능성 | 15% | 핵심 경로가 시간 상한을 넘으면 단계 재승인 |
| 3년 총소유비용·비용 가시성 | 10% | 추정 근거가 없으면 보류 |
| AWS·DevOps 학습 및 포트폴리오 증거 | 15% | 단독 채택 사유로 사용 불가 |

사용자 차별화가 아닌 인증·실행 기반·관측성 같은 범용 역량은 관리형 서비스를 우선한다. 반대로 AI 면접 품질, 실시간 협업 경험처럼 사용자 기능에 직접 영향을 주는 역량은 AWS 우선 원칙보다 기능 동등성 검증이 앞선다.

## EKS Exclusion Decision

**상태: 현재 AI-DLC intent 범위에서 제외**

- 사용자 결정: “현 프로젝트의 범위와 난이도상 제외”
- 이 프로젝트의 현재 부하 목표는 제한된 베타에서 소규모 공개 서비스 수준이고, 4인 팀이 별도 운영팀 없이 개발과 운영을 함께 담당한다.
- AWS 공식 결정 가이드도 EKS 선택에서 Kubernetes 운영 모델, 조직 규모, 팀 기술과 반복적인 클러스터 업그레이드를 고려하도록 안내한다.
- 후속 설계는 EKS 리소스, Helm 운영, 클러스터 애드온, Kubernetes 전용 파이프라인을 산출하지 않는다.
- 미래 도입 조건은 독립 확장 요구, 다수 워크로드의 공통 플랫폼 필요, Kubernetes 운영 책임자와 업그레이드·보안·관측 체계가 입증되는 경우로 문서에만 남긴다. 현재 intent 안에서는 다시 채택 질문을 열지 않는다.

## External Provider Migration Policy

사용자는 AWS 대응 역량이 있으면 교체를 우선 평가하되, 모든 공급자를 일괄 교체하지 않고 기능·운영·비용 근거로 각각 결정했다.

1. 현재 공급자를 기능 기준선으로 유지한다.
2. AWS 후보는 어댑터 경계 뒤에서 동일한 계약으로 검증한다.
3. 다음 항목이 모두 통과하기 전에는 전환하지 않는다.
   - 한국어 면접 질문과 평가 품질
   - 실시간 STT 정확도·TTS 자연스러움·종단 지연
   - WebSocket 연결·재연결·세션 복구
   - 인증 세션·권한·소셜 로그인
   - 데이터 읽기·쓰기·트랜잭션·내보내기
4. 실패하면 현 공급자를 유지하고 탈락 근거와 재평가 조건을 기록한다.

Amazon Transcribe는 HTTP/2와 WebSocket 기반 스트리밍을 제공하지만 언어·기능 지원 차이와 정확도 제한이 있으므로 실제 한국어 샘플 POC가 필요하다. API Gateway WebSocket은 양방향 통신을 지원하지만 Yjs·Socket.IO 동등성을 자동으로 보장하지 않는다. [Amazon Transcribe streaming](https://docs.aws.amazon.com/transcribe/latest/dg/streaming.html), [API Gateway WebSocket](https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-websocket-api-overview.html)

## Account and Operating Model Feasibility

현재 개인 단일 AWS 계정은 개발 시작에는 사용할 수 있지만, 사용자가 선택한 “프로덕션 환경과 일부 실무 운영 통제”를 완성 상태로 증명하기에는 격리 수준이 부족하다. AWS는 계정을 보안·접근·비용의 격리 경계로 보고, 프로덕션과 비운영 환경 분리를 권장한다. [AWS multi-account guidance](https://docs.aws.amazon.com/whitepapers/latest/organizing-your-aws-environment/design-principles-for-your-multi-account-strategy.html)

Feasibility 권고는 다음과 같다.

- 최소 후보: 비운영과 운영 워크로드를 분리하고 연합 인증·MFA·비용 태그·감사 로그를 적용
- 확장 후보: 관리, 로그·보안, 비운영, 운영 계정으로 분리
- 4-8주 제약 때문에 전체 엔터프라이즈 랜딩존을 선결정하지 않고, 필요한 격리와 증거만 점수화
- 단일 계정을 유지한다면 결과물을 “프로덕션 운영 환경”이 아니라 “프로덕션 유사 포트폴리오 환경”으로 명시

## Security and Data Feasibility

현재 승인된 데이터 정책은 **실제 사용자 데이터 금지, 합성 데이터만 사용**이다.

기본 보안은 다음을 포함하며 “데모”라는 이유로 생략하지 않는다.

- 장기 AWS 액세스 키를 코드·저장소·CI에 두지 않음
- 최소 권한, MFA, 전송·저장 암호화, 비밀정보 중앙 관리
- 공개 접근 기본 차단과 네트워크 경계
- 의존성·컨테이너·IaC 취약점 검사
- 배포·관리 작업 감사 로그와 비용 경보
- 합성 데이터의 생성 출처 기록 및 실제 이력서·음성·이메일·채팅 유입 차단

실제 개인정보가 한 건이라도 들어오면 현재 승인 A는 더 이상 유효하지 않다. 개인정보 처리 이전에 데이터 분류, 처리 목적, 동의·보관·삭제, 접근권한, 접속기록, 위탁·국외 이전 여부를 별도 승인해야 한다. 대한민국 개인정보 보호법 시행령은 개인정보처리자에게 접근권한 제한 등을 포함한 안전성 확보 조치를 요구한다. 이는 법률 자문이 아니며 실제 출시 전 전문 검토가 필요하다. [국가법령정보센터 — 개인정보 보호법 시행령 제30조](https://www.law.go.kr/LSW/lsLawLinkInfo.do?chrClsCd=010202&lsJoLnkSeq=900079401)

## Reliability and Scale Feasibility

현재 부하 목표는 동시 사용자 10-500 범위를 설계 기준으로 삼고 그 이상은 확장 조건으로 검증하는 것이다. 최소 신뢰성 후보는 단일 리전 내 장애 격리, 자동 재시작, 백업이며, 고가용성·RTO/RPO·복구 시험은 위험과 학습 가치로 평가한다. 멀티리전 액티브-액티브는 자동 채택하지 않는다.

AWS Well-Architected의 운영 우수성·보안·신뢰성·성능 효율·비용 최적화·지속 가능성 여섯 관점을 모든 후보 평가에 적용한다. [AWS Well-Architected Migration Lens](https://docs.aws.amazon.com/wellarchitected/latest/migration-lens/well-architected-framework-pillars.html)

## Schedule Feasibility

4-8주 전체 완료는 **수용된 목표이지만 아직 검증되지 않은 제약**이다.

가능성을 높이는 전제:

- 제품 기능 동결과 UI/UX 기준선 고정
- 네 워크로드를 병렬 분석할 수 있는 4인의 실제 가용성
- 리팩터링과 마이그레이션을 서비스별로 단계화
- 외부 공급자 교체는 POC 통과 항목만 수행
- EKS 제외
- 자동화 테스트와 IaC를 작업의 일부로 함께 작성

일정 실패 신호:

- 핵심 사용자 흐름을 재현할 수 없음
- 테스트 기준선이 현재 동작을 고정하지 못함
- 실시간·음성·데이터 이전 POC 중 둘 이상이 실패
- 단일 파일·모듈의 결합도가 단계적 변경을 막음
- 4인 역할과 병렬 작업 경계가 확정되지 않음

이 중 하나라도 발생하면 전체 범위나 품질을 몰래 줄이지 않고 일정 재승인 게이트를 연다.

## Go / No-Go Conditions

### GO

- EKS를 제외한 후보로 기능·운영 요구를 충족할 수 있음
- 합성 데이터 정책과 기본 보안 통제를 적용할 수 있음
- 기능 기준선과 되돌릴 수 있는 서비스별 이전 전략을 만들 수 있음
- 4인 팀의 운영 인수 계획이 각 채택 후보에 포함됨

### NO-GO 또는 재승인

- 기능 보존 기준선을 만들 수 없음
- 실제 개인정보가 들어오지만 개인정보 보호 범위를 확장하지 않음
- AWS 후보가 음성·실시간·인증 핵심 기능 동등성을 충족하지 못하는데도 교체를 강행
- 단일 개인 계정으로 실제 프로덕션이라고 주장하면서 격리·감사 한계를 숨김
- Reverse Engineering 결과가 4-8주 전체 완료와 양립하지 않는데 일정·품질 재승인을 거부

## Deferred Decisions

- 최종 AWS 계정·환경 구조
- 웹·API·실시간·배치의 구체적인 실행 서비스
- PostgreSQL 및 인증 공급자의 유지·교체
- Gemini·OpenAI·Google 음성·LiveKit의 AWS 대체 여부
- IaC 도구와 배포 전략
- 정확한 SLO, RTO, RPO, 보존 기간, 월 비용

이 결정들은 Reverse Engineering, Scope Definition, Application Design, NFR, Infrastructure Design에서 증거와 승인 게이트를 거쳐 확정한다.

## Official References

- [AWS — Choosing an AWS container service](https://docs.aws.amazon.com/decision-guides/latest/containers-on-aws-how-to-choose/choosing-aws-container-service.html)
- [AWS — App Runner availability change](https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html)
- [AWS — Well-Architected Migration Lens](https://docs.aws.amazon.com/wellarchitected/latest/migration-lens/well-architected-framework-pillars.html)
- [AWS — Multi-account strategy principles](https://docs.aws.amazon.com/whitepapers/latest/organizing-your-aws-environment/design-principles-for-your-multi-account-strategy.html)
- [AWS — Cognito user pools](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools.html)
- [AWS — Amazon Transcribe streaming](https://docs.aws.amazon.com/transcribe/latest/dg/streaming.html)
- [AWS — API Gateway WebSocket APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-websocket-api-overview.html)
- [AWS — Choosing an AWS database service, document history](https://docs.aws.amazon.com/decision-guides/latest/databases-on-aws-how-to-choose/document-revisions.html)
- [국가법령정보센터 — 개인정보 보호법 시행령 제30조](https://www.law.go.kr/LSW/lsLawLinkInfo.do?chrClsCd=010202&lsJoLnkSeq=900079401)
