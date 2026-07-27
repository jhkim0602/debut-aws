# AWS Debut As-Is UI Parity Wireframes

## Upstream Contract

이 문서는 승인된 `intent-statement.md`의 “현재 실행 가능한 UI/UX와 기능 보존”, `scope-document.md`의 Immutable Outcome Contract와 5개 가치 흐름, `intent-backlog.md`의 MOD-002·MOD-003·MOD-034를 화면 구조 계약으로 변환한다.

여기서 wireframe은 새로운 디자인 시안이 아니다. 현재 `web/app` 라우트와 공통 레이아웃에서 확인한 화면 구조를 저해상도로 기록하여 Reverse Engineering의 실제 스크린샷·시각 회귀 기준선이 빠뜨리지 않아야 할 영역을 명시한다.

- 상세 기준 화면: 1440px 데스크톱
- 반응형 기준: Reverse Engineering에서 실제 CSS 분기점을 조사하고 제품 코드 변경 전에 모바일·태블릿 크기를 추가 승인
- 데이터: 합성 fixture만 사용
- 변경 금지: 카피, 브랜딩, 레이아웃, 상호작용 결과를 승인 없이 변경하지 않음
- 허용 개선: 렌더링 결과를 바꾸지 않는 의미 구조, 키보드·포커스, 스크린리더 개선

## Evidence Boundary

2026-07-24 현재 정적 조사에서 `web/app` 아래 비-API `page.tsx` 62개와 API `route.ts` 124개가 확인됐다. 이 단계는 화면 구조만 다루며, 모든 라우트의 실제 실행 가능성·운영 의도·데이터 의존성은 Reverse Engineering에서 검증한다.

| 분류 | 현재 확인된 근거 | 이 단계의 처리 |
|---|---|---|
| 공통 셸 | `GlobalHeader`, `GlobalMobileNav`, `Footer`, 알림, 사용자 메뉴, 도우미 채팅 | 화면 계약에 포함 |
| 공개 진입 | `/`, `/landing-v2`, `/login`, 약관·개인정보 | 구조와 진입 흐름 기록 |
| 콘텐츠·커뮤니티 | `/insights/*`, `/community/*` | 목록·상세·작성·편집 archetype 기록 |
| 커리어 | `/career/*`, 공개 프로필·포트폴리오 | 관리형 화면과 standalone 화면 기록 |
| AI 면접 | `/interview/*` | 선택·설정·실시간 방·결과·분석 기록 |
| 협업 | `/workspace`, `/workspace/[id]` | 인증·목록·실시간 작업 공간 기록 |
| 판정 보류 | `/admin`, `/interview/parser-test`, `/resume`, `/tier-system`, 중복 redirect/alias | Reverse Engineering에서 운영/테스트/실험/레거시 판정 |
| 해석 필요 | 코드에서 `/auth/login`, `/auth/signup`을 참조하지만 대응 `page.tsx` 미발견 | 자동 수정 금지, 의도/결함 판정 항목 |

증거 표식은 다음과 같다.

- `OBSERVED` — 현재 source에서 직접 확인한 구조·경로·redirect
- `UNVERIFIED` — Q4가 기준선 캡처를 요구하지만 현행 동작은 실행 검증 전
- `ACCESSIBILITY TARGET` — 시각 결과를 유지하면서 적용할 승인된 WCAG 2.2 AA 방향
- `CHANGE-APPROVAL REQUIRED` — 현행과 다르면 자동 수정하지 않고 별도 승인

## Screen Contract 1: Global Application Shell

적용: `/p/*` standalone 화면을 제외한 기본 라우트.

```text
+----------------------------------------------------------------------------+
| Debut       Insights Community Workspace Career Interview     Alerts User  |
+----------------------------------------------------------------------------+
|                                                                            |
|                           ROUTE CONTENT                                    |
|                                                                            |
|                                                                            |
|                                                                            |
+----------------------------------------------------------------------------+
| Debut          Primary links                         Copyright             |
+----------------------------------------------------------------------------+
```

