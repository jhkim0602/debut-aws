# AWS Debut As-Is User Flow Contract

## Upstream Contract

이 문서는 `intent-statement.md`의 기능·UI 보존 목표, `scope-document.md`의 사용자 여정별 수직 슬라이스와 단계적 전환 규칙, `intent-backlog.md`의 MOD-001~005 및 MOD-030~034를 현재 사용자 흐름의 동등성 계약으로 변환한다. 새로운 기능이나 사용자 여정을 제안하지 않으며, 불확실한 경로는 Reverse Engineering 판정 대상으로 남긴다.

## Information Architecture

```text
[ Public entry ]
      |
      +----> [ Home ]
      |          |
      |          +----> [ Insights ]
      |          +----> [ Community ]
      |          +----> [ Workspace ]
      |          +----> [ Career ]
      |          +----> [ Interview ]
      |
      +----> [ Public profile or portfolio ]
      |
      +----> [ Terms and privacy ]

[ Protected entry ]
      |
      +----> [ Login or auth modal ]
                   |
                   +----> [ Requested protected route ]
```

설명: 공개 진입은 홈과 standalone 공개 콘텐츠로 나뉜다. 보호 경로는 현재 `/login?next=...` 또는 인증 모달을 거쳐 원래 경로로 복귀한다. 코드가 참조하는 `/auth/login`·`/auth/signup`은 대응 페이지가 확인되지 않아 판정 대기다.

## Route-to-Journey Map

| 승인 가치 흐름 | 주요 시작점 | 대표 하위 경로 | 핵심 종료·회복 상태 |
|---|---|---|---|
| 접근·계정 | `/`, `/login`, 전역 사용자 메뉴 | `/my/me`, `/my/[handle]`, `/p/[handle]/[slug]` | 로그인 복귀, 공개 프로필, 로그아웃/세션 만료 |
| AI 면접 | `/interview` | posting/role/training setup, room, result, analysis | 결과·분석, 재연습, 연결 복구 |
| 협업 | `/workspace` | `/workspace/[id]`, community squad의 workspace 딥링크 | 동기화, 재연결, 권한 거부 |
| 콘텐츠 탐색 | `/insights`, `/community` | tech-blog, activities, board, squad | 상세 조회, 외부 링크, 작성/참여 |
| 공통 웹 경험 | 전역 header/footer/mobile nav | `/career/*`, 정책, 공개 포트폴리오, 공통 오류·로딩 | 목적 화면 도달, 안전한 오류/빈 상태 |

## Complete Route-to-Journey Inventory

Q6과 통합 답변에서 승인한 “전체 라우트-여정 매핑”이다. 행은 2026-07-24 정적 조사에서 확인된 비-API `page.tsx` 62개와 1:1로 대응한다.

상태 약어는 `N` 정상, `L` 로딩, `E` 빈 데이터, `X` 오류, `A` 인증·권한, `R` 실시간 연결 끊김·재연결이다. `PENDING`은 Q1의 B에 따라 Reverse Engineering에서 운영 의도·실행 가능성·제거 여부를 아직 판정해야 한다는 뜻이다. 화면 계약 `W1`~`W10`은 `wireframes.md`의 Screen Contract 번호다.

