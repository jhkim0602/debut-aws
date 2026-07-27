# AWS Debut Refined Mockups — UI/UX 동등성 계약

## 1. 목적, 범위, 상위 근거

이 문서는 새 화면을 제안하는 디자인 문서가 아니다. 현재 제품의 승인된 UI/UX와 의도된 기능을 대규모 리팩터링 전후에 비교할 수 있도록 정밀화한 **동등성 판정 계약**이다. 결함·미완성·불안전·도달 불가·의도 미확인 동작은 목표 화면으로 미화하지 않고 `UNVERIFIED` 또는 처분 대장으로 남긴다.

상위 근거는 다음과 같다.

- `wireframes.md`: W1~W10 화면 구조, 공통 상태, 판정 보류 라우트
- `user-flow.md`: 62개 라우트와 5개 가치 흐름, 진입·딥링크·복구 흐름
- `stories.md`: US-01~11 및 EN-01의 보호·검증 계약
- `requirements.md`: FR-BAS-001~005, NFR-UX-001~005와 승인 없는 변경 금지
- `team-practices.md`: 기존 구현은 증거일 뿐 목표가 아니며, 합성 데이터·위험 기반 검증·명시적 오류를 사용한다는 팀 규칙

사용자 확정 예외:

1. 모바일 `390×844` 대표 캡처는 만들지 않는다. 이는 모바일·below-md 동작 전체 폐기가 아니다.
2. 대표 기준선은 태블릿 `768×1024`와 데스크톱 `1440×900`이다.
3. `639/640`, `767/768`, `1023/1024`, `1279/1280` 경계에서 레이아웃 전환을 검사한다.
4. 다크 테마는 보존 대상이 아니라 제거 대상이다. 라이트 테마가 유일한 목표 시각 체계다.
5. semantic HTML·ARIA·focus management처럼 눈에 보이지 않는 접근성 개선은 사전 허용한다. 색·focus ring·touch target·간격처럼 보이는 변경은 증거와 최소 변경안을 별도 승인받는다.

## 2. 판정 표식과 공통 화면 규칙

| 표식 | 의미 |
|---|---|
| `OBSERVED` | 소스 또는 실행 증거로 확인된 현행 구조·상태 |
| `UNVERIFIED` | 화면 또는 경로는 존재하지만 운영 의도·실행 결과·정상 여부가 미확인 |
| `ACCESSIBILITY TARGET` | 승인된 의미 구조·키보드·보조기술 개선 목표 |
| `CHANGE-APPROVAL REQUIRED` | 시각·카피·기능·정보 구조가 달라지는 변경 |
| `REMOVE-APPROVED` | 사용자가 제거를 명시적으로 승인한 기능; 현재는 다크 테마 |

공통 프레임은 다음을 보호한다.

- 라이트 테마만 사용한다. 시스템·사용자 테마 선택으로 색 체계가 달라지지 않는다.
- Global shell은 `header → nav → main → footer` 순서와 현재 메뉴 의미를 유지한다. `/p/*` standalone은 기존처럼 전역 shell을 숨긴다.
- 정상·로딩·빈 상태·오류·권한·부분 결과·연결 끊김·재시도를 서로 다른 상태로 표시한다.
- 성공하지 않은 저장·동기화·AI 처리·수집 결과를 정상 빈 상태나 성공으로 표현하지 않는다.
- 각 페이지는 논리적인 `h1` 하나, 이름 있는 landmark, 예측 가능한 키보드 순서를 가진다.
- 모든 기준선은 결정적 합성 fixture로 생성하며 실제 개인정보는 사용하지 않는다.

### 2.1 기준선 조합