- `OBSERVED` — `GlobalHeader`는 고정 높이 56px, 로고·5개 대메뉴·알림·사용자 메뉴를 정의한다.
- `OBSERVED` — Insights, Community, Interview에는 hover 하위 메뉴가 있다.
- `OBSERVED` — 모바일은 별도의 하단 고정 내비게이션을 사용하며, 현재 Career가 없고 영문 레이블을 사용한다. 이는 개선 제안이 아니다.
- `OBSERVED` — `GlobalHeader`와 `GlobalMobileNav`는 `/p/*`에서 렌더링을 중단한다.
- `ACCESSIBILITY TARGET` — 페이지별 `h1`은 `main` 내부 하나를 기준으로 하고 `header`, `nav`, `main`, `footer` landmark를 유지한다. 키보드 최초 진입점은 로고 또는 skip-link 후보이며, 실제 skip-link 존재 여부는 Reverse Engineering에서 확인한다.

## Screen Contract 2: Landing and Authentication Entry

적용: `/`, `/landing-v2`, `/login`, 전역 인증 모달.

```text
+----------------------------------------------------------------------------+
| GLOBAL HEADER                                                              |
+----------------------------------------------------------------------------+
|                                                                            |
|                     Developer career headline                              |
|                     Supporting statement                                   |
|                 [ Start ]       [ Explore ]                                |
|                                                                            |
+----------------------------------------------------------------------------+
|                         Five service cards                                 |
|  Insights     Community     Workspace      Career       Interview          |
+----------------------------------------------------------------------------+
|                         Additional landing sections                        |
+----------------------------------------------------------------------------+
| FOOTER                                                                     |
+----------------------------------------------------------------------------+
```

인증 가드 화면:

```text
+------------------------------------------+
| Login required                           |
| Sign in to continue                      |
|                                          |
| [ Open login ]                           |
|                                          |
|         AUTH MODAL WHEN OPEN             |
+------------------------------------------+
```

- 비로그인 CTA는 코드상 `/auth/signup`을 참조하고, 보호 라우트는 주로 `/login?next=...`를 사용한다.
- `/login`은 인증 모달을 자동으로 열고 성공 시 `next`로, 닫으면 홈으로 이동한다.
- 경로 불일치는 이번 단계에서 고치지 않고 실제 동작과 사용자 의도를 기준으로 분류한다.
- 상태 계약: 비로그인, 인증 진행, 인증 성공, 닫기, 인증 오류, 잘못된 `next`, 세션 만료.
- `ACCESSIBILITY TARGET` — landing은 `h1` 1개와 순차적 `h2`, `header/main/footer` landmark를 사용한다. 로그인 모달은 열릴 때 포커스를 내부로 이동·가두고 닫힐 때 호출 요소로 반환하며 Esc 동작과 오류 공지를 검증한다.

## Screen Contract 3: Section Landing and Content Discovery

적용: `/insights`, `/insights/tech-blog`, `/insights/activities`, `/insights/activities/[id]`.

```text
+----------------------------------------------------------------------------+
| GLOBAL HEADER                                                              |
+----------------------------------------------------------------------------+
| Section title and description                                              |
+----------------------------------------------------------------------------+
| Filter or category controls                                                |
+----------------------------------------------------------------------------+
| [ Content card ] [ Content card ] [ Content card ]                         |
| [ Content card ] [ Content card ] [ Content card ]                         |
|                                                                            |
| Empty or error state occupies this same content region                     |
+----------------------------------------------------------------------------+
| FOOTER                                                                     |
+----------------------------------------------------------------------------+
```

- `/insights`는 기술 블로그와 대외활동으로 진입하는 섹션 랜딩이다.
- 목록은 필터·카테고리와 카드 그리드를, 상세는 본문·메타데이터·관련 이동을 보존한다.
- 상태 계약: 정상 목록, 로딩, 빈 결과, 수집/조회 오류, 상세 없음, 외부 링크 실패.
- `ACCESSIBILITY TARGET` — 섹션명은 `h1`, 카드 제목은 `h2` 또는 `h3`로 일관되게 배치하고 `main`과 목록 landmark를 제공한다. 키보드 진입은 필터에서 결과 목록으로 자연스럽게 이어져야 한다.

