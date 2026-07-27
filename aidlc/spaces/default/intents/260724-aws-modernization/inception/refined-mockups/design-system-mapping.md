# AWS Debut Design System Mapping

## 1. 목적과 상위 근거

이 문서는 리팩터링 중 UI를 새로 꾸미기 위한 디자인 시스템 제안이 아니다. 승인된 라이트 UI를 유지하면서 현재 component/token/style의 권한과 제거 대상을 명확히 하는 매핑이다.

근거:

- `wireframes.md`: W1~W10의 shell·layout·상태 구조
- `user-flow.md`: 62개 라우트의 shell, 진입, 상태, 판정
- `stories.md`: 보호 여정·결정적 fixture·접근성·전환 종료 계약
- `requirements.md`: 시각 차이 0, 62개 라우트 추적, explicit state, WCAG 2.1 A/AA
- `team-practices.md`: 기존 구현은 증거이며, 단일 권한·검증 후 레거시 제거·ratchet을 사용한다는 규칙

사용자가 확정한 변경은 두 가지다.

1. 다크 테마를 완전히 폐기한다.
2. 모바일 `390×844` 대표 캡처는 제거하고 `768×1024`, `1440×900`을 대표 기준선으로 둔다. 639/640과 767/768 경계 probe는 유지하며 모바일·below-md 동작 전체를 폐기하지 않는다.

## 2. 현재 디자인 기술 기준선

| 영역 | 관찰된 구현 | 목표 권한 | 판정 |
|---|---|---|---|
| Framework | Next.js App Router + React + TypeScript | Application Design이 확정 | retain/refactor |
| Utility CSS | Tailwind CSS, 기본 `sm/md/lg/xl/2xl` | `web/tailwind.config.ts` 하나 | retain |
| Primitive | shadcn/ui + Radix UI | `web/components/ui/*` | retain/refactor |
| Icon | Lucide | Lucide 기본, 예외는 명시 | retain |
| Theme token | CSS variables in `web/app/globals.css` | light `:root` token 하나 | consolidate |
| Typography | Pretendard → Noto Sans KR → system | `tailwind.config.ts` font stack | retain |
| Radius | `--radius: 0.75rem` + Tailwind mapping | 승인된 light 기준선 | retain |
| Feedback | shadcn toast + Sonner가 동시에 mount | 사용 맥락·중복 소비자를 조사해 권한 하나로 수렴 | refactor candidate |
| Global CSS | `web/app/globals.css`와 별도 `web/styles/globals.css` | 실제 import인 app 파일을 우선 권한 후보로 조사 | removal candidate |
| Theme runtime | `next-themes`, `ThemeProvider`, class dark | 제거 | `REMOVE-APPROVED` |
| Dark utilities | 2026-07-27 정적 스캔: 57개 파일, `dark:` 549회 | light 의미로 정리 후 제거 | `REMOVE-APPROVED`, evidence-gated |

수치는 package lock, node_modules, 로그를 제외한 정적 스캔 시점의 참고값이다. 실제 제거 범위는 Code Generation 전에 다시 산출한 machine-readable inventory를 권한으로 사용한다.

## 3. Light Token 계약

현재 `web/app/globals.css`의 `:root` 값이 시각 기준선의 출발점이다. 값 자체를 바꾸는 일은 승인되지 않았다.

| Semantic token | 현재 light 의미 | 주요 소비자 | 변경 규칙 |
|---|---|---|---|
| `background` / `foreground` | 앱 바탕 / 기본 텍스트 | body, page shell | 시각 변경 별도 승인 |
| `card` / `card-foreground` | surface / surface text | Card, panels | 현행 screenshot과 비교 |
| `popover` / `popover-foreground` | overlay surface / text | menus, popovers | overlay state 검증 |
| `primary` / `primary-foreground` | Debut green / on-primary | CTA, active, focus 후보 | 대비 부족 시 증거+승인 |
| `secondary` | 보조 blue-gray | secondary actions | 의미 혼용 금지 |
| `muted` / `muted-foreground` | 약한 surface/text | metadata, disabled 후보 | disabled와 단순 보조를 구별 |
| `accent` | 선택·hover 보조 surface | nav, filters | current/hover 의미 구별 |
| `destructive` | 파괴적 action/error | delete/end/leave | error와 destructive action 구별 |
| `border` / `input` | 경계와 입력 외곽 | all primitives | 색만으로 상태 구별 금지 |
| `ring` | focus/selection 강조 | focusable controls | 눈에 보이는 변경은 별도 승인 |
| `chart-1..5` | 분석 시각화 series | interview reports | 텍스트/표 대안 필수 |
| `sidebar-*` | Career/Workspace side surface | nav/sidebar | active/current 의미 검증 |

금지:

- raw color를 새 semantic 의미로 확산하는 일
- 기존 raw `slate/blue/emerald` 색을 자동으로 전역 token으로 치환해 시각 결과를 바꾸는 일
- contrast 문제를 “token 정리”라는 이름으로 승인 없이 눈에 보이게 수정하는 일

허용:

- 동일한 계산 색을 semantic token으로 연결해 결과가 pixel-equivalent임을 증명
- 중복 token과 사용되지 않는 dark token을 제거
- 의미 없는 class 중복을 시각 diff 0으로 정리

## 4. Primitive와 Interaction 패턴 매핑

| 제품 패턴 | 우선 primitive | 사용 화면 | 필수 상태 | 접근성 계약 |
|---|---|---|---|---|
| Primary/secondary action | `Button` | 모든 W | default/hover/focus/disabled/loading | accessible name, visible focus |
| Text input | `Input`, `Textarea`, `Label`, `Form` | W2/W4/W5/W6 | idle/invalid/saving/error | label, description, error 관계 |
| Choice | `Select`, `RadioGroup`, `Checkbox`, `Switch` | W3~W6 | selected/disabled/error | 실제 semantic pattern 사용 |
| Modal | `Dialog`, `AlertDialog` | W2/W4/W5/W7/W9 | open/closing/loading/error | trap, Esc, trigger 복귀 |
| Temporary side panel | `Sheet`/`Drawer` | 실제 소비자 조사 후 | open/closed | dialog와 navigation 의미 혼용 금지 |
| Menu | `DropdownMenu`, `NavigationMenu`, `Popover` | W1 | open/current/disabled | keyboard와 active state |
| Section tabs | `Tabs` 또는 link `nav` | W3/W4/W5/W8 | selected/loading/error | route와 in-page tab을 구별 |
| Data card | `Card`, `Badge`, `Avatar` | W2~W6/W10 | ready/partial/disabled | heading·link 중복 focus 금지 |
| Async feedback | `Skeleton`, `Progress`, `Alert` | 모든 data/AI/live W | L/E/X/P | 성공과 구별, live announcement |
| Toast | `Toaster` 또는 Sonner 권한 하나 | 전역 보조 feedback | info/success/error | 중요 상태의 유일한 표현 금지 |
| Tooltip | `Tooltip` | icon control 보조 | delayed/open | accessible name 대체 불가 |
| Scroll/resize | `ScrollArea`, `Resizable` | W7/W9 | overflow/collapsed | keyboard와 DOM 순서 보존 |
| Analysis chart | 현재 chart consumer 조사 | W8 | loading/ready/partial/error | 텍스트·table 대안 |

primitive는 시각·행동을 자동으로 승인하지 않는다. 같은 Radix primitive라도 현재 카피·spacing·action 순서·focus 결과가 달라지면 `CHANGE-APPROVAL REQUIRED`다.

## 5. W1~W10 Design System 매핑

| W | Layout authority | 주요 primitives | Route-specific component | 검증 초점 |
|---|---|---|---|---|
| W1 | root layout + header/footer | NavigationMenu, DropdownMenu, Avatar, Badge | `GlobalHeader`, shell | active nav, session, alert, landmark |
| W2 | landing/login/policy layout | Card, Button, Dialog, Alert | auth provider actions | `next`, focus trap, policy heading |
| W3 | section/list/detail | Tabs/nav, Card, Badge, Skeleton, Alert | filters/content cards | partial source, empty/error |
| W4 | community layout | Tabs/nav, Card, Form, Dialog, Avatar | board/squad/comment | ownership, conflict, input preservation |
| W5 | career layout | Sidebar/nav, Card, Form, Dialog, Table | editors/wizards/preview | validation, save/delete, print/public |
| W6 | interview setup | Card, Form, Progress, Alert | readiness/input source | device/provider/readiness |
| W7 | live room | Resizable, Tooltip, Button, AlertDialog | media/transcript/session controls | pending turn, connection, end |
| W8 | result layout | Tabs/nav, Card, Progress, Alert | score/analysis/report | partial report, text chart alternative |
| W9 | workspace layout | Resizable, Sidebar/nav, ScrollArea, Tooltip | docs/board/chat/presence | confirmed/pending, reconnect, authz |
| W10 | profile/standalone | Card, Avatar, Badge, AspectRatio | portfolio/profile renderer | visibility, media failure, standalone shell |

## 6. Responsive Mapping

| 범위 | 설계 시스템 규칙 | 검증 |
|---|---|---|
| `<768` | 390 대표 캡처는 제외하지만 639/767 경계 probe를 유지한다. 기존 mobile code의 유지·제거는 소비자·의도·영향 증거로 판정한다. | overflow, hidden action, focus, 보안·데이터 노출 |
| `768×1024` | 승인된 태블릿 대표 기준선. nav, form, dialog, cards, live panels가 잘리거나 겹치지 않아야 한다. | 모든 운영 의도 route 정상 상태 |
| `639/640` | Tailwind `sm` 경계. 390 대체 대표 화면이 아니라 below-md 전환 probe다. | nav, cards, action, focus 유실 |
| `767/768` | mobile/tablet 경계. 767은 경계 관찰값이며 390 snapshot 대체가 아니다. | overflow, hidden action, focus loss |
| `1023/1024` | Tailwind `lg` 경계 | column/sidebar/nav 전환 |
| `1279/1280` | Tailwind `xl` 경계 | max-width, gutters, dense panels |
| `1440×900` | 승인된 데스크톱 대표 기준선 | 모든 운영 의도 route 정상 상태 |