| 축 | 승인 값 | 판정 |
|---|---|---|
| 브라우저 | CI 고정 Chromium | 필수 |
| 대표 뷰포트 | `768×1024`, `1440×900` | 모든 운영 의도 라우트의 정상 상태 |
| 경계 검사 | `639/640`, `767/768`, `1023/1024`, `1279/1280` | overflow, 겹침, 잘림, shell 전환, focus 손실 |
| 모바일 `390×844` | 제외 | 이 크기의 대표 snapshot만 만들지 않으며 below-md 보호는 경계 probe에서 유지 |
| 테마 | light only | dark class·토큰·분기 제거 후 동일 결과 |
| 상태 | N/L/E/X/A/R/P 중 적용 가능한 상태 | 적용 불가는 근거가 있는 `N/A` |

`N` 정상, `L` 로딩, `E` 빈 상태, `X` 오류, `A` 인증·권한, `R` 연결 끊김·재연결, `P` 부분 결과다.

## 3. 화면 Archetype 정밀 Mockups

### W1. Global Application Shell

```text
--------------------------------------------------------------------------------+
| Debut | Insights | Community | Workspace | Career | Interview | Alerts | User  |
+--------------------------------------------------------------------------------+
| <main id="main-content">                                                      |
|   Route-owned h1 and content                                                  |
|                                                                                |
+--------------------------------------------------------------------------------+
| Debut | primary links | policy links | copyright                              |
+--------------------------------------------------------------------------------+
```

- 데스크톱 `1440`: 현재 56px header의 로고·5개 대메뉴·알림·사용자 메뉴 구조를 보존한다.
- 태블릿 `768`: 항목이 잘리거나 겹치지 않아야 하며, 실제 현행 shell 전환은 EN-01 실행 캡처로 확정한다.
- 경계: shell이 전환될 때 활성 경로, 포커스, 인증 상태를 잃지 않는다.
- 상태: 세션 확인 중, 인증됨, 비인증, 알림 없음/있음, 세션 만료, 전역 오류.
- 접근성: skip link 존재 여부를 검증하고 없으면 비시각 변경 범위에서 추가한다. 사용자 메뉴는 이름·확장 상태·Esc/외부 클릭·호출 요소로 포커스 복귀를 제공한다.
- 금지: 모바일 기준선 제외를 이유로 현재 메뉴의 운영 의도를 임의 삭제하거나 데스크톱 정보 구조를 재설계하지 않는다.

### W2. Landing, Login, Terms and Privacy

```text
+--------------------------------------------------------------------------------+
| GLOBAL SHELL                                                                   |
+--------------------------------------------------------------------------------+
| h1 / supporting copy            [Primary CTA] [Secondary CTA]                  |
| service cards: Insights | Community | Workspace | Career | Interview           |
| additional approved sections                                                  |
+--------------------------------------------------------------------------------+
| Login dialog: title / provider actions / progress / explicit error             |
+--------------------------------------------------------------------------------+
```

- `/`, `/landing-v2`, `/login`, `/terms`, `/privacy`가 이 archetype을 공유한다.
- 로그인은 보호 경로의 `next` 목적지를 보존하고, 성공 시 원래 경로로 복귀한다. 잘못된 `next`는 안전한 기본 경로로 처리하되 실제 기대는 EN-01에서 확정한다.
- 인증 dialog는 열릴 때 제목/첫 유효 제어로 포커스를 이동하고, 포커스를 가두며, 닫을 때 호출 요소로 복귀한다.
- 정책 페이지는 문서 heading 계층과 현재 카피를 보호한다.
- `/landing-v2` 운영 의도는 미확인이므로 별도 제품 화면으로 승격하지 않는다.

### W3. Insights Section and Content Discovery

```text
+--------------------------------------------------------------------------------+
| GLOBAL SHELL                                                                   |
| h1 section title / description                                                 |
| filters or categories                                                         |
| [card] [card] [card]                                                           |
| [card] [card] [card]       OR loading / empty / source error                   |
+--------------------------------------------------------------------------------+
```

- 목록·필터·카드·상세의 현재 정보 우선순위를 유지한다.
- AI 보강 실패는 원본 콘텐츠를 숨기지 않고 “미처리/부분 결과”로 구별한다.
- 외부 링크는 출처·목적을 인지할 수 있어야 하며 실패 시 다른 목록을 오염시키지 않는다.
- 카드 제목 heading 수준, 결과 개수·필터 상태, 새 결과 영역 이동을 키보드와 보조기술로 검증한다.

