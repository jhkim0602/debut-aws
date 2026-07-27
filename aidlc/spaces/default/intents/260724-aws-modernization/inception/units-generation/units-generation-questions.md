# Units Generation 질문지

## 1. 목적

Application Design에서 확정한 8개 개발 유닛(U1~U8)을 Construction에서
병렬 구현 가능한 독립 작업 단위(Unit of Work)로 분해한다. 이 질문지는
분해 전략, 단위 크기, 의존성 허용 범위와 계약 통합 방식을 확정한다.

NOTE: 구현 순서(value-first, risk-first, walking-skeleton-first)는
이 단계에서 결정하지 않는다. 순서는 Delivery Planning(2.8)이 이 DAG를
입력으로 사용해 Bolt sequence를 확정한다.

## Q1. Unit of Work 분해 전략

Application Design의 8개 유닛(U1 web-shell, U2 platform-domains,
U3 workspace-collaboration, U4 interview-runtime, U5 ai-jobs,
U6 content-ingestion, U7 data-contracts, U8 delivery-platform)을
어떤 기준으로 Unit of Work으로 분해할까요?

- A. **권장 — 유닛 내부 도메인 모듈별 분해**:
  U2는 identity, career-profile, resume-document,
  cover-letter-authoring, portfolio-publishing,
  job-application-tracking, community, job-control 등 내부 모듈을
  각각 독립 Unit of Work으로 분해한다. U1은 feature domain별, U4/U5는
  capability별, U7/U8은 계약·파이프라인 영역별로 분해한다. 각 Unit of
  Work은 독립 검증 가능한 public contract와 test fixture를 가진다.
- B. **유닛 = Unit of Work 1:1**:
  8개 유닛을 그대로 8개 Unit of Work으로 사용한다. 크기가 크지만
  의존성이 단순해진다.
- C. **스토리 단위 분해**:
  18개 US/EN 스토리를 각각 Unit of Work으로 두고 스토리별 수직
  슬라이스를 구현한다. 스토리가 여러 유닛을 가로지르면 한 Unit of
  Work 안에서 여러 유닛 코드를 터치한다.
- X. Other (please specify)

[Answer]: A. 권장안 채택 — 유닛 내부 도메인 모듈별 분해

## Q2. Unit of Work 크기(granularity) 기준

각 Unit of Work의 목표 크기를 어느 정도로 할까요?

- A. **권장 — 1~5일 독립 검증 가능 단위**:
  각 Unit이 public interface, 내부 구현, 독립 test fixture를 갖고
  1~5일 안에 검증 가능해야 한다. 더 큰 모듈은 sub-unit으로 분해하고,
  1일 미만이면 인접 unit과 합친다.
- B. **1~3일 엄격 기준**:
  모든 Unit을 3일 이내로 제한한다. 세분화되지만 의존 edge가 많아진다.
- C. **주 단위 큰 배치**:
  5~10일 단위로 묶어 의존 edge를 줄이지만 병렬 개발 기회가 줄어든다.
- X. Other (please specify)

[Answer]: A. 권장안 채택 — 1~5일 독립 검증 가능 단위

## Q3. 의존성 관리 방식

Unit of Work 간 의존 edge를 어떻게 다룰까요?

- A. **권장 — strict topological + 계약 선행**:
  U7 data-contracts의 해당 schema/type이 먼저 생성되면 소비자 Unit은
  병렬 진행 가능하다. compile dependency는 U7→나머지, runtime
  dependency는 versioned mock/stub으로 격리해서 병렬 개발을 허용한다.
- B. **완전 직렬화**:
  DAG상 선행 Unit이 완료된 후에만 후속 Unit을 시작한다. 안전하지만
  병렬 기회가 거의 없다.
- C. **자유 병렬 + 통합 sprint**:
  각 Unit을 독립 개발하고 주기적 통합에서 계약 충돌을 해결한다.
  빠르지만 후반 통합 위험이 크다.
- X. Other (please specify)

[Answer]: C. 자유 병렬 + 주기적 통합 — 각 Unit을 독립 개발하고 주기적 통합에서 계약 충돌 해결

## Q4. Unit of Work의 kind 분류

각 Unit of Work에 `kind`를 부여해 Construction에서 어떤 설계 산출물을
요구할지 구분합니다. 적용 기준을 확인합니다.

- A. **권장 — stage prose 기준 5종 사용**:
  `service` (배포 실행 단위), `spec` (계약·schema, 런타임 없음),
  `ui` (프론트 surface), `packaging` (빌드·배포 아티팩트),
  `library` (재사용 코드, standalone 런타임 없음). U7은 `spec`,
  U8은 `packaging`, U6은 `library`, U1의 feature는 `ui`, U2~U5의
  도메인 모듈은 `service` 또는 `library`.
- B. **단순화 3종**:
  `service`, `spec`, `ui`만 사용하고 나머지는 `service`로 통합.
- X. Other (please specify)

[Answer]: A. 권장안 채택 — stage prose 기준 5종 kind 사용

## Q5. U2 platform-domains 내부 모듈 분해 범위

U2는 현재 10+ 내부 모듈을 가진 modular monolith입니다. Unit of Work
분해 시 어디까지 독립 단위로 할까요?

- A. **권장 — 핵심 도메인만 독립 Unit, 나머지는 통합 Unit**:
  resume-document, cover-letter-authoring, portfolio-publishing,
  job-application-tracking, job-control은 각각 독립 Unit of Work.
  identity, career-profile, community, notification, content-catalog은
  하나의 `platform-core` Unit으로 묶는다.
- B. **모든 모듈 독립**:
  10개+ 모듈 전부 독립 Unit of Work으로 분해.
- C. **U2 전체를 하나의 큰 Unit**:
  내부 모듈은 Unit of Work 경계가 아닌 구현 세부로 취급.
- X. Other (please specify)

[Answer]: A. 권장안 채택 — 핵심 도메인(resume, cover-letter, portfolio, job-posting, job-control)만 독립 UoW, 나머지는 platform-core 통합