| ID | Route | Source page | 가치 흐름 | 화면 | Shell | 진입/딥링크 | 상태 | 판정 |
|---|---|---|---|---|---|---|---|---|
| R001 | `/admin` | `web/app/admin/page.tsx` | 공통 웹 | 판정 전 | Global | direct/internal | N,L,E,X,A | PENDING internal/admin |
| R002 | `/career/cover-letter-wizard` | `web/app/career/cover-letter-wizard/page.tsx` | 공통 웹 | W5 | Global+Career | cover-letter list | N,L,X,A | PENDING product |
| R003 | `/career/cover-letters` | `web/app/career/cover-letters/page.tsx` | 공통 웹 | W5 | Global+Career | career nav | N,L,E,X,A | PENDING product |
| R004 | `/career/experiences/new` | `web/app/career/experiences/new/page.tsx` | 공통 웹 | W5 | Global+Career | direct/legacy link | N,A | OBSERVED redirect; PENDING alias |
| R005 | `/career/experiences` | `web/app/career/experiences/page.tsx` | 공통 웹 | W5 | Global+Career | direct/legacy link | N,A | OBSERVED redirect; PENDING alias |
| R006 | `/career/job-postings/[id]` | `web/app/career/job-postings/[id]/page.tsx` | 공통 웹 | W5 | Global+Career | posting record | N,L,X,A | PENDING product |
| R007 | `/career/job-postings` | `web/app/career/job-postings/page.tsx` | 공통 웹 | W5 | Global+Career | career nav | N,L,E,X,A | PENDING product |
| R008 | `/career` | `web/app/career/page.tsx` | 공통 웹 | W5 | Global+Career | global nav | N | OBSERVED redirect; PENDING alias |
| R009 | `/career/portfolios/[id]/edit` | `web/app/career/portfolios/[id]/edit/page.tsx` | 공통 웹 | W5 | Global+Career | portfolio record | N,L,X,A | PENDING product |
| R010 | `/career/portfolios/[id]/print` | `web/app/career/portfolios/[id]/print/page.tsx` | 공통 웹 | W5/W10 | Global | portfolio record | N,L,X,A | PENDING product |
| R011 | `/career/portfolios` | `web/app/career/portfolios/page.tsx` | 공통 웹 | W5 | Global+Career | career nav | N,L,E,X,A | PENDING product |
| R012 | `/career/portfolios/showcase-wizard` | `web/app/career/portfolios/showcase-wizard/page.tsx` | 공통 웹 | W5 | Global+Career | showcase action | N,L,X,A | PENDING product |
| R013 | `/career/portfolios/showcase/[id]/edit` | `web/app/career/portfolios/showcase/[id]/edit/page.tsx` | 공통 웹 | W5 | Global+Career | showcase deep-link | N,A | OBSERVED redirect; PENDING alias |
| R014 | `/career/portfolios/showcase/new` | `web/app/career/portfolios/showcase/new/page.tsx` | 공통 웹 | W5 | Global+Career | portfolio action | N,L,X,A | OBSERVED redirect chain; PENDING product |
| R015 | `/career/portfolios/showcase` | `web/app/career/portfolios/showcase/page.tsx` | 공통 웹 | W5 | Global+Career | direct/legacy link | N | OBSERVED redirect; PENDING alias |
| R016 | `/career/projects/new` | `web/app/career/projects/new/page.tsx` | 공통 웹 | W5 | Global+Career | projects action | N,L,X,A | PENDING product |
| R017 | `/career/projects` | `web/app/career/projects/page.tsx` | 공통 웹 | W5 | Global+Career | career default/nav | N,L,E,X,A | PENDING product |
| R018 | `/career/resumes` | `web/app/career/resumes/page.tsx` | 공통 웹 | W5 | Global+Career | career nav | N,L,E,X,A | PENDING product |
| R019 | `/career/work-experience` | `web/app/career/work-experience/page.tsx` | 공통 웹 | W5 | Global+Career | career nav | N,L,E,X,A | PENDING product |
| R020 | `/community/board/[id]/edit` | `web/app/community/board/[id]/edit/page.tsx` | 콘텐츠 탐색 | W4 | Global+Community | board detail | N,L,X,A | PENDING product |
| R021 | `/community/board/[id]` | `web/app/community/board/[id]/page.tsx` | 콘텐츠 탐색 | W4 | Global+Community | board list/profile | N,L,X | PENDING product |
| R022 | `/community/board` | `web/app/community/board/page.tsx` | 콘텐츠 탐색 | W4 | Global+Community | global/subnav | N,L,E,X | PENDING product |
| R023 | `/community/board/write` | `web/app/community/board/write/page.tsx` | 콘텐츠 탐색 | W4 | Global+Community | board action | N,L,X,A | PENDING product |
| R024 | `/community` | `web/app/community/page.tsx` | 콘텐츠 탐색 | W4 | Global+Community | global nav | N | OBSERVED redirect; PENDING alias |
| R025 | `/community/squad/[id]/edit` | `web/app/community/squad/[id]/edit/page.tsx` | 콘텐츠 탐색/협업 | W4 | Global+Community | squad detail | N,L,X,A | PENDING product |
| R026 | `/community/squad/[id]` | `web/app/community/squad/[id]/page.tsx` | 콘텐츠 탐색/협업 | W4 | Global+Community | squad list/activity/profile | N,L,X,A | PENDING product |
| R027 | `/community/squad` | `web/app/community/squad/page.tsx` | 콘텐츠 탐색/협업 | W4 | Global+Community | global/subnav/activity | N,L,E,X | PENDING product |
| R028 | `/community/squad/write` | `web/app/community/squad/write/page.tsx` | 콘텐츠 탐색/협업 | W4 | Global+Community | squad action/activity | N,L,X,A | PENDING product |
| R029 | `/insights/activities/[id]` | `web/app/insights/activities/[id]/page.tsx` | 콘텐츠 탐색 | W3 | Global+Insights | activities list/squad | N,L,X | PENDING product |
| R030 | `/insights/activities` | `web/app/insights/activities/page.tsx` | 콘텐츠 탐색 | W3 | Global+Insights | global/subnav/mobile | N,L,E,X | PENDING product |
| R031 | `/insights` | `web/app/insights/page.tsx` | 콘텐츠 탐색 | W3 | Global+Insights | mobile/deep-link | N | PENDING landing |
| R032 | `/insights/tech-blog` | `web/app/insights/tech-blog/page.tsx` | 콘텐츠 탐색 | W3 | Global+Insights | global/subnav/home | N,L,E,X | PENDING product |
| R033 | `/interview/analysis` | `web/app/interview/analysis/page.tsx` | AI 면접 | W8 | Global | interview subnav/result | N,L,E,X,A | PENDING product |
| R034 | `/interview` | `web/app/interview/page.tsx` | AI 면접 | W6 | Global | global/mobile/home | N,L,X | PENDING product |
| R035 | `/interview/parser-test` | `web/app/interview/parser-test/page.tsx` | AI 면접 | 판정 전 | Global | direct/internal | N,L,X | PENDING test/experimental |
| R036 | `/interview/posting/setup` | `web/app/interview/posting/setup/page.tsx` | AI 면접 | W6 | Global | interview mode card | N,L,X,A | PENDING product |
| R037 | `/interview/pre-qna` | `web/app/interview/pre-qna/page.tsx` | AI 면접 | W6 | Global | setup/deep-link | N,L,X,A | PENDING product |
| R038 | `/interview/result` | `web/app/interview/result/page.tsx` | AI 면접 | W8 | Global | live room/session link | N,L,E,X,A | PENDING product |
| R039 | `/interview/role/setup` | `web/app/interview/role/setup/page.tsx` | AI 면접 | W6 | Global | interview mode card | N,L,X,A | PENDING product |
| R040 | `/interview/room/chat` | `web/app/interview/room/chat/page.tsx` | AI 면접 | W7 | Global | room redirect/setup | N,L,X,A,R | PENDING product |
| R041 | `/interview/room` | `web/app/interview/room/page.tsx` | AI 면접 | W7 | Global | setup/deep-link | N | OBSERVED redirect; PENDING alias |
| R042 | `/interview/room/video` | `web/app/interview/room/video/page.tsx` | AI 면접 | W7 | Global | room redirect/setup | N,L,X,A,R | PENDING product |
| R043 | `/interview/setup` | `web/app/interview/setup/page.tsx` | AI 면접 | W6 | Global | interview/deep-link | N,L,X,A | PENDING legacy/product |
| R044 | `/interview/training` | `web/app/interview/training/page.tsx` | AI 면접 | W6/W8 | Global | interview subnav | N,L,E,X,A | PENDING product |
| R045 | `/interview/training/portfolio` | `web/app/interview/training/portfolio/page.tsx` | AI 면접 | W6 | Global | training/deep-link | N | OBSERVED redirect; PENDING alias |
| R046 | `/interview/training/portfolio/report` | `web/app/interview/training/portfolio/report/page.tsx` | AI 면접 | W8 | Global | training session/result | N,L,E,X,A | PENDING product |
| R047 | `/interview/training/portfolio/room` | `web/app/interview/training/portfolio/room/page.tsx` | AI 면접 | W7 | Global | training setup | N | OBSERVED redirect; PENDING alias |
| R048 | `/interview/training/setup` | `web/app/interview/training/setup/page.tsx` | AI 면접 | W6 | Global | interview/training | N,L,X,A | PENDING product |
| R049 | `/landing-v2` | `web/app/landing-v2/page.tsx` | 공통 웹 | W2 | Global | direct/legacy link | N | OBSERVED home alias; PENDING alias |
| R050 | `/login` | `web/app/login/page.tsx` | 접근·계정 | W2 | Global | auth guard/direct | N,L,X,A | PENDING product |
| R051 | `/my/[handle]` | `web/app/my/[handle]/page.tsx` | 접근·계정/공통 웹 | W10 | Global | user/profile links | N,L,E,X,A | PENDING product |
| R052 | `/my/[handle]/portfolio/[slug]` | `web/app/my/[handle]/portfolio/[slug]/page.tsx` | 접근·계정/공통 웹 | W10 | Global | profile deep-link | N,L,X,A | PENDING product |
| R053 | `/my/me` | `web/app/my/me/page.tsx` | 접근·계정 | W10 | Global | user menu/direct | N,A | OBSERVED redirect; PENDING alias |
| R054 | `/my/resumes` | `web/app/my/resumes/page.tsx` | 접근·계정/공통 웹 | W5 | Global | direct/profile | N,L,E,X,A | PENDING product/legacy |
| R055 | `/p/[handle]/[slug]` | `web/app/p/[handle]/[slug]/page.tsx` | 공통 웹 | W10 | Standalone | public deep-link | N,L,E,X | PENDING product |
| R056 | `/` | `web/app/page.tsx` | 공통 웹 | W2 | Global | root | N,L,X,A | PENDING product |
| R057 | `/privacy` | `web/app/privacy/page.tsx` | 공통 웹 | W2 | Global | footer/direct | N,X | PENDING policy |
| R058 | `/resume` | `web/app/resume/page.tsx` | 공통 웹 | 판정 전 | Global | direct/legacy link | N,L,X,A | PENDING legacy/product |
| R059 | `/terms` | `web/app/terms/page.tsx` | 공통 웹 | W2 | Global | footer/direct | N,X | PENDING policy |
| R060 | `/tier-system` | `web/app/tier-system/page.tsx` | 공통 웹 | 판정 전 | Global | direct/internal | N,L,X | PENDING experimental/product |
| R061 | `/workspace/[id]` | `web/app/workspace/[id]/page.tsx` | 협업 | W9 | Global+Presence | workspace/squad deep-link | N,L,E,X,A,R | PENDING product |
| R062 | `/workspace` | `web/app/workspace/page.tsx` | 협업 | W9 | Global+Presence | global/mobile/squad | N,L,E,X,A | PENDING product |