### W4. Community Board and Squad

```text
+--------------------------------------------------------------------------------+
| GLOBAL SHELL                                                                   |
| h1 Community       [Board tab] [Squad tab]                    [Write]           |
+------------------------------------------------------+-------------------------+
| list / detail / editor                               | desktop aside           |
| rows, comments, membership, workspace deep-link      | supporting content      |
+------------------------------------------------------+-------------------------+
```

- 공개 조회와 인증이 필요한 작성·편집·참여를 분리한다.
- 작성/편집 실패 시 입력을 보존하며 성공처럼 목록으로 이동하지 않는다.
- 소유자가 아닌 사용자의 변경은 UI뿐 아니라 서버 판정과 일치해야 한다.
- 동시 변경은 한 건 반영 또는 명시적 conflict여야 하며 lost update를 숨기지 않는다.
- 탭·목록·상세·aside의 시각 순서와 DOM 순서를 일치시킨다.

### W5. Authenticated Career Management

```text
+--------------------------------------------------------------------------------+
| GLOBAL SHELL                                                                   |
+----------------------+---------------------------------------------------------+
| Career nav           | h1 / description                         [Primary]       |
| Projects             | record cards / editor / wizard / preview                 |
| Experience           | loading / empty / validation / save failure              |
| Cover letters        |                                                         |
| Portfolios           |                                                         |
| Resumes / Jobs       |                                                         |
+----------------------+---------------------------------------------------------+
```

- 데스크톱은 왼쪽 career nav, 태블릿은 실제 구현의 전환 결과를 기준선으로 고정한다.
- 생성·편집·삭제·인쇄·공개 미리보기·wizard의 검증 오류와 저장 실패를 분리한다.
- 공개 승인 전 portfolio는 익명 접근에서 노출되지 않는다.
- redirect/alias인 `/career`, experiences, showcase 계열은 운영 의도 판정 전 새 동작을 부여하지 않는다.

### W6. Interview Hub and Setup

```text
+--------------------------------------------------------------------------------+
| GLOBAL SHELL                                                                   |
| h1 Interview / mode cards                                                      |
| [Posting] [Role] [Portfolio defense]                                           |
| setup: source → validation → readiness → [Start]                               |
+--------------------------------------------------------------------------------+
```

- 공고·직무·포트폴리오 면접의 현재 진입 의미를 유지한다.
- 입력 없음, 분석 중, 분석 실패, 인증 필요, 장치 권한 거부, 서버 연결 실패, 준비 완료를 구별한다.
- 준비되지 않은 Start는 비활성 이유를 텍스트로 제공한다.
- 공급자/장치 검증은 완료로 가장하지 않고 실제 상태를 공지한다.

### W7. Live Interview Room

```text
+--------------------------------------------------------------------------------+
| session status | timer | connection |                            [End]          |
+-----------------------------------------------+--------------------------------+
| camera/avatar                                 | current question               |
|                                               | transcript/chat                |
+-----------------------------------------------+--------------------------------+
| [Mic] [Camera] [Repeat] [Next/Submit]                                           |
+--------------------------------------------------------------------------------+
```

- 현재 질문, 확인된 답변, 미확인 전송, 연결 상태를 분리한다.
- 재연결 중 사용 불가능한 행동은 이유와 함께 비활성화한다.
- AI·음성 공급자 실패 시 진행을 보존하고 승인된 텍스트·재시도·나중에 이어하기만 노출한다.
- 상태 변화는 과도한 반복 없이 live region으로 전달한다.
- 종료 확인은 파괴적 결과와 저장 상태를 설명하고 취소 시 호출 제어로 복귀한다.

### W8. Interview Result and Analysis

```text
+--------------------------------------------------------------------------------+
| h1 Result | session metadata |                              [Practice again]    |
| summary score / profile                                                        |
+--------------------------------+-----------------------------------------------+
| analysis navigation            | selected evidence and feedback                |
| 01 / 02 / 03 / 04              | next action / related content                 |
+--------------------------------+-----------------------------------------------+
```

