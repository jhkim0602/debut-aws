# AWS Debut Unit of Work ↔ Story Map

## 1. 목적과 입력

이 문서는 `stories.md`의 18개 스토리(US-01~11, EN-01~07)를 15개 Unit
of Work에 매핑한다. 모든 스토리가 최소 하나의 Unit에 할당되고, 모든
Unit이 최소 하나의 스토리에 연결된다.

입력은 `unit-of-work.md`, `unit-of-work-dependency.md`,
`requirements.md`, `stories.md`다.

## 2. Story → Unit 매핑

| Story | 구현 Unit(s) | 역할 설명 |
|---|---|---|
| US-01 로그인·프로필 워킹 스켈레톤 | platform-core, web-shell-core, data-contracts, delivery-platform | identity/auth, profile UI, schema, 최초 배포 경로 |
| US-02 프로필·경력 관리 | platform-core, web-features | career-profile CRUD, UI |
| US-03 이력서·자소서·포트폴리오·채용 | resume-document, cover-letter-authoring, portfolio-publishing, job-application-tracking, job-control, ai-jobs, web-features | 경력 준비 전 도메인 |
| US-04 커뮤니티·스쿼드 | platform-core, web-features | community/squad module, UI |
| US-05 알림 | platform-core, web-features | notification module, UI |
| US-06 기술 블로그 콘텐츠 | crawler-task, content-ingestion, platform-core, web-features | 수집·정규화·catalog·UI |
| US-07 개발 행사 콘텐츠 | crawler-task, content-ingestion, platform-core, web-features | 수집·정규화·catalog·UI |
| US-08 워크스페이스 채팅·presence | workspace-collaboration, web-features | Socket.IO gateway, UI |
| US-09 워크스페이스 문서·화이트보드 | workspace-collaboration, web-features | Hocuspocus/Yjs, UI |
| US-10 AI 면접 텍스트 | interview-runtime, job-control, ai-jobs, web-features | 면접 session, report, UI |
| US-11 AI 면접 음성 | interview-runtime, web-features | STT/TTS/realtime state machine, UI |
| EN-01 기준선 등록 | web-shell-core, web-features, delivery-platform | 시각 기준선·접근성·fixture |
| EN-02 고위험 POC | workspace-collaboration, interview-runtime, delivery-platform | Hocuspocus POC, Bedrock/Transcribe/Polly POC |
| EN-03 인증·권한 전환 | platform-core, data-contracts, delivery-platform | Cognito adapter, principal schema |
| EN-04 데이터 이행·검증 | data-contracts, platform-core, delivery-platform | migration, 합성 fixture, rollback |
| EN-05 CI/CD·AWS 기초 | delivery-platform, data-contracts | IaC, pipeline, OIDC/IAM |
| EN-06 관측·복구 | delivery-platform, platform-core, interview-runtime | observability, backup/restore |
| EN-07 레거시 종료 감사 | delivery-platform | 미처분 0건, 보관 태그, 증거 |

## 3. Unit → Story 매핑

| Unit of Work | 할당된 Stories | 핵심 가치 |
|---|---|---|
| data-contracts | US-01, EN-03, EN-04, EN-05 + 모든 Unit의 schema 기반 | 전체 계약 권한 |
| content-ingestion | US-06, US-07 | 안전한 콘텐츠 수집 코어 |
| platform-core | US-01, US-02, US-04, US-05, US-06, US-07, EN-03, EN-04, EN-06 | 인증·프로필·커뮤니티 인프라 |
| resume-document | US-03 | 이력서 aggregate |
| cover-letter-authoring | US-03 | 자소서 aggregate |
| portfolio-publishing | US-03 | 포트폴리오 aggregate |
| job-application-tracking | US-03 | 채용공고 aggregate |
| job-control | US-03, US-10 | 비동기 job 단일 소유 |
| workspace-collaboration | US-08, US-09, EN-02 | 실시간 협업 |
| interview-runtime | US-10, US-11, EN-02, EN-06 | 실시간 AI 면접 |
| ai-jobs | US-03, US-10 | 장시간 AI 작업 |
| web-shell-core | US-01, EN-01 | Next.js shell·adapter |
| web-features | US-02~US-11, EN-01 | 모든 feature UI |
| delivery-platform | US-01, EN-01, EN-02, EN-04, EN-05, EN-06, EN-07 | 빌드·배포·검증 |
| crawler-task | US-06, US-07 | 예약 콘텐츠 수집 |

## 4. Cross-cutting Concerns

여러 Unit에 걸치는 횡단 관심사:

| 관심사 | 관련 Units | 통합 방법 |
|---|---|---|
| 인증·Principal 정규화 | platform-core, workspace-collaboration, interview-runtime | data-contracts의 Principal schema + 각 Unit의 verifier adapter |
| Observability (trace/log/metric) | 모든 service Units | delivery-platform의 OTel bootstrap + 각 Unit의 instrumentation |
| Error catalog·stable code | 모든 Units | data-contracts의 error schema + 각 Unit의 typed error |
| AI provider adapter | platform-core(bounded), interview-runtime, ai-jobs | 각 Unit이 capability별 Bedrock adapter 소유 |
| 합성 fixture·seed | 모든 Units | data-contracts + delivery-platform의 testcontainers fixture |

## 5. Coverage 검증

- **모든 스토리 할당됨**: US-01~11 (11/11), EN-01~07 (7/7) = 18/18 ✓
- **모든 Unit에 스토리 있음**: 15/15 Unit 각각 최소 1개 스토리 ✓
- **US-03 세분화**: 5개 Unit(resume, cover-letter, portfolio, job-posting,
  job-control) + ai-jobs + web-features로 분해됨 ✓
- **Enabler 분배**: EN-01~07이 인프라·검증·전환 Unit에 적절 배분 ✓