검증 합계: `R001`~`R062` = 62행 = 정적 조사된 비-API `page.tsx` 62개. `/auth/login`과 `/auth/signup`은 source page가 없으므로 이 표의 행이 아니며 별도 broken-reference 조사 항목이다.

## Evidence Labels

세부 흐름은 다음 네 표식으로 현행 사실과 후속 목표를 구분한다.

- `OBSERVED` — 현재 소스에서 직접 확인한 경로·redirect·조건
- `UNVERIFIED` — 승인된 상태 범위에는 필요하지만 현행 동작 여부는 Reverse Engineering에서 실행 검증해야 함
- `ACCESSIBILITY TARGET` — 시각 결과를 유지하면서 WCAG 2.2 AA 방향으로 적용할 승인된 개선 목표
- `CHANGE-APPROVAL REQUIRED` — 현행과 다르면 자동 수정하지 않고 UI/기능 변경 승인을 다시 받아야 함

## Flow 1: Access and Account

```text
[ Visit public route ]
          |
          v
[ Browse public content ] ----------------------> [ Leave or deep link ]
          |
          v
[ Select protected action ]
          |
          v
[ Session exists? ] ---- yes ----> [ Open requested route ]
          |
          no
          v
[ Login page or auth modal ]
          |
          +---- success ----> [ Restore next route ]
          |
          +---- close ------> [ Home ]
          |
          +---- failure ----> [ Keep context and show retry ]
```