## Screen Contract 4: Community List, Detail, and Editing

적용: `/community/board/*`, `/community/squad/*`.

```text
+----------------------------------------------------------------------------+
| GLOBAL HEADER                                                              |
+----------------------------------------------------------------------------+
| Community title                                       [ Write ]            |
| [ Board tab ] [ Squad tab ]                                                |
+------------------------------------------------------+---------------------+
| Main list or detail                                  | Sidebar desktop     |
|                                                      |                     |
| [ Row or card ]                                      | Supporting content  |
| [ Row or card ]                                      |                     |
| [ Row or card ]                                      |                     |
+------------------------------------------------------+---------------------+
| FOOTER                                                                     |
+----------------------------------------------------------------------------+
```

- `/community`는 `/community/board`로 redirect한다.
- 게시판과 팀 찾기는 목록, 필터, 상세, 작성, 편집 흐름을 공유한다.
- 팀 상세는 desktop sidebar를 숨기는 별도 폭 계약이 있고 프로필·활동·워크스페이스 딥링크가 존재한다.
- 상태 계약: 공개 목록, 빈 목록, 조회 오류, 로그인 필요, 작성 권한 없음, 존재하지 않는 글/팀, 수정 권한 없음.
- `ACCESSIBILITY TARGET` — `h1`은 Community, 현재 탭 또는 상세 제목은 후속 heading으로 둔다. 탭은 이름 있는 `nav`, 주 콘텐츠는 `main`, desktop sidebar는 `aside`를 사용하고 키보드 순서는 시각 순서를 따른다.

## Screen Contract 5: Authenticated Career Management

적용: `/career/*`.

```text
+----------------------------------------------------------------------------+
| GLOBAL HEADER                                                              |
+----------------------------------------------------------------------------+
| Left career nav  |                  Main management area                   |
|                  |                                                         |
| Projects         |  Page title                              [ Primary ]    |
| Experience       |  Description                                            |
| Cover letters    |                                                         |
| Portfolios       |  [ Record card ] [ Record card ]                        |
| Resumes          |  [ Record card ] [ Record card ]                        |
| Job postings     |                                                         |
|                  |  Empty loading error states share this region           |
+------------------+---------------------------------------------------------+
| FOOTER                                                                     |
+----------------------------------------------------------------------------+
```

- `/career`는 `/career/projects`로 redirect한다.
- 데스크톱은 왼쪽 고정형 메뉴와 균형 spacer, 작은 화면은 상단 가로 탭을 사용한다.
- 프로젝트·경력·자소서·포트폴리오·이력서·채용공고 관리와 생성·편집·인쇄·showcase wizard 딥링크를 보존한다.
- 상태 계약: 인증 redirect, 목록, 빈 목록, 생성/편집, 저장 중, 검증 오류, 저장 실패, 삭제 확인, 인쇄/공개 미리보기.
- `ACCESSIBILITY TARGET` — 관리 페이지 이름은 `h1`, 카드/양식 구역은 `h2` 이하를 사용한다. `nav/main/footer` landmark와 활성 메뉴 상태를 제공하고, 가로 탭은 키보드로 스크롤·선택 가능해야 한다.

## Screen Contract 6: Interview Mode and Setup

적용: `/interview`, posting/role/training setup, `/interview/pre-qna`.

```text
+----------------------------------------------------------------------------+
| GLOBAL HEADER                                                              |
+----------------------------------------------------------------------------+
| Interview training hub                                                     |
| Choose a mode                                                              |
+------------------------+------------------------+--------------------------+
| Job posting mode       | Role mode              | Portfolio defense        |
| Image                  | Image                  | Image                    |
| Description            | Description            | Description              |
| [ Start ]              | [ Select role ]        | [ Setup ]                |
+------------------------+------------------------+--------------------------+
| Readiness and report guide                                                 |
+----------------------------------------------------------------------------+
| FOOTER                                                                     |
+----------------------------------------------------------------------------+
```