- 결과 생성 중, 완료, 세션 없음, 부분 결과, 실패·재시도를 구별한다.
- 차트·점수는 같은 의미의 텍스트 대안을 제공한다.
- 보고서 재시도는 중복 보고서를 만들지 않고 기존 진행과 상태를 유지한다.
- 선택형 분석 navigation은 현재 상태와 키보드 조작을 제공한다.

### W9. Realtime Workspace

```text
+--------------------------------------------------------------------------------+
| GLOBAL SHELL                                                                   |
| workspace name | presence | connection |                           [Leave]      |
+--------------------+----------------------------------+-------------------------+
| tool navigation    | collaborative document/canvas    | chat / members          |
| whiteboard/docs    | confirmed and pending changes    |                         |
+--------------------+----------------------------------+-------------------------+
| sync status / last confirmation / recovery action                              |
+--------------------------------------------------------------------------------+
```

- 검증된 사용자와 멤버십으로만 방에 들어간다.
- 확인된 영구 변경, 미확인 로컬 변경, 일시 presence/typing/audio를 시각·의미적으로 분리한다.
- 권한 철회 시 추가 event·subscription·mutation이 없고 명시적 종료 상태를 제공한다.
- 재연결 후 마지막 영구 상태와 안전한 복구 행동을 제공하며 성공을 추측하지 않는다.

### W10. Public Profile and Standalone Portfolio

```text
+--------------------------------------------------------------------------------+
| optional GLOBAL SHELL                                                          |
| h1 profile/portfolio identity / headline / metadata                            |
| project narrative / evidence media / skills / decisions / outcomes             |
| contact or related work                                                        |
+--------------------------------------------------------------------------------+
```

- `/my/*`는 소유자·공개 맥락을 구분하고, `/p/*`는 standalone shell을 유지한다.
- 공개·비공개·권한 없음·존재하지 않음·미디어 실패·빈 portfolio를 구별한다.
- 사람/portfolio 제목을 `h1`, 사례를 순차적 `h2/h3`로 구성한다.
- 미디어 실패가 전체 사례의 텍스트 증거를 가리지 않는다.

## 4. 라우트 1:1 Mockup·검증 대장

접근성 프로필:

- `G`: W1 공통 landmark, heading, skip/focus, 이름 있는 navigation
- `L`: 목록·필터·카드의 이름·순서·빈/오류 공지
- `F`: label, 설명, 검증 오류 연결, 입력 보존, submit 상태
- `D`: detail heading, 관련 이동, 소유권·권한 상태
- `R`: 연결·진행·부분 상태의 live 공지와 안전한 재시도
- `P`: 정책/장문 문서 heading·landmark·링크
- `X`: 내부·실험·레거시 후보; 공개 승격 금지, 기본 G만 검증

모든 행의 증거는 EN-01에서 `route ID + 768×1024 + 1440×900 + 적용 상태 fixture + screenshot + E2E/접근성 결과`로 연결한다. `PENDING`은 구현 승인이 아니라 실행·도달성·소비자·대체 경로·제거 가능성 조사 상태다.

