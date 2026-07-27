# Approval & Handoff Questions

## Purpose

이 질문은 Ideation에서 이미 승인된 범위·위험·팀·목업을 반복하지 않고, Inception 착수에 필요한 마지막 실행 조건만 확정한다.

## Confirmed Inputs — Not Re-asked

- 현 UI/UX와 의도된 기능은 불변이며 전체 62개 source route를 Reverse Engineering에서 실행·운영 의도 기준으로 판정한다.
- 코드·아키텍처·CI/CD·AWS·운영 전 영역은 최종 Must이고, 일정 압박 시 기능·품질을 줄이기 전에 일정을 재승인한다.
- EKS는 현재 intent에서 제외하며 다시 채택 질문을 열지 않는다.
- 합성 데이터만 사용하고 실제 개인정보 유입 시 privacy gate를 연다.
- 현재 2인 core team은 주 84시간 planned capacity로 시작하고, 후발 2명은 합류·skill check·onboarding 전까지 capacity에서 제외한다.
- 하나의 stream-aligned team에서 고위험 작업은 pair/mob, 나머지는 solo + 교차 리뷰로 수행한다.
- Market Research는 생략했으며 build-vs-buy·AWS 공급자 판단은 Feasibility의 모델과 Application Design POC·ADR로 수행한다.
- 1440px 데스크톱 기준을 먼저 캡처하고 실제 반응형 분기점은 제품 코드 변경 전에 추가 승인한다.

## Q1. Inception과 후속 설계가 가정할 접근 권한 상태는 무엇입니까?

A. GitHub 관리자, AWS IAM·결제, 외부 AI·음성·실시간 공급자, 도메인·DNS/TLS 권한을 모두 지금 사용할 수 있음  
B. 소스·로컬 실행·GitHub는 지금 사용할 수 있고, AWS·외부 공급자·DNS 권한은 각 Infrastructure/POC/Deployment gate 전까지 확인 (권장)  
C. 권한 상태가 불명확하거나 소스·로컬만 가능하므로 Reverse Engineering에서 접근 인벤토리를 만들고 blocker를 재확인  
X. Other (please specify)

[Answer]: B. 코드·GitHub 우선 (Recommended)

## Q2. 현재 `CONDITIONAL GO`의 Critical/High 위험을 어떤 조건으로 수용합니까?

A. 기존 중단·재승인 조건을 유지해 수용: 기준선 실패, 실제 개인정보, UI/기능 변경 필요, 핵심 POC 실패, 4–8주 불가능 판정 시 즉시 gate 재개방 (권장)  
B. 일정 위험만 수용하고 기능 동등성·보안 위험은 Inception 전에 추가 완화  
C. 모든 Critical/High 위험을 Inception 전에 해소할 때까지 handoff 보류  
X. Other (please specify)

[Answer]: A. 기존 조건 유지 (Recommended)

## Q3. 비정기 인간 멘토·시니어 검토 창은 어떻게 운영합니까?

A. AWS 목표 아키텍처, 인증·데이터 rollback, 보안 위협 모델, 배포·복구의 4개 창을 관련 gate 전에 예약 요청 (권장)  
B. 고위험 결정이 실제로 발생할 때마다 비정기 요청하고 일정에는 반영하지 않음  
C. 이번 intent는 인간 멘토 없이 팀 교차 리뷰·분리 Codex reviewer·자동 증거로 진행  
X. Other (please specify)

[Answer]: A. 4개 창 예약 (Recommended)

## F1. Q1을 쉽게 말하면, 지금 어떤 계정까지 바로 쓸 수 있습니까?

A. GitHub·AWS·외부 AI/음성 계정·도메인 설정을 전부 지금 바로 쓸 수 있음  
B. 코드와 GitHub부터 시작할 수 있고, AWS·외부 서비스·도메인은 실제로 필요해질 때 확인 (권장)  
C. 지금은 코드만 볼 수 있고 GitHub나 AWS 권한부터 확인해야 함  
X. Other (please specify)

[Answer]: B. 코드·GitHub 우선 (Recommended)

## Consolidated Summary Confirmation

결정 요약:

1. 코드와 GitHub로 Reverse Engineering을 시작하고, AWS·외부 서비스·도메인 권한은 실제 관련 gate 전에 확인한다.
2. `CONDITIONAL GO`를 기존 중단·재승인 조건과 함께 수용한다.
3. 인간 멘토에게 AWS 아키텍처, 인증·데이터 rollback, 보안 위협 모델, 배포·복구의 4개 검토 창을 관련 gate 전에 요청한다.

A. Looks correct — 이 결정으로 initiative brief와 handoff 산출물 생성  
B. Request changes — 하나 이상의 결정을 수정  
X. Other (please specify)

[Answer]: Looks correct (Recommended)