근거 상태:

- `OBSERVED` — `web/app/login/page.tsx`는 `next`가 `/`로 시작하는지 검사하고, 로그인 성공 시 `next`로, 모달을 인증 없이 닫으면 `/`로 이동한다.
- `OBSERVED` — Workspace와 Career 일부 source page는 `/login?next=...` redirect를 사용한다.
- `UNVERIFIED` — 세션 만료·권한 부족·인증 오류가 빈 화면이나 redirect loop 없이 회복되는지는 실행 검증이 필요하다.
- `CHANGE-APPROVAL REQUIRED` — 현행 `/auth/*` 참조가 결함이더라도 사용자 의도 확인 전 경로 또는 인증 UX를 자동 변경하지 않는다.
- `ACCESSIBILITY TARGET` — 인증 제목은 `h1`, 인증 폼은 명명된 form/region, 메시지는 상태에 맞는 live announcement를 사용한다. 키보드 진입은 첫 입력 또는 오류 요약이다.

## Flow 2: AI Interview

```text
[ Interview hub ]
        |
        +----> [ Job posting setup ]
        |
        +----> [ Role setup ]
        |
        +----> [ Portfolio defense setup ]
                         |
                         v
                  [ Auth and input valid? ]
                         |
              no --------+-------- yes
              |                    |
              v                    v
       [ Explain and retry ]  [ Device readiness ]
                                      |
                                      v
                               [ Live room ]
                                      |
                    +-----------------+-----------------+
                    |                 |                 |
                 normal          disconnect          user end
                    |                 |                 |
                    v                 v                 v
              [ Complete ]     [ Reconnect ]      [ Confirm end ]
                    |                 |                 |
                    +-----------------+-----------------+
                                      |
                                      v
                              [ Result generation ]
                                      |
                              +-------+-------+
                              |               |
                           success          partial fail
                              |               |
                              v               v
                      [ Result analysis ] [ Retry or recover ]
```