| ID | Route | W / Shell | 진입 | 상태 | UI·접근성 | 판정 |
|---|---|---|---|---|---|---|
| R001 | `/admin` | X / Global | direct/internal | N,L,E,X,A | admin surface; G,F,X | PENDING internal/admin |
| R002 | `/career/cover-letter-wizard` | W5 / Global+Career | cover-letter list | N,L,X,A | wizard; G,F | PENDING product |
| R003 | `/career/cover-letters` | W5 / Global+Career | career nav | N,L,E,X,A | record list; G,L,F | PENDING product |
| R004 | `/career/experiences/new` | W5 / Global+Career | direct/legacy | N,A | redirect/alias; G,X | OBSERVED redirect; PENDING alias |
| R005 | `/career/experiences` | W5 / Global+Career | direct/legacy | N,A | redirect/alias; G,X | OBSERVED redirect; PENDING alias |
| R006 | `/career/job-postings/[id]` | W5 / Global+Career | posting record | N,L,X,A | detail; G,D | PENDING product |
| R007 | `/career/job-postings` | W5 / Global+Career | career nav | N,L,E,X,A | list; G,L | PENDING product |
| R008 | `/career` | W5 / Global+Career | global nav | N | redirect; G,X | OBSERVED redirect; PENDING alias |
| R009 | `/career/portfolios/[id]/edit` | W5 / Global+Career | portfolio record | N,L,X,A | editor; G,F | PENDING product |
| R010 | `/career/portfolios/[id]/print` | W5/W10 / Global | portfolio record | N,L,X,A | print preview; G,D | PENDING product |
| R011 | `/career/portfolios` | W5 / Global+Career | career nav | N,L,E,X,A | list; G,L | PENDING product |
| R012 | `/career/portfolios/showcase-wizard` | W5 / Global+Career | showcase action | N,L,X,A | wizard; G,F | PENDING product |
| R013 | `/career/portfolios/showcase/[id]/edit` | W5 / Global+Career | showcase deep-link | N,A | redirect/alias; G,X | OBSERVED redirect; PENDING alias |
| R014 | `/career/portfolios/showcase/new` | W5 / Global+Career | portfolio action | N,L,X,A | redirect chain/form; G,F,X | OBSERVED redirect chain; PENDING |
| R015 | `/career/portfolios/showcase` | W5 / Global+Career | direct/legacy | N | redirect/alias; G,X | OBSERVED redirect; PENDING alias |
| R016 | `/career/projects/new` | W5 / Global+Career | projects action | N,L,X,A | project form; G,F | PENDING product |
| R017 | `/career/projects` | W5 / Global+Career | career nav/default | N,L,E,X,A | list; G,L,F | PENDING product |
| R018 | `/career/resumes` | W5 / Global+Career | career nav | N,L,E,X,A | resume manager; G,L,F | PENDING product |
| R019 | `/career/work-experience` | W5 / Global+Career | career nav | N,L,E,X,A | timeline/editor; G,L,F | PENDING product |
| R020 | `/community/board/[id]/edit` | W4 / Global+Community | board detail | N,L,X,A | editor; G,F | PENDING product |
| R021 | `/community/board/[id]` | W4 / Global+Community | list/profile | N,L,X | detail/comments; G,D,F | PENDING product |
| R022 | `/community/board` | W4 / Global+Community | global/subnav | N,L,E,X | list/filter; G,L | PENDING product |
| R023 | `/community/board/write` | W4 / Global+Community | board action | N,L,X,A | writer; G,F | PENDING product |
| R024 | `/community` | W4 / Global+Community | global nav | N | redirect; G,X | OBSERVED redirect; PENDING alias |
| R025 | `/community/squad/[id]/edit` | W4 / Global+Community | squad detail | N,L,X,A | editor; G,F | PENDING product |
| R026 | `/community/squad/[id]` | W4 / Global+Community | list/activity/profile | N,L,X,A | detail/membership; G,D,F | PENDING product |
| R027 | `/community/squad` | W4 / Global+Community | global/subnav/activity | N,L,E,X | list/filter; G,L | PENDING product |
| R028 | `/community/squad/write` | W4 / Global+Community | action/activity | N,L,X,A | writer; G,F | PENDING product |
| R029 | `/insights/activities/[id]` | W3 / Global+Insights | activities list/squad | N,L,X | detail/external; G,D | PENDING product |
| R030 | `/insights/activities` | W3 / Global+Insights | global/subnav | N,L,E,X | list/filter; G,L | PENDING product |
| R031 | `/insights` | W3 / Global+Insights | nav/deep-link | N | landing; G,L | PENDING landing |
| R032 | `/insights/tech-blog` | W3 / Global+Insights | global/subnav/home | N,L,E,X,P | content list; G,L | PENDING product |
| R033 | `/interview/analysis` | W8 / Global | interview/result | N,L,E,X,A,P | analysis; G,D | PENDING product |
| R034 | `/interview` | W6 / Global | global/home | N,L,X | mode cards; G,L | PENDING product |
| R035 | `/interview/parser-test` | X / Global | direct/internal | N,L,X | test surface; G,X | PENDING test/experimental |
| R036 | `/interview/posting/setup` | W6 / Global | mode card | N,L,X,A | setup; G,F | PENDING product |
| R037 | `/interview/pre-qna` | W6 / Global | setup/deep-link | N,L,X,A | questionnaire; G,F | PENDING product |
| R038 | `/interview/result` | W8 / Global | room/session | N,L,E,X,A,P | result; G,D | PENDING product |
| R039 | `/interview/role/setup` | W6 / Global | mode card | N,L,X,A | setup; G,F | PENDING product |
| R040 | `/interview/room/chat` | W7 / Global | room/setup | N,L,X,A,R,P | live chat room; G,F,R | PENDING product |
| R041 | `/interview/room` | W7 / Global | setup/deep-link | N | redirect; G,X | OBSERVED redirect; PENDING alias |
| R042 | `/interview/room/video` | W7 / Global | room/setup | N,L,X,A,R,P | live video room; G,F,R | PENDING product |
| R043 | `/interview/setup` | W6 / Global | interview/deep-link | N,L,X,A | setup; G,F,X | PENDING legacy/product |
| R044 | `/interview/training` | W6/W8 / Global | interview subnav | N,L,E,X,A | training list/result; G,L,D | PENDING product |
| R045 | `/interview/training/portfolio` | W6 / Global | training/deep-link | N | redirect; G,X | OBSERVED redirect; PENDING alias |
| R046 | `/interview/training/portfolio/report` | W8 / Global | session/result | N,L,E,X,A,P | report; G,D | PENDING product |
| R047 | `/interview/training/portfolio/room` | W7 / Global | training setup | N | redirect; G,X | OBSERVED redirect; PENDING alias |
| R048 | `/interview/training/setup` | W6 / Global | interview/training | N,L,X,A | setup; G,F | PENDING product |
| R049 | `/landing-v2` | W2 / Global | direct/legacy | N | home alias; G,X | OBSERVED alias; PENDING |
| R050 | `/login` | W2 / Global | auth guard/direct | N,L,X,A | auth dialog; G,F | PENDING product |
| R051 | `/my/[handle]` | W10 / Global | profile links | N,L,E,X,A | profile; G,D | PENDING product |
| R052 | `/my/[handle]/portfolio/[slug]` | W10 / Global | profile deep-link | N,L,X,A | portfolio detail; G,D | PENDING product |
| R053 | `/my/me` | W10 / Global | user menu/direct | N,A | redirect; G,X | OBSERVED redirect; PENDING alias |
| R054 | `/my/resumes` | W5 / Global | direct/profile | N,L,E,X,A | resume list; G,L,F,X | PENDING product/legacy |
| R055 | `/p/[handle]/[slug]` | W10 / Standalone | public deep-link | N,L,E,X | public portfolio; G,D | PENDING product |
| R056 | `/` | W2 / Global | root | N,L,X,A | landing/auth entry; G,L,F | PENDING product |
| R057 | `/privacy` | W2 / Global | footer/direct | N,X | policy; G,P | PENDING policy |
| R058 | `/resume` | X / Global | direct/legacy | N,L,X,A | legacy resume; G,F,X | PENDING legacy/product |
| R059 | `/terms` | W2 / Global | footer/direct | N,X | policy; G,P | PENDING policy |
| R060 | `/tier-system` | X / Global | direct/internal | N,L,X | experimental surface; G,X | PENDING experimental/product |
| R061 | `/workspace/[id]` | W9 / Global+Presence | workspace/squad deep-link | N,L,E,X,A,R,P | realtime workspace; G,F,R | PENDING product |
| R062 | `/workspace` | W9 / Global+Presence | global/squad | N,L,E,X,A | workspace list; G,L,F | PENDING product |