설정 archetype:

```text
+----------------------------------------------------------------------------+
| Back                     Setup title                       Step status     |
+----------------------------------------------------------------------------+
| Input source or selection                                                  |
| [ Resume ] [ Job posting ] [ Role ] [ Repository ]                         |
|                                                                            |
| Validation and readiness checks                                            |
|                                                     [ Start interview ]    |
+----------------------------------------------------------------------------+
```

- 면접 허브는 공고 기반, 직무 기반, 포트폴리오 디펜스의 세 진입을 제공한다.
- setup은 인증·입력·사전 확인 후 실시간 방으로 이동한다.
- 상태 계약: 인증 필요, 입력 없음, 분석 중, 분석 실패, 장치 권한 거부, 서버 연결 실패, 준비 완료.
- `ACCESSIBILITY TARGET` — 허브 제목은 `h1`, 모드 카드는 `h2`, 설정 단계 제목은 논리적 heading을 사용한다. 키보드 진입은 뒤로가기보다 주 제목/첫 입력을 우선하며 상태·오류는 programmatic announcement를 제공한다.

## Screen Contract 7: Live Interview Room

적용: `/interview/room`, `/interview/room/video`, `/interview/room/chat`, portfolio room.

```text
+----------------------------------------------------------------------------+
| Session status       Timer       Connection       [ End interview ]        |
+----------------------------------------------+-----------------------------+
|                                              |                             |
|              Camera or avatar                | Current question            |
|                                              | Transcript or chat          |
|                                              |                             |
+----------------------------------------------+-----------------------------+
| [ Mic ] [ Camera ] [ Repeat ] [ Next or Submit ]                           |
+----------------------------------------------------------------------------+
```

- `/interview/room`은 query에 따라 실제 room 경로로 redirect한다.
- 실시간 음성/영상·질문·transcript·채팅·종료/결과 이동을 하나의 세션 계약으로 본다.
- 상태 계약: 연결 중, 정상, 마이크/카메라 거부, 일시 중단, 재연결, 질문 생성 실패, 답변 제출 실패, 시간 종료, 사용자 종료, 결과 생성 대기.
- `ACCESSIBILITY TARGET` — 세션 제목은 `h1` 또는 명명된 main region, 질문은 별도 heading으로 제공한다. landmark는 `main`과 보조 transcript 영역을 사용하며 키보드 최초 진입점은 현재 질문 또는 주 제어 묶음이다. 연결 상태 변화는 스크린리더에 전달한다.

## Screen Contract 8: Interview Result and Analysis

적용: `/interview/result`, `/interview/analysis`, training portfolio report.

```text
+----------------------------------------------------------------------------+
| Result title              Session metadata            [ Practice again ]   |
+----------------------------------------------------------------------------+
| Summary score or profile                                                   |
+-------------------------------+--------------------------------------------+
| Axis or category navigation   | Selected analysis                          |
| 01 Problem approach           | Evidence and feedback                      |
| 02 Thinking range             | Recommended next action                    |
| 03 Decision                   | Related content                            |
| 04 Execution                  |                                            |
+-------------------------------+--------------------------------------------+
```

- 결과는 세션 식별자·모드에 따라 일반 결과 또는 portfolio report로 전환될 수 있다.
- 상태 계약: 결과 생성 중, 결과 완료, 세션 없음, 인증 필요, 부분 결과, 재시도, 분석 목록 없음.
- `ACCESSIBILITY TARGET` — 결과 제목은 `h1`, 지표·분석 구역은 `h2`/`h3`로 구성한다. 차트는 텍스트 대안을 제공하고 선택형 분석은 키보드와 명확한 현재 상태를 지원한다.

## Screen Contract 9: Realtime Workspace

적용: `/workspace`, `/workspace/[id]`.

```text
+----------------------------------------------------------------------------+
| GLOBAL HEADER                                                              |
+----------------------------------------------------------------------------+
| Workspace list                                                             |
| [ Project ] [ Project ] [ Create or join ]                                 |
+----------------------------------------------------------------------------+
```

