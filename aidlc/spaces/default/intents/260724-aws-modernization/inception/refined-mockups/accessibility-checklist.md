# AWS Debut Accessibility Compliance Checklist

## 1. 적용 범위와 상위 근거

목표는 CI에 고정한 Chromium에서 핵심 여정의 적용 가능한 WCAG 2.1 A/AA `axe-core` critical·serious 위반 0건, 키보드 함정 0건, 키보드만으로 핵심 작업 완료다.

근거:

- `wireframes.md`: W1~W10별 heading, landmark, focus, 상태 목표
- `user-flow.md`: 62개 라우트의 진입·딥링크·복구 상태
- `stories.md`: 모든 UI 스토리가 상속하는 화면·상태·접근성 계약
- `requirements.md`: NFR-UX-001~005, 브라우저·viewport·오류·접근성 기준
- `team-practices.md`: 합성 fixture, Chromium 차단/Firefox·WebKit 권고, 고위험 검사의 비격리 원칙

승인 범위:

- 필수 대표 시각·키보드 뷰포트: `768×1024`, `1440×900`
- 경계 검사: `639/640`, `767/768`, `1023/1024`, `1279/1280`
- 모바일 `390×844`: 이 크기의 대표 캡처만 제외; 모바일·below-md 동작 전체 보호는 유지
- 테마: light only; dark theme는 제거 대상

접근성 수정 경계:

- semantic HTML, ARIA 관계, focus management, programmatic announcement처럼 시각 차이가 없는 수정은 사전 허용한다.
- 색상, focus ring, touch target, spacing, 글자 크기처럼 보이는 수정은 실패 증거·영향 route·최소 변경·before/after를 묶어 별도 승인받는다.

## 2. 자동화·수동 판정 게이트

| 검사 | 도구/방법 | 차단 기준 |
|---|---|---|
| axe | 고정 버전 Playwright + `axe-core` | 적용 가능한 critical·serious 0 |
| keyboard | Playwright keyboard + 수동 spot check | trap 0, 핵심 action 100% 완료 |
| heading/landmark | DOM assertion + axe + 수동 구조 검토 | logical hierarchy, 이름 있는 landmark |
| focus | E2E activeElement trace | 손실·숨김·예상 밖 이동 0 |
| color/contrast | axe + token 계산 + 시각 검토 | 실패 시 자동 수정 금지, 변경 승인 필요 |
| state announcement | screen-reader tree/live region assertion | 중요 상태를 인지할 수 있음 |
| visual parity | screenshot diff | 승인되지 않은 차이 0 |
| route coverage | R001~R062 manifest | ID 집합 차이 0 |

자동 도구가 통과해도 키보드 순서, 카피 이해 가능성, chart 대안, realtime announcement 품질은 수동 검토한다.

## 3. 모든 운영 의도 Route 공통 체크리스트

### 3.1 문서 구조

- [ ] `<html lang="ko">`가 실제 주 언어와 일치한다.
- [ ] 페이지 목적을 설명하는 고유한 document title이 있다.
- [ ] `header`, 이름 있는 `nav`, `main`, 필요한 `aside`, `footer`가 의미에 맞게 사용된다.
- [ ] `main`은 페이지마다 하나이며 skip link 또는 동등한 최초 진입을 제공한다.
- [ ] route-owned `h1`이 하나 있고 `h2/h3` 계층이 수준을 건너뛰지 않는다.
- [ ] 시각 스타일을 위해 heading 의미를 오용하지 않는다.
- [ ] `/p/*` standalone도 독립적인 `main`과 필요한 navigation 의미를 가진다.

### 3.2 이름·역할·값

- [ ] 모든 interactive element는 역할과 accessible name을 가진다.
- [ ] icon-only button은 아이콘 이름이 아니라 동작 이름을 제공한다.
- [ ] active/current/expanded/pressed/selected 상태가 programmatic value에 반영된다.
- [ ] clickable `div/span`은 native button/link로 교체하거나 동등 keyboard semantics를 증명한다.
- [ ] 같은 action이 중첩 link/button으로 두 번 focus되지 않는다.
- [ ] disabled action은 상태만 막지 않고 필요한 경우 이유를 설명한다.