검증 불변식:

- `R001..R062`의 ID 집합과 EN-01 기준선 manifest의 ID 집합 차이는 0이어야 한다.
- 운영 의도 라우트마다 대표 뷰포트 2개와 적용 가능한 상태가 연결되어야 한다.
- alias/redirect는 대상·query 보존·인증 복귀를 검사한다.
- 제거 후보는 소비자·대체 경로·배포물 포함 여부·롤백 증거 없이는 삭제하지 않는다.
- `/auth/login`, `/auth/signup`은 대응 `page.tsx`가 없는 broken-reference 조사 항목이며 62행에 새 행으로 추가하지 않는다.

## 5. 상태별 Refined Capture 계약

| 상태 | 캡처 전제 | 화면 판정 | 필수 상호작용 |
|---|---|---|---|
| 정상 | 승인된 합성 fixture | 주요 카피·구조·제어·링크·데이터 의미 보존 | 핵심 작업 완료 |
| 로딩 | 지연 fixture | skeleton/spinner가 결과와 같은 영역을 차지하고 layout shift를 숨기지 않음 | 중복 submit 방지 |
| 빈 상태 | 0건 fixture | 오류·권한과 구별, 설명과 유효한 다음 행동 | CTA 또는 안전한 복귀 |
| 오류 | 안정 오류 fixture | 코드/메시지/상관 ID, 입력·진행 보존 | 재시도·수정·복귀 |
| 인증·권한 | 비인증/타인/만료 fixture | 로그인과 권한 거부를 구별, 비공개 정보 미노출 | `next` 복귀 또는 안전한 종료 |
| 부분 결과 | 일부 공급자/항목 실패 fixture | 성공·실패 범위와 미처리 상태 표시 | 허용된 부분 재시도 |
| 연결 끊김 | transport 차단 fixture | 연결·마지막 확인·미확인 변경 구별 | 재연결 또는 안전한 종료 |