상세 작업 공간:

```text
+----------------------------------------------------------------------------+
| Workspace name       Presence        Connection           [ Leave ]        |
+----------------------+--------------------------------+--------------------+
| Tool or room nav     | Collaborative canvas or doc    | Chat members       |
|                      |                                |                    |
| Whiteboard           |                                |                    |
| Document             |                                |                    |
| Voice                |                                |                    |
+----------------------+--------------------------------+--------------------+
| Sync status and recovery feedback                                          |
+----------------------------------------------------------------------------+
```

- `/workspace`와 하위 layout은 서버에서 인증을 확인한다.
- 상세는 presence, 문서/화이트보드, 채팅, 음성, 메타데이터와 연결 상태를 보존한다.
- 상태 계약: 인증 redirect, 목록/빈 목록/오류, workspace 없음, 참가 권한 없음, 연결 중, 정상 동기화, 일시 단절, 재연결, 충돌/복구, 음성 권한 오류.
- `ACCESSIBILITY TARGET` — workspace 이름은 `h1`, 도구 패널은 명명된 region을 사용한다. `nav/main/aside` landmark를 구분하고 키보드 진입점은 활성 도구 또는 현재 문서다. presence·sync 변화는 과도하지 않게 공지한다.

## Screen Contract 10: Public Profile and Standalone Portfolio

적용: `/my/[handle]`, `/my/[handle]/portfolio/[slug]`, `/p/[handle]/[slug]`.

```text
+----------------------------------------------------------------------------+
| Optional global shell                                                      |
+----------------------------------------------------------------------------+
| Profile or portfolio identity                                              |
| Headline and metadata                                                      |
+----------------------------------------------------------------------------+
| Project narrative                                                          |
| Evidence media                                                             |
| Skills decisions outcomes                                                  |
+----------------------------------------------------------------------------+
| Contact or related work                                                    |
+----------------------------------------------------------------------------+
```

- `/p/*` standalone은 전역 헤더·모바일 내비게이션을 숨긴다.
- `/my/*`는 프로필과 소유자/공개 맥락을 구분한다.
- 상태 계약: 공개, 비공개/권한 없음, 존재하지 않음, 미디어 실패, 빈 portfolio.
- `ACCESSIBILITY TARGET` — 사람 또는 포트폴리오 제목은 `h1`, 사례 구역은 순차적 `h2`/`h3`를 사용한다. standalone도 `main`과 필요한 `nav/footer` landmark를 독립적으로 제공하며 키보드 최초 진입점은 제목이다.

## Cross-Screen State Matrix

| 상태 | 적용 화면 | 증거 상태 | 기준선에서 관찰할 항목 |
|---|---|---|---|
| 정상 | 모든 운영 의도 화면 | `OBSERVED` route 존재, 실행은 route별 검증 | 주요 카피, 구조, 제어, 링크, focus order |
| 로딩 | 데이터·AI·실시간 화면 | `UNVERIFIED` Q4 캡처 범위 | 실제 skeleton/spinner, layout shift, 취소 동작 |
| 빈 데이터 | 목록·관리·분석 | `UNVERIFIED` Q4 캡처 범위 | 실제 empty copy, CTA, 권한 상태와의 구분 |
| 오류 | API·수집·저장·AI | `UNVERIFIED` Q4 캡처 범위 | 실제 메시지, 재시도, 입력 보존 여부 |
| 인증 | Career, Workspace, 일부 Interview/Community | 일부 `OBSERVED`, route별 `UNVERIFIED` | redirect/modal, `next` 복귀, 세션 만료 |
| 권한 | 편집·admin·private workspace | `UNVERIFIED` Q4 캡처 범위 | 실제 거부 표현과 정보 노출 여부 |
| 연결 끊김 | Interview, Workspace | `UNVERIFIED` Q4 캡처 범위 | 실제 상태 표시, 입력 보존, 재연결, 중복 여부 |
| partial | 결과·수집·협업 | `UNVERIFIED` 후속 fixture 후보 | 실제 부분 표시와 완전 실패의 구분 |