근거 상태:

- `OBSERVED` — `web/app/interview/page.tsx`는 공고 기반, 직무 기반, 포트폴리오 디펜스의 3개 mode card와 각 setup 링크를 정의한다.
- `OBSERVED` — room/result source에는 마이크·카메라·세션 종료·결과 이동 코드가 존재한다. 정확한 사용자-visible 상태와 의미는 실행 캡처 전까지 확정하지 않는다.
- `UNVERIFIED` — 연결 단절 후 중복 질문·중복 제출·세션 유실 방지와 부분 결과 복구는 현재 보장으로 간주하지 않고 POC·E2E 검증 항목으로 둔다.
- `UNVERIFIED` — 결과 4축의 실제 데이터 의미와 mode별 report routing은 실행 fixture로 검증한다.
- `CHANGE-APPROVAL REQUIRED` — 현행 동작이 위 기대와 다르면 자동으로 기능을 추가하지 않고 결함/의도 여부를 승인받는다.
- `OBSERVED` — 승인 scope는 실제 면접 음성·녹취 대신 합성 입력만 허용한다.
- `ACCESSIBILITY TARGET` — 현재 질문을 주 heading/region으로 명명하고 실시간 상태 변화를 공지한다. 키보드 사용자는 장치 제어, 답변, 종료 확인에 순차 접근할 수 있어야 한다.

## Flow 3: Realtime Collaboration

```text
[ Open workspace ]
          |
          v
[ Session exists? ] ---- no ----> [ Login then return ]
          |
          yes
          v
[ Workspace list ]
          |
          +---- empty ----> [ Create or join guidance ]
          |
          +---- error ----> [ Retry without losing session ]
          |
          v
[ Select workspace ]
          |
          v
[ Permission valid? ] ---- no ----> [ Deny without data leak ]
          |
          yes
          v
[ Connect presence and shared state ]
          |
          +----> [ Whiteboard or document ]
          +----> [ Chat ]
          +----> [ Voice ]
          |
          v
[ Connection lost? ] ---- no ----> [ Continue collaboration ]
          |
          yes
          v
[ Show offline state and preserve local intent ]
          |
          v
[ Reconnect and reconcile ]
          |
          +---- success ----> [ Continue with consistent state ]
          |
          +---- conflict ---> [ Explain recovery path ]
```

근거 상태:

- `OBSERVED` — `web/app/workspace/layout.tsx`와 `page.tsx`는 server-side session 확인 후 비로그인 사용자를 `/login?next=/workspace`로 보낸다.
- `OBSERVED` — `web/app/workspace/[id]/page.tsx`와 관련 source에는 workspace metadata·연결·협업 UI 진입점이 존재한다.
- `OBSERVED` — Community squad detail에서 workspace detail로 연결하는 링크가 존재한다.
- `UNVERIFIED` — 참가 권한 의미, Yjs·Socket.IO 재연결의 변경 손실·중복·문서 일관성과 로컬 의도 보존은 실행 POC가 필요하다.
- `UNVERIFIED` — 음성 실패가 문서·화이트보드·채팅과 격리되는지는 현행 보장이 아니라 분리 시험 항목이다.
- `CHANGE-APPROVAL REQUIRED` — 현행 복구 동작이 부족하면 자동으로 새 UX를 만들지 않고 기능 변경을 승인받는다.
- `ACCESSIBILITY TARGET` — 활성 협업 도구는 이름 있는 `main` 또는 region을 사용하고, chat/member는 `aside`로 구분한다. 연결 상태 변화는 포커스를 빼앗지 않으며 keyboard path를 유지한다.

## Flow 4: Content Discovery and Community

```text
[ Insights or Community entry ]
          |
          +----> [ Tech blog list ] ----> [ External article ]
          |
          +----> [ Activities list ] ----> [ Activity detail ]
          |                                      |
          |                                      v
          |                                [ Related squad ]
          |
          +----> [ Board list ] ----------> [ Post detail ]
          |                                      |
          |                                      v
          |                                [ Edit if owner ]
          |
          +----> [ Squad list ] ----------> [ Squad detail ]
                                                 |
                                  +--------------+--------------+
                                  |                             |
                              [ Profile ]                  [ Workspace ]
```

오류·빈 상태 분기:

```text
[ List request ]
      |
      +---- data ----> [ Render filter and results ]
      |
      +---- empty ---> [ Explain no results and next action ]
      |
      +---- error ---> [ Explain failure and retry ]
```

근거 상태:

- `OBSERVED` — `/community`는 `/community/board`로 redirect하고, `CommunityLayout`은 board/squad 탭을 정의한다.
- `OBSERVED` — board/squad source에는 목록·상세·작성·편집 라우트와 활동·프로필·workspace 딥링크가 존재한다.
- `UNVERIFIED` — 소유권 검사의 정확한 거부 동작과 category/filter query의 모든 의미는 실행·계약 검증이 필요하다.
- `UNVERIFIED` — crawler/외부 링크 실패와 앱 조회 실패가 사용자에게 구분되는지는 현행 보장으로 간주하지 않는다.
- `CHANGE-APPROVAL REQUIRED` — 현행 오류 표현이 구분되지 않으면 신규 사용자 동작으로 자동 추가하지 않는다.
- `ACCESSIBILITY TARGET` — 필터·탭은 이름 있는 `nav`, 결과는 목록 semantics, 상세 제목은 `h1`을 사용한다. 키보드 포커스는 필터 변경 후 결과 시작점을 예측 가능하게 유지한다.

## Flow 5: Common Web and Career Management

```text
[ Global header or landing card ]
          |
          +----> [ Career ]
          |          |
          |          +----> [ Projects ]
          |          +----> [ Experience ]
          |          +----> [ Cover letters ]
          |          +----> [ Portfolios ]
          |          +----> [ Resumes ]
          |          +----> [ Job postings ]
          |
          +----> [ Public profile or portfolio ]
          |
          +----> [ Terms or privacy ]
```

관리 흐름:

```text
[ Management list ]
          |
          +---- empty ----> [ Create first record ]
          |
          +---- select ---> [ View or edit ]
                                  |
                                  +---- invalid ---> [ Keep input and explain ]
                                  |
                                  +---- save ------> [ Return with confirmation ]
                                  |
                                  +---- failure ---> [ Retry without data loss ]
```

근거 상태:

- `OBSERVED` — `/career`는 `/career/projects`로 redirect하고 `CareerLayout`은 6개 관리 탭을 정의한다.
- `OBSERVED` — 생성·편집·wizard·인쇄·공개 portfolio route가 source에 존재한다. 식별자·저장·복귀의 실제 동작은 route별 실행 검증 전까지 확정하지 않는다.
- `OBSERVED` — `GlobalHeader`와 `GlobalMobileNav`는 `/p/*`에서 숨겨지고 desktop/mobile nav 항목과 레이블이 서로 다르다.
- `UNVERIFIED` — 저장 실패 시 입력 보존, 삭제 확인, wizard 복귀와 공개 범위는 fixture 기반 실행 검증이 필요하다.
- `CHANGE-APPROVAL REQUIRED` — desktop/mobile 차이와 alias route를 승인 없이 정리하지 않는다.
- `ACCESSIBILITY TARGET` — 관리 목록과 편집 폼은 명확한 `h1`, 구역 heading, form error summary를 사용한다. 저장 성공·실패 후 포커스 위치가 예측 가능해야 한다.

## Shared Failure and Recovery Flow

```text
[ User action ]
      |
      v
[ Request or realtime event ]
      |
      +---- success ------> [ Commit visible state ]
      |
      +---- auth expired -> [ Reauthenticate then restore safe context ]
      |
      +---- forbidden ----> [ Explain denial without leaking data ]
      |
      +---- timeout ------> [ Preserve input and offer retry ]
      |
      +---- disconnect ---> [ Mark offline and reconcile on reconnect ]
      |
      +---- partial ------> [ Show completed parts and recovery action ]
```

이 다이어그램은 현행 보장 목록이 아니라 Q4의 상태 범위를 실행 검증하기 위한 `UNVERIFIED` 시험 모델이다. 오류가 빈 화면·무한 redirect로 끝나는지, 재시도 시 중복 생성·제출·상태 역행이 발생하는지를 먼저 관찰한다. 현행과 다를 때 새 복구 UX나 기능을 넣으려면 `CHANGE-APPROVAL REQUIRED`다.

## Route Disposition Gate

Reverse Engineering은 각 page route를 다음 순서로 판정한다.

```text
[ Route exists in source ]
          |
          v
[ Build and direct access succeed? ]
          |
      no -+----> [ Defect or dead legacy candidate ]
          |
          yes
          v
[ Reachable from intended navigation or deep link? ]
          |
      no -+----> [ Internal test experimental or legacy candidate ]
          |
          yes
          v
[ User confirms intended behavior? ]
          |
      no -+----> [ Migration or removal decision ]
          |
          yes
          v
[ Add to UI visual E2E and contract baseline ]
```

삭제 후보도 참조·대체 경로·데이터 영향·복구 가능성을 검증하기 전에는 제거하지 않는다. 이는 `intent-backlog.md`의 MOD-050·MOD-051보다 앞선 분류 gate다.

## Visual and E2E Baseline Sequence

1. 1440px에서 운영 의도 라우트의 정상 화면과 핵심 진입 흐름을 캡처한다.
2. loading, empty, error, auth/permission, disconnect/reconnect fixture를 등록한다.
3. 실제 CSS breakpoint와 layout 분기를 조사해 반응형 후보를 제시한다.
4. 사용자가 승인한 모바일·태블릿 크기를 기준선에 추가한다.
5. 핵심 flow별 visual snapshot, E2E, API/event/data contract를 같은 trace ID로 연결한다.
6. 기준선이 승인되기 전에는 제품 코드 현대화를 시작하지 않는다.

## Open Verification Items

- `/auth/login`, `/auth/signup` 참조가 의도된 modal alias인지 dead route인지 확인
- `/admin`, `/interview/parser-test`, `/resume`, `/tier-system`의 운영 의도 확인
- `/landing-v2`와 `/`의 alias 유지 필요성 확인
- Career의 중복/redirect 경로와 showcase wizard 경계 확인
- 실제 breakpoint, focus order, heading/landmark, skip-link, live-region 현황 측정
- 인증이 필요한 Interview·Community 경로의 redirect 규칙 일관성 확인
- 합성 fixture로 실시간 재연결과 부분 결과를 재현할 수 있는지 확인

## Review

**Verdict:** READY  
**Reviewer:** aidlc-product-lead-agent  
**Date:** 2026-07-24T11:11:49Z  
**Iteration:** 2

62개 source route의 1:1 추적성, 흐름별 근거 분류, 상태·복구 경계와 `wireframes.md`의 공통 화면 계약을 독립 검토했다. 차단 발견은 없으며 상세 검증 영수증은 `wireframes.md`의 `## Review`에 기록되어 있다.