## 6. 승인·검증 경계

허용되는 작업:

- DOM 의미, ARIA 관계, 포커스 이동, 상태 공지처럼 시각 차이가 없는 접근성 개선
- 결함을 재현하는 시험, 합성 fixture, route/state manifest, screenshot·E2E harness 추가
- 다크 테마 구현·스타일·토큰·분기의 영향 분석 후 제거

별도 UI 변경 승인이 필요한 작업:

- 색상·대비 보정을 포함한 토큰 값 변경
- focus ring의 모양·두께·색, touch target 크기, spacing·heading 크기 변화
- 메뉴·카피·CTA·정보 구조·라우트 의미 변경
- `UNVERIFIED` 또는 PENDING 화면을 새 제품 기능으로 확정하는 일

완료 증거는 `route/state/viewport manifest`, 기준 screenshot, 시각 diff, 키보드 E2E, `axe-core`, 결함/예외 대장, 승인 기록으로 구성한다. 승인되지 않은 시각 차이는 0건이어야 한다.

## Review

**Reviewer:** aidlc-product-lead-agent
**Verdict:** READY
**Date:** 2026-07-27T02:11:50Z
**Iteration:** 1

### Findings

| # | Severity | Location | Finding | Recommendation |
|---|---|---|---|---|
| 1 | Minor | `accessibility-checklist.md` §6 | R035 is listed both in the internal/experimental group and in the inclusive interview range R033~R048. The canonical R001~R062 ledger remains complete and unique, but the additive intent of the two accessibility profiles is implicit. | When materializing the EN-01 manifest, assign one route record to R035 and explicitly union the applicable profiles rather than producing two evidence records. |

### Summary

The artifacts are ready for downstream design and implementation: they define ten archetypes and a gap-free 62-route ledger, preserve the narrowed responsive decision (`390×844` representative capture only is removed while all four boundary probes remain), evidence-gate full dark-theme retirement, and separate pre-authorized non-visual accessibility work from visible changes requiring approval. The one minor grouping overlap has a clear, non-blocking handling rule and does not require product clarification.