`UNVERIFIED` 결과가 기대와 달라도 즉시 새 동작을 구현하지 않는다. 사용자-visible 기능·카피·레이아웃 변경은 `CHANGE-APPROVAL REQUIRED`다.

## Route Classification Queue

다음 항목은 wireframe 승인으로 운영 라우트가 확정되는 것이 아니다. Reverse Engineering에서 실행·링크 도달성·사용자 의도를 조사해 `운영 유지 / 호환 alias / 내부 관리 / 테스트 / 실험 / 제거 대상 레거시 / 결함` 중 하나로 판정한다.

- `/admin`
- `/interview/parser-test`
- `/landing-v2`
- `/resume`
- `/tier-system`
- `/career/experiences`, `/career/experiences/new`
- `/career/portfolios/showcase`, showcase wizard/new/edit 계열
- `/my/me`, `/my/resumes`
- 대응 page가 보이지 않는 `/auth/login`, `/auth/signup` 참조

## Reverse Engineering Handoff

제품 코드 변경 전에 다음 순서로 실행 증거를 채운다.

1. 62개 page route의 build·접근·redirect·인증·데이터 의존성을 분류한다.
2. 운영 의도 라우트마다 1440px 정상 상태를 우선 캡처한다.
3. 실제 CSS·layout 분기점을 조사해 모바일·태블릿 후보를 제시하고 사용자 승인을 받는다.
4. 승인된 크기에서 정상·로딩·빈 데이터·오류·권한·실시간 복구 상태를 합성 fixture로 캡처한다.
5. 시각 snapshot과 핵심 상호작용 E2E를 MOD-002·MOD-003에 연결한다.
6. 판정 보류 라우트는 삭제 전에 도달성·참조·대체 경로·복구 기준을 증명한다.

## Review

**Verdict:** READY
**Reviewer:** aidlc-product-lead-agent
**Date:** 2026-07-24T11:11:49Z
**Iteration:** 2

### Findings

| # | Severity | Location | Finding | Recommendation |
|---|---|---|---|---|
| — | — | — | 차단 발견 없음. | — |

### Verification Evidence

| Check | Result | Machine-checkable evidence |
|---|---|---|
| 전체 라우트 추적성 | PASS | `user-flow.md`의 `R001`~`R062`는 62행이며 ID·route·source가 각각 62개로 유일하다. `rg --files web/app`에서 얻은 비-API `page.tsx` 62개와 source 집합 차이가 0이고, source에서 파생한 route 불일치도 0이다. |
| 행별 계약 필드 | PASS | 62행 모두 route, 가치 흐름, 화면 계약/판정 전 상태, shell, 진입·딥링크, 상태 약어, disposition 필드가 비어 있지 않으며 상태 약어는 허용 집합 `N,L,E,X,A,R`만 사용한다. |
| 근거 경계 | PASS | 흐름별 세부 동작은 `OBSERVED`, `UNVERIFIED`, `ACCESSIBILITY TARGET`, `CHANGE-APPROVAL REQUIRED`로 분리되며, 입력 보존·중복 방지·재연결·부분 복구는 현행 보장이 아닌 검증 항목과 변경 승인 조건으로 명시됐다. |
| ASCII 폭 | PASS | `wireframes.md`의 박스형 `text` 블록 13개 전부 블록 내 행 폭이 단일값이다: 12개는 78자, 인증 가드 블록은 44자다. |
| 단계 센서 | PASS | 수정 후 2026-07-24T07:47:27Z 감사 기록에서 `wireframes.md`와 `user-flow.md` 각각 `required-sections` 및 `upstream-coverage`가 `SENSOR_PASSED`다. |

### Summary

1차의 Critical 1건과 Major 2건이 모두 해소됐다. 전체 source-route 인벤토리, 근거 분류, ASCII 폭 및 수정 후 센서 기록을 재검증했으며 downstream 기준선 작업을 막는 모호성이나 미추적 항목이 없다.