### 3.3 키보드와 포커스

- [ ] Tab/Shift+Tab 순서가 시각·작업 순서와 일치한다.
- [ ] Enter/Space/arrow/Escape 동작은 사용한 widget pattern과 일치한다.
- [ ] hover-only 메뉴·설명·action은 키보드/터치 대안이 있다.
- [ ] focus indicator가 잘리거나 overlay 아래 숨지 않는다.
- [ ] route 이동 후 focus가 새 main 제목/시작점으로 이동한다.
- [ ] modal/menu/popover 종료 후 호출 요소로 복귀한다.
- [ ] 비동기 갱신이 사용자 focus를 임의 탈취하지 않는다.
- [ ] 키보드 함정이 없다.
- [ ] focus ring의 가시적 변경이 필요하면 별도 UI 승인 기록이 있다.

### 3.4 Forms

- [ ] 모든 입력에 visible label 또는 명시적으로 승인된 accessible name이 있다.
- [ ] placeholder를 유일한 label로 사용하지 않는다.
- [ ] 필수·형식·도움말·단위가 입력과 programmatically 연결된다.
- [ ] validation error는 field와 연결되고 page/dialog error summary를 제공한다.
- [ ] submit 실패 후 사용자 입력과 focus 맥락을 보존한다.
- [ ] saving 중 중복 submit을 막고 진행 상태를 공지한다.
- [ ] 오류 수정 후 이전 error가 stale announcement로 남지 않는다.
- [ ] 인증·개인 데이터 입력에 실제 개인정보가 아닌 합성 fixture만 사용한다.

### 3.5 상태와 오류

- [ ] 로딩, 빈 상태, 오류, 권한, 부분 결과, 연결 끊김, 재시도가 성공과 구별된다.
- [ ] 색상만으로 성공/경고/실패/연결 상태를 구별하지 않는다.
- [ ] 중요한 상태는 page/dialog 내부에 지속되며 toast만으로 표현하지 않는다.
- [ ] async status는 적절한 `role=status`, `aria-live`, `aria-busy`를 사용한다.
- [ ] 반복되는 realtime event가 screen reader를 과도하게 방해하지 않도록 묶음·debounce한다.
- [ ] 예상하지 못한 오류는 raw exception 대신 안전한 메시지와 상관 ID를 제공한다.
- [ ] retry action의 accessible name이 대상과 결과를 설명한다.
- [ ] 권한 거부 화면은 보호 데이터를 미리 렌더하지 않는다.

### 3.6 시각·미디어

- [ ] light theme의 text/background와 UI component contrast가 적용 가능한 AA 기준을 만족한다.
- [ ] dark theme는 검사 대상이 아니라 제거 완료를 별도 확인한다.
- [ ] 200% zoom과 text spacing에서 핵심 content/action이 잘리거나 겹치지 않는다.
- [ ] informative image는 목적에 맞는 alt를, decorative image는 빈 alt를 가진다.
- [ ] avatar나 logo alt가 옆의 동일 텍스트를 중복 낭독하지 않는다.
- [ ] video/audio control은 이름·상태·keyboard 조작을 제공한다.
- [ ] chart·score·visual-only 분석에 같은 의미의 텍스트 또는 표 대안이 있다.
- [ ] animation은 의미 전달의 유일한 수단이 아니며 필요한 경우 reduced motion을 존중한다.

## 4. Component Pattern 체크리스트

### 4.1 Dialog / AlertDialog / Drawer

- [ ] trigger와 dialog title/description 관계가 명확하다.
- [ ] 열릴 때 논리적 초기 focus, 닫힐 때 trigger 복귀.
- [ ] modal은 background interaction을 차단하고 focus를 가둔다.
- [ ] Esc/닫기 정책이 파괴적 진행을 잃게 하지 않는다.
- [ ] 파괴적 action은 대상·결과·복구 가능성을 설명하고 안전한 action에 초기 focus를 둔다.
- [ ] 오류 발생 시 dialog와 입력이 유지된다.

### 4.2 Menu / Navigation / Tabs

