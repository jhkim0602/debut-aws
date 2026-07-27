> This file is maintained by the orchestrator during stage execution. Add observations at the gate ritual, not by editing here directly.

## Interpretations

- 2026-07-27T06:30:00Z — Application Design에서 8개 개발 유닛(U1~U8)과 5개 배포 단위(D1~D5)가 확정됐으므로, Units Generation은 이 boundary를 그대로 유지하면서 Construction-ready한 구현 단위(Bolt)로 분해한다. 유닛 boundary 자체를 다시 열지 않는다.

## Deviations

- 2026-07-27T06:45:00Z — 사용자가 Q3에서 C안(자유 병렬 + 통합)을 선택했으므로, stage prose의 strict topological 권장 대신 통합 sprint 기반 drift 수렴 방식을 채택함. DAG 자체는 유지하되 개발 시작 차단으로 사용하지 않음.

## Tradeoffs

- 2026-07-27T06:45:00Z — U2를 6개로 분해(core + 5 domains) vs 전체 독립(10+개): 핵심 도메인만 독립시켜 병렬 기회를 확보하면서도 통합 sprint의 충돌 범위를 관리 가능하게 유지함.
- 2026-07-27T06:45:00Z — crawler-task를 ai-jobs에서 분리: 실행 형태(one-shot vs long-polling), IAM role, 장애 격리가 다르므로 별도 UoW로 분리. 코어 library(content-ingestion)는 공유.

## Scope Changes

- 2026-07-27T09:00:00Z — 사용자 결정: 포트폴리오 슬라이드 포맷(canvas, PPTX, 7종 site renderer, `user_portfolios` legacy 시스템) 제거. Showcase 단일 형식만 유지. UoW-06 complexity S→M으로 상향(CDN 에셋 서빙, legacy migration 추가).
- 2026-07-27T09:00:00Z — 사용자 결정: GitHub 저장소 분석 및 portfolio defense 면접 기능 제거. `AnalyzePublicRepositoryRequest`, `RepositoryAnalysisJobHandler`, `PublicRepositoryAnalyzer` 제거. UoW-10(interview-runtime)에서 portfolio-defense session 책임 삭제.
- 2026-07-27T09:00:00Z — 정적 에셋 전략: tech logo SVG 90+, 배경, 샘플 이미지를 S3+CloudFront CDN으로 서빙. D1(Next.js)의 public/ 직접 서빙에서 분리.

## Open questions

- 2026-07-27T06:45:00Z — 통합 sprint 주기(1주? 2주?)와 drift 허용 기준은 Delivery Planning에서 확정해야 함.
- 2026-07-27T06:45:00Z — job-control의 queue 전 cancel state machine 상세(application-design reviewer Major finding)는 Functional Design에서 구체화.
- 2026-07-27T09:00:00Z — legacy `user_portfolios` 데이터의 showcase 형식으로의 이행 전략(자동 변환 vs 사용자 재생성)은 Functional Design에서 확정.