`sm=640`, `2xl=1536`은 현재 Tailwind 사실이지만 대표 screenshot 조합으로 자동 추가하지 않는다. 새로운 custom breakpoint를 추가하면 별도 시각 변경 승인이 필요하다.

## 7. 다크 테마 제거 매핑

### 7.1 제거 대상

| 대상 | 관찰 근거 | 제거 완료 조건 |
|---|---|---|
| `next-themes` dependency | `web/package.json` | runtime/import/lock 소비자 0 |
| shared `ThemeProvider` | `web/components/shared/theme-provider.tsx` | root wrapper 제거, hydration 정상 |
| root theme configuration | `defaultTheme="system"`, `enableSystem` | OS theme 영향 0 |
| `.dark` token block | `web/app/globals.css` | light `:root`만 권한 |
| Tailwind dark mode config | `darkMode: ["class"]` | dark variant 생성 경로 제거 |
| safelist dark variants | `variants: ["dark", "hover"]` | dark safelist 제거 |
| `dark:*` utility | 57개 파일 / 549회 snapshot | inventory difference 0 |
| prose/editor dark mode | `dark:prose-invert`, editor theme references | light editor/prose만 render |
| dark-aware toast | theme consumer 조사 | light fixed 결과 |
| stored theme/class | runtime/storage/HTML 조사 | theme 선택 잔여 소비자 0 |

### 7.2 제거 순서

1. machine-readable consumer inventory와 light baseline을 고정한다.
2. component별 dark class를 제거하되 light class는 변경하지 않는다.
3. `.dark` tokens, safelist, Tailwind dark config를 제거한다.
4. theme provider와 dependency를 제거한다.
5. OS dark, 저장된 `theme=dark`, 초기 SSR/hydration 조건에서 light 결과가 동일함을 검증한다.
6. `rg` 기반 잔여 참조, build, visual regression, keyboard/axe를 통과한다.

롤백은 제거 전 Git tag/브랜치와 동일 commit의 baseline manifest를 사용한다. live source에 호환 debris를 남겨 롤백 수단으로 삼지 않는다.

## 8. Global CSS와 Feedback 권한

### 8.1 CSS 권한 후보

- `web/app/layout.tsx`는 `./globals.css`를 직접 import한다.
- `web/app/globals.css`는 브랜드 token, animation, utility를 포함한다.
- `web/styles/globals.css`는 별도의 기본 token 집합과 dark block을 가지며 현재 root import가 확인되지 않았다.

따라서 `web/app/globals.css`를 즉시 최종 권한으로 선언하는 것이 아니라, 전체 import·build consumer를 검사한 뒤 다음 기준으로 판정한다.

1. `web/styles/globals.css` 소비자 0이면 removal candidate.
2. 소비자가 있으면 light 결과를 app CSS로 통합하고 집합 차이 0을 확인한다.
3. 중복 dark token은 dark 제거 작업과 함께 삭제한다.
4. light token 값이 다르면 임의 선택하지 않고 실제 route screenshot의 권한과 사용자 승인을 따른다.

### 8.2 Toast 권한 후보

root에는 shadcn `Toaster`와 Sonner `Toaster`가 함께 mount된다. 두 체계가 반드시 결함이라는 뜻은 아니지만, 다음을 조사한다.

- 각각의 call-site와 중요도
- 같은 사건의 중복 표시 여부
- 오류가 toast만으로 표현되는지
- viewport offset과 helper/하단 navigation 충돌
- accessibility live region 중복

하나로 수렴할 때는 카피·위치·지속 시간·action·screen-reader 결과의 동등성을 증명한다. 증거 없이 하나를 삭제하지 않는다.

## 9. Source-to-Target 분류 규칙

| 분류 | 적용 조건 | 산출물 |
|---|---|---|
| retain | light 결과·의미·접근성이 승인 계약 충족 | consumer와 기준 test |
| refactor | 의미는 유지하지만 구조·중복·타입·testability 개선 필요 | 동등성 test + diff 0 |
| replace | 현 구현이 unsafe/incomplete이고 새 구현이 계약을 충족 | migration/cutover/rollback |
| remove | 소비자 0 또는 승인된 기능 폐기, 대체/영향 증거 존재 | 잔여 참조 0 + build/E2E |
| change approval | 눈에 보이는 결과나 운영 기능 의미가 달라짐 | 문제 증거 + 최소안 + 사용자 승인 |

## 10. Design System 합격 증거

- light token snapshot과 주요 primitive visual fixture
- W1~W10 × `768×1024`/`1440×900` 대표 화면
- R001~R062 manifest 집합 차이 0
- dark consumer inventory 잔여 0
- OS dark/storage dark에서도 light screenshot 일치
- duplicated CSS/toast 소비자·처분 대장
- 키보드 핵심 여정과 적용 가능한 `axe-core` critical·serious 0
- 승인된 눈에 보이는 변경 목록 또는 승인되지 않은 시각 diff 0