- [ ] route navigation은 link semantics와 `aria-current`를 사용한다.
- [ ] 같은 문서 panel tabs만 tab pattern을 사용한다.
- [ ] menu와 tabs의 arrow/Home/End/Escape 조작이 패턴에 맞다.
- [ ] hover submenu는 focus와 keyboard로도 열리고 닫힌다.
- [ ] overflow tab/nav의 현재 항목이 `768×1024`에서 접근·노출된다.

### 4.3 Collection / Table / Card

- [ ] list/table/card 집합에 이름과 결과 수 또는 맥락이 있다.
- [ ] loading skeleton이 의미 없는 반복 요소로 과도하게 낭독되지 않는다.
- [ ] empty/error/partial 상태가 결과 영역과 연결된다.
- [ ] table은 실제 표 관계가 있을 때만 사용하고 header 관계를 제공한다.
- [ ] card 전체 link와 내부 action의 focus/activation 충돌이 없다.

### 4.4 Toast / Alert

- [ ] toast는 보조 feedback이며 저장·권한·치명적 오류의 유일한 표현이 아니다.
- [ ] 같은 사건을 shadcn toaster와 Sonner가 중복 공지하지 않는다.
- [ ] 자동 사라지는 정보에 필요한 action/상세를 잃지 않는다.
- [ ] 중요도에 맞는 polite/assertive 사용으로 반복 공지를 피한다.

## 5. W1~W10 특화 체크리스트

| W | 필수 확인 |
|---|---|
| W1 Global shell | skip/main 진입, active nav, hover menu keyboard, alerts/user menu name·focus, session expiry |
| W2 Landing/Auth | h1/h2 구조, CTA 이름, dialog trap·Esc·복귀, auth error, policy heading |
| W3 Insights | filter 이름·상태, 결과 수/빈/부분/오류, card heading, 외부 링크 목적 |
| W4 Community | Board/Squad nav 의미, editor label/error, ownership denial, comments 순서, desktop aside |
| W5 Career | career nav current, horizontal overflow, wizard step, form summary, save/delete/print/public state |
| W6 Interview setup | mode card heading, readiness status, device permission, invalid input, Start 비활성 이유 |
| W7 Live room | current question, control 이름·상태, timer/connection 공지, transcript region, degraded/end dialog |
| W8 Result | score text alternative, analysis current state, partial report, retry, missing session |
| W9 Workspace | tool regions, presence/sync debounce, confirmed vs pending, permission revocation, reconnect |
| W10 Profile | public/private/missing 구별, standalone main, media alt/failure, logical case-study headings |

## 6. 62개 Route 적용 대장

각 route는 `mockups.md`의 R001~R062와 같은 ID를 사용한다. route별 프로필은 다음과 같이 묶되, 실제 검사 결과는 행별로 남긴다.

| Route group | IDs | 필수 profile | 추가 상태 |
|---|---|---|---|
| admin/internal/experimental/legacy 후보 | R001, R035, R049, R058, R060 | G + 의도 판정 | 공개 승격 전 기본 semantics·정보 노출 |
| career | R002~R019, R054 | G, L/F/D 중 해당 | auth, validation, save, delete, print/public |
| community | R020~R028 | G, L, F, D | ownership, conflict, membership |
| insights | R029~R032 | G, L, D | source failure, partial, external link |
| interview | R033~R048 | G, F/D/R 중 해당 | device, provider, connection, partial report |
| login/home/policy | R050, R056, R057, R059 | G, F 또는 P | auth dialog, policy heading |
| profile/portfolio | R051~R053, R055 | G, D | public/private/missing/media failure |
| workspace | R061~R062 | G, L/F/R | membership, reconnect, pending/confirmed |

행별 evidence record:

```text
route_id:
route:
disposition:
viewport: 768x1024 | 1440x900 | boundary
state: N | L | E | X | A | R | P
fixture_version:
chromium_version:
axe_version:
axe_critical:
axe_serious:
keyboard_flow:
focus_trace:
visual_diff:
exception_id:
evidence_links:
```

## 7. Realtime·AI 특화 검사

- [ ] 연결 중/연결됨/degraded/재연결/종료가 텍스트로 구별된다.
- [ ] 마지막 확인 시각·confirmed state·pending change가 인지 가능하다.
- [ ] 권한 철회가 live region으로 공지되고 추가 mutation action이 비활성화된다.
- [ ] presence/typing/audio의 고빈도 event를 매 건 읽지 않는다.
- [ ] 현재 질문과 transcript/chat region에 이름이 있다.
- [ ] mic/camera의 accessible name에 on/off/permission 상태가 포함된다.
- [ ] recording/transcribing/submitting을 사용자가 구별할 수 있다.
- [ ] AI/provider 실패 시 사용 가능한 대안과 사용할 수 없는 action의 이유를 설명한다.
- [ ] result chart·score·axis는 동등한 텍스트/표 대안을 제공한다.
- [ ] 재시도는 중복 turn/report/mutation을 만들지 않는다.

## 8. Responsive·경계 검사

### `768×1024`

- [ ] header/nav/action이 겹치거나 잘리지 않는다.
- [ ] dialog, form error, primary action이 viewport 밖으로 밀리지 않는다.
- [ ] career/community side content의 전환이 DOM·focus 순서와 일치한다.
- [ ] W7/W9의 주요 작업 영역과 복구 action이 접근 가능하다.

### `1440×900`

- [ ] W4/W5/W7/W8/W9의 multi-column 구조와 aside가 의미 순서와 일치한다.
- [ ] fixed/sticky element가 toast·dialog·focus target을 가리지 않는다.
- [ ] max-width와 긴 카피가 focus/heading/controls를 분리한다.

### 경계

- [ ] `639/640`: nav/card/action 전환에서 숨김 요소 안에 focus가 남거나 action이 유실되지 않는다.
- [ ] `767/768`: 숨김 요소 안에 focus가 남지 않고 태블릿 진입에서 action 유실이 없다.
- [ ] `1023/1024`: side/nav/column 전환 시 active state와 focus가 유지된다.
- [ ] `1279/1280`: gutter/max-width 전환 시 zoom·focus indicator가 잘리지 않는다.
- [ ] 639와 767 검사는 below-md 동작 보호를 유지하는 breakpoint probe이며, 제거된 `390×844` 대표 캡처를 다시 도입하지 않는다.

## 9. 가시적 접근성 변경 승인 양식

```text
change_id:
failing_requirement:
affected_routes_and_states:
evidence:
current_user_impact:
non-visual_alternative_considered:
minimum_visible_change:
before_after:
visual_diff_scope:
owner:
approver:
decision:
expiry_or_follow_up:
```

승인 전에는 failing evidence와 제안만 기록하고 제품 token/layout을 변경하지 않는다. 보안·데이터 노출 위험은 별도 안전 게이트로 즉시 차단하되, UI 변경 범위는 여전히 기록한다.

## 10. 예외 관리

예외에는 다음 필드가 모두 필요하다.

```text
exception_id:
wcag_rule_or_keyboard_contract:
route_state_viewport:
severity:
reason:
user_impact:
compensation:
owner:
approver:
expiry:
linked_defect:
```

- critical·serious 예외를 영구 면제하지 않는다.
- authorization, data integrity, migration/rollback, 보호 핵심 여정 검사는 flaky quarantine으로 숨기지 않는다.
- temporary quarantine은 owner, defect, visible reporting, 한 sprint 이하 expiry를 가진다.
- 적용 불가 `N/A`는 rule·route·state와 근거를 명시한다.

## 11. 완료 판정

- [ ] R001~R062 manifest의 집합 차이 0
- [ ] 운영 의도 route의 `768×1024`, `1440×900` 정상 상태 기준선 완료
- [ ] 적용 가능한 상태 fixture와 접근성 결과 연결
- [ ] Chromium 핵심 여정 100% keyboard 완료
- [ ] 적용 가능한 `axe-core` critical·serious 0
- [ ] keyboard trap 0, focus trace 실패 0
- [ ] 승인되지 않은 visual diff 0
- [ ] dark theme runtime·token·utility consumer 0
- [ ] 실제 개인정보 fixture 0
- [ ] 모든 예외에 owner·근거·승인·expiry 존재
