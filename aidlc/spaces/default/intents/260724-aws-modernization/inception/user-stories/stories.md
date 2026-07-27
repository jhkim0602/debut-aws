# AWS Debut 최소 현대화 스토리 맵

## 1. 목적과 사용법

이 스토리 맵은 이미 구현된 제품 기능을 다시 상세 설계하지 않는다.
`requirements.md`의 사용자 가치와 품질 계약을 canonical CodeKB
`aidlc/spaces/default/codekb/aws-debut/business-overview.md`,
`aidlc/spaces/default/codekb/aws-debut/component-inventory.md`와
`team-practices.md`에 연결하여 리팩터링·AWS 마이그레이션 중 회귀와
무근거 레거시 보존을 막는 최소 추적 장치다.

- **총 스토리**: 18개
- **사용자 가치 스토리**: 11개
- **Enabler 스토리**: 7개
- **MVP 경계**: Delivery Planning에서 확정한다. 여기의 MoSCoW는 전체 현대화 완료 기준의 우선순위다.
- **미확인 레거시**: 사용자 스토리에서 제외한다. 기준선·소비자 추적·처분 게이트에서는 계속 관리한다.
- **크기 해석**: 이 18개는 구현 완료를 직접 일정화하는 1~3일 스토리가 아니라 **Delivery Planning 입력용 보호·전환 capability envelope**다. 기존 기능 백로그를 재작성하지 않기 위한 최소 추적 단위다.
- **필수 세분화 출구 조건**: 각 envelope는 일정 편입 전에 독립 검증 가능한 1~3일 수직 Bolt로 분해되어야 한다. 분해가 끝나기 전에는 `Small`·`Estimable` 또는 Construction-ready로 판정할 수 없다.
- **INVEST 해석**: `Independent / Negotiable / Valuable / Testable`은 이 문서에서 검토하고, `Estimable / Small`은 Delivery Planning의 Bolt 분해 결과로만 통과한다.

## 2. 공통 보호·검증 계약

### 2.1 화면·상태·접근성 계약

UI가 있는 US-01~11은 다음 계약을 공통 상속한다. 새 화면이나 기능을 추가하는 계약이 아니라 승인된 경험을 잃지 않기 위한 합격 기준이다.

1. EN-01에서 승인한 `경로 × 실제 CSS breakpoint 기반 데스크톱·태블릿·모바일 × 적용 가능 상태` 기준선을 사용한다.
2. 적용 가능 상태에는 정상·로딩·빈 상태·오류·권한 거부·부분 결과·연결 끊김·재시도 상태가 포함된다. 미적용 상태는 근거와 승인자가 있는 `N/A`로 기록한다.
3. 각 상태는 성공과 시각적·의미적으로 구별되고 사용 가능한 다음 행동을 제공한다. 저장·동기화·공급자 처리가 확인되지 않은 결과를 완료 또는 정상 빈 상태로 표시하지 않는다.
4. CI 고정 Chromium의 승인 뷰포트에서 키보드만으로 핵심 동작을 완료하고, 논리적·가시적 포커스와 키보드 함정 0건을 확인한다.
5. 적용 가능한 WCAG 2.1 A/AA `axe-core` 규칙의 `critical`·`serious` 위반은 0건이어야 한다. 비동기·오류·권한·연결 상태는 색만이 아닌 텍스트 또는 아이콘으로 구별하고 보조기술이 인지할 수 있어야 한다.
6. 가시적 상호작용 변경이 필요하면 UI/UX 변경 승인 계약을 거친다. Firefox·WebKit은 권고 결과와 차단 판단을 기록한다.

### 2.2 결정적 시험 계약

모든 스토리와 수용 기준은 다음 시험 계약을 공통 상속한다.

1. Given은 버전이 지정된 결정적 합성 fixture·seed·데이터셋을 식별하며 실제 개인정보 검사 결과는 0건이어야 한다. 실제 데이터 징후가 있으면 실패하고 별도 개인정보 게이트까지 중단한다.
2. `Dependencies`는 전달·구현 선행 조건일 뿐 시험 실행 순서가 아니다. 각 스토리는 합성 fixture로 선행 상태를 만들고 단독·반복·순서 무관 실행이 가능해야 한다.
3. `승인된 / 기준선 / 계약 / 동등 / 일관`이라는 표현은 버전이 고정된 경로·상태 대장, 오류 카탈로그, 데이터 invariant 또는 POC scorecard를 참조해야 한다.
4. Then은 기대·실제 집합 차이, 상태 hash, 중복 수, 오류 코드, mutation 수 또는 target-vs-actual처럼 관측 가능한 판정값을 남겨야 한다.
5. 실패 Then은 데이터 mutation 0건, transport별 안정 오류 코드·봉투, 상관 ID와 성공과 구별되는 UI 상태를 함께 확인한다. 로그 존재만으로 권한·복구 성공을 판정하지 않는다.

### 2.3 수직 슬라이스별 전환 종료 계약

활성 구현을 교체하는 모든 사용자·Enabler 스토리는 최종 EN-07까지 레거시를 미루지 않고 다음을 자체 완료 조건으로 상속한다.

1. 소비자·작성자와 실제 배포물 포함 여부 추적
2. 데이터 source of truth와 cutover 경계 지정
3. 동등성·데이터 이행 검증
4. 수치형 롤백 트리거와 롤백 결정 가능 시간 기록
5. 승인된 교체 레거시를 해당 슬라이스 완료 시 활성 소스·문서·설정·배포물에서 제거

EN-07은 대규모 일괄 정리가 아니라 미처분 후보 0건, 보관 태그·브랜치와 포트폴리오 증거를 확인하는 최종 감사다.

## 3. 스토리 맵과 전달 순서

| 순서 | 묶음 | 스토리 |
|---:|---|---|
| 0 | 기준선 | EN-01 |
| 1 | 인증·프로필 워킹 스켈레톤 | US-01, EN-03, EN-05 |
| 2 | 초기 고위험 POC 병행 | EN-02 |
| 3 | 경력·프로필·커뮤니티 | US-02, US-03, US-04, US-05 |
| 4 | 크롤러·콘텐츠 | US-06, US-07 |
| 5 | 실시간 워크스페이스 | US-08, US-09 |
| 6 | AI 면접 | US-10, US-11 |
| 상시 | 데이터·품질·운영·종료 | EN-04, EN-06, EN-07 |

`FR-OPS-007`의 순서는 포트폴리오 전달 우선순위이지 컴포넌트의 기술적 선행 의존성이 아니다. 독립 수직 슬라이스와 POC는 계약이 허용하는 범위에서 병렬 실행할 수 있다.

## 4. 사용자 가치 스토리

### US-01. 로그인과 프로필 워킹 스켈레톤

**Story:** 경력 개발자·구직자로서, 승인된 UI에서 안전하게 로그인하고 내 프로필을 확인하고 싶다. 그래야 현대화된 UI→API→DB→공유 AWS 실행 환경 경로가 내 사용자 경험을 바꾸지 않았음을 믿을 수 있다.

- **Priority:** Must Have
- **Trace:** FR-IAM-001~006, FR-CAR-001, FR-OPS-006, NFR-UX-001~003
- **Components:** WEB-01~04, WEB-09, WEB-13
- **Dependencies:** EN-01. 최소 HTTP 신원·DB·공유 환경·텔레메트리·롤백 thin slice는 이 스토리가 직접 소유하며 EN-03·EN-05 전체 완료를 선행 요구하지 않는다.
- **Acceptance Criteria:**
  - Given 승인된 합성 계정과 기준 UI가 있을 때, When 로그인과 프로필 조회를 완료하면, Then 승인된 화면·세션·프로필 의미가 격리된 검증과 공유 AWS 환경에서 동일하고 텔레메트리로 추적된다.
  - Given 위조·만료·누락된 신원이 있을 때, When 보호 경로를 요청하면, Then 데이터 변경 없이 안정된 인증 오류와 재로그인 행동을 제공한다.
  - Given 공유 환경 배포가 실패했을 때, When 롤백을 실행하면, Then 이전 아티팩트와 프로필 여정이 복구되고 결과 보고서가 인간 승인을 기다린다.
- **INVEST:** I/N/V/T는 충족한다. E/S는 로그인·프로필·배포를 각각 1~3일 Bolt로 분해·추정하기 전까지 미충족이다.

### US-02. 승인된 경력 정보 보호

**Story:** 경력 개발자·구직자로서, 승인된 프로필·경력 조회와 변경 흐름을 계속 사용하고 싶다. 그래야 내부 구조가 바뀌어도 내 데이터 의미와 익숙한 경험을 잃지 않는다.

- **Priority:** Must Have
- **Trace:** FR-CAR-001, FR-CAR-005, FR-DAT-003~005, NFR-SEC-001
- **Components:** UI-01, WEB-02, WEB-13
- **Dependencies:** US-01, EN-04
- **Acceptance Criteria:**
  - Given 경로별로 승인된 경력 작업 목록이 있을 때, When 해당 작업을 수행하면, Then UI·API·데이터 결과가 기준선과 동등하다.
  - Given 승인되지 않은 작업 또는 타 사용자 데이터 요청일 때, When 요청하면, Then 기능을 새로 추정하지 않고 권한 또는 계약 오류로 거부한다.
  - Given 저장 실패가 발생할 때, When 사용자가 결과를 확인하면, Then 성공처럼 보이는 빈 상태가 아니라 복구 가능한 명시적 오류를 본다.
- **INVEST:** I/N/V/T는 승인 작업과 자동 시험으로 충족한다. E/S는 승인 작업별 1~3일 Bolt 분해 전까지 미충족이다.

### US-03. 이력서·자소서·포트폴리오·채용 준비 보호

**Story:** 경력 개발자·구직자로서, 승인된 이력서·자소서·포트폴리오·채용공고 관리와 URL 가져오기 흐름을 계속 사용하고 싶다. 그래야 현대화가 핵심 구직 준비 가치와 문서 간 연결을 훼손하지 않는다.

- **Priority:** Must Have
- **Trace:** FR-CAR-002~004, FR-IAM-001, NFR-UX-005
- **Components:** UI-01, UI-04, UI-06, AI-05, WEB-02
- **Dependencies:** US-01, EN-01, EN-04
- **Acceptance Criteria:**
  - Given 승인된 합성 경력 데이터가 있을 때, When 이력서와 자소서를 작성·AI 보조·저장하고 채용공고에 연결하면, Then 문항·source resume·target posting·active 상태와 명시적 오류가 기준선대로 보존된다.
  - Given 포트폴리오를 생성·편집·취소·내보내기·게시할 때, When 새로고침·실패·익명 접근을 포함한 보호 여정을 실행하면, Then durable 상태를 복구하고 게시되지 않은 source·asset·draft를 노출하지 않는다.
  - Given 승인된 채용공고 URL과 합성 문서가 있을 때, When URL draft를 검토·저장하고 폴더·즐겨찾기·일정·첨부·면접 사전입력을 사용하면, Then 사용자 확인 없는 덮어쓰기 없이 출처·소유권·snapshot과 현재 UI 의미가 유지된다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 이력서·자소서·포트폴리오·채용공고 capability를 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### US-04. 게시글·댓글 권한 보호

**Story:** 커뮤니티 참여자로서, 승인된 게시글·댓글 흐름을 내 권한 범위에서 사용하고 싶다. 그래야 리팩터링 후에도 콘텐츠 참여와 소유권이 안전하게 유지된다.

- **Priority:** Must Have
- **Trace:** FR-COM-001, FR-IAM-002~004
- **Components:** UI-02, WEB-02
- **Dependencies:** US-01, EN-03
- **Acceptance Criteria:**
  - Given 승인된 콘텐츠 작업과 로그인 사용자가 있을 때, When 읽기 또는 변경을 수행하면, Then 기준선 동작과 소유권 규칙을 충족한다.
  - Given 타인의 콘텐츠 또는 승인되지 않은 작업일 때, When 변경을 시도하면, Then 서버가 거부하고 감사 가능한 오류를 남긴다.
  - Given 같은 콘텐츠에 동시 변경이 있을 때, When 처리가 끝나면, Then 승인된 변경 한 건만 반영되거나 안정된 conflict로 거부되고 UI·API·DB가 같은 결과를 보이며 lost update·중복 mutation은 0건이다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 게시글·댓글 작업을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### US-05. 스쿼드·알림 상태 보호

**Story:** 커뮤니티 참여자로서, 승인된 스쿼드 참여와 알림 상태를 일관되게 사용하고 싶다. 그래야 중복·권한 누출 없이 팀 활동을 확인할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-COM-002~004, FR-IAM-004
- **Components:** UI-02, UI-05, WEB-02
- **Dependencies:** US-01, EN-03, EN-04
- **Acceptance Criteria:**
  - Given 승인된 멤버십 상태 전이가 있을 때, When 참여 행동을 수행하면, Then 허용된 다음 상태가 한 번만 저장된다.
  - Given 활동 알림이 발생할 때, When 알림을 조회·처리하면, Then 대상 사용자에게만 중복 없이 보인다.
  - Given 미확인 스쿼드·알림 동작일 때, When 구현 범위를 정하면, Then 신규 스토리로 추정하지 않고 처분 대장에 둔다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 스쿼드 상태 전이와 알림을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### US-06. 최신 기술 콘텐츠 탐색

**Story:** 콘텐츠 탐색자로서, 최신성과 출처가 확인된 기술 블로그·개발 행사 콘텐츠를 중복 없이 보고 싶다. 그래야 신뢰할 수 있는 정보를 탐색할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-CRW-001, FR-CRW-004~006, FR-IAM-001
- **Components:** UI-08, CR-01~06
- **Dependencies:** EN-04. US-07의 스케줄러 없이도 고정된 합성 정규화 콘텐츠로 독립 검증한다.
- **Acceptance Criteria:**
  - Given 승인된 출처의 합성·공개 콘텐츠가 있을 때, When 목록과 상세를 열람하면, Then 정규화·중복 제거·최신성 상태가 계약대로 보인다.
  - Given AI 보강이 실패했을 때, When 원본 수집이 성공하면, Then 원본을 잃지 않고 미처리 상태를 명시한다.
  - Given 수집이 허용되지 않거나 구조가 깨진 출처일 때, When 처리하면, Then 해당 출처를 비활성화하고 다른 콘텐츠를 오염시키지 않는다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 콘텐츠 표면과 수집 계약을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### US-07. 크롤러 정기 실행과 복구

**Story:** 운영자로서, 크롤러를 매일 안전하게 실행하고 실패한 항목만 통제해 재처리하고 싶다. 그래야 콘텐츠 최신성을 유지하면서 중복과 숨은 실패를 방지할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-CRW-002~005, NFR-OPS-004~006
- **Components:** CR-01~09
- **Dependencies:** EN-04, EN-05, EN-06
- **Acceptance Criteria:**
  - Given 정기 일정이 활성화됐을 때, When 같은 배치를 재실행하면, Then 중복 없이 같은 최종 결과를 만든다.
  - Given 일시적 외부 실패일 때, When 재시도 한도를 소진하면, Then 실패 레코드를 격리하고 정상 배치는 완료한다.
  - Given 운영자가 재처리·과거 보충을 실행할 때, When 완료되면, Then 권한·감사·수집·실패·최신성 지표가 남는다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 일정·재처리·격리를 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### US-08. 권한 있는 워크스페이스 입장

**Story:** 워크스페이스 협업자로서, 내가 멤버인 방에 검증된 신원으로만 입장하고 싶다. 그래야 다른 공간이나 사용자로 가장한 접근으로부터 협업 데이터를 보호할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-COL-001, FR-IAM-003~005, NFR-SEC-001
- **Components:** RT-01~06, WEB-02
- **Dependencies:** EN-02, EN-03
- **Acceptance Criteria:**
  - Given 유효한 사용자와 멤버십이 있을 때, When Socket.IO·Yjs 방에 연결하면, Then 같은 검증 주체로 허용된 방에만 입장한다.
  - Given 위조 사용자 ID·만료 세션·비회원일 때, When 입장이나 변경을 시도하면, Then 방 참여 전에 거부한다.
  - Given 연결 중 권한이 철회됐을 때, When 다음 보호 요청 또는 실시간 재인증 중 먼저 오는 시점이 도달하면, Then 추가 room event·subscription·mutation을 0건으로 차단하고 명시적 종료 상태를 제공한다.
- **INVEST:** I/N/V/T는 입장·재인증 계약으로 충족한다. E/S는 프로토콜별 1~3일 Bolt 분해 전까지 미충족이다.

### US-09. 협업 변경 보존과 재연결

**Story:** 워크스페이스 협업자로서, 성공 확인을 받은 채팅·보드·문서 변경이 재연결 후에도 남아 있기를 원한다. 그래야 연결 장애에도 작업을 잃지 않는다.

- **Priority:** Must Have
- **Trace:** FR-COL-002~007, NFR-REL-005, NFR-UX-005
- **Components:** RT-03~08, WEB-02, WEB-13
- **Dependencies:** US-08, EN-02, EN-04, EN-06
- **Acceptance Criteria:**
  - Given 성공 확인된 변경이 있을 때, When 연결·프로세스를 강제로 끊고 다시 연결하면, Then 마지막 영구 상태가 복구된다.
  - Given 동시 Yjs 편집일 때, When 충돌이 발생하면, Then 승인된 병합 의미로 수렴하고 데이터가 손실되지 않는다.
  - Given 저장·동기화 실패일 때, When 클라이언트가 응답을 받으면, Then 안정된 오류와 상관 ID를 받고 성공으로 표시하지 않는다.
  - Given 연결 끊김 또는 재동기화 중일 때, When 사용자가 화면을 보면, Then 연결 상태·마지막 확인 상태·확인되지 않은 변경을 구별하고 안전한 재시도 또는 복구 행동만 제공한다.
  - Given 연결이 끊기거나 timeout이 발생했을 때, When 일시 상태를 정리하면, Then presence·typing·audio 상태는 제거되고 영구 저장·복구 데이터와 섞이지 않는다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 채팅·보드·Yjs·복구를 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### US-10. AI 면접 준비와 진행

**Story:** 경력 개발자·구직자로서, 승인된 합성 이력서·채용 정보로 면접을 시작하고 텍스트·음성 턴을 안전하게 진행하고 싶다. 그래야 현대화 후에도 핵심 연습 흐름을 사용할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-INT-001~003, FR-INT-006~007
- **Components:** UI-03, WEB-06, AI-01~10
- **Dependencies:** EN-02, EN-03, EN-04
- **Acceptance Criteria:**
  - Given 승인된 합성 입력과 검증된 사용자일 때, When 면접을 준비·시작하면, Then 세션·턴·사용자 소유권이 일관되게 연결된다.
  - Given 위조 신원 또는 타 사용자 세션일 때, When HTTP·WebSocket 요청을 보내면, Then 데이터 변경 전에 거부한다.
  - Given 승인된 AI·음성 공급자 계약일 때, When 한국어 면접 턴을 실행하면, Then POC에서 승인한 기능·지연·비용 범위의 결과를 제공한다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 준비·시작·턴을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### US-11. AI 면접 장애 복구와 보고서

**Story:** 경력 개발자·구직자로서, AI·음성·보고서 장애에도 확인된 진행을 보존하고 다시 이어가고 싶다. 그래야 외부 공급자 실패로 면접 전체를 잃지 않는다.

- **Priority:** Must Have
- **Trace:** FR-INT-003~005, FR-INT-008, NFR-PERF-005
- **Components:** AI-03, AI-07~11, UI-03
- **Dependencies:** US-10, EN-02, EN-04, EN-06
- **Acceptance Criteria:**
  - Given 확인된 대화와 진행 상태가 있을 때, When AI·음성 공급자가 실패하면, Then 진행과 현재 맥락을 보존하고 명시적 degraded 상태를 보여주며, 검증된 세션·공급자 계약에서 안전한 텍스트·재시도·나중에 이어하기만 활성화하고 사용할 수 없는 행동은 이유를 설명한다.
  - Given 보고서 작업이 실패했을 때, When 허가된 재시도를 실행하면, Then 중복 보고서 없이 상태와 결과를 복구한다.
  - Given 원본 음성 처리가 끝났을 때, When DB·object storage·로그를 검사하면, Then 원본 음성은 0건이고 대화·보고서는 즉시 삭제와 보존 만료 삭제를 구분한 사용자 삭제·백업·로그 수명주기 계약을 따른다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 장애·재시도·보고서·보존을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

## 5. Enabler 스토리

### EN-01. 보호 기준선과 의도 승인

**Story:** 운영자로서, 62개 경로와 실제 breakpoint의 데스크톱·태블릿·모바일 상태 및 핵심 계약을 승인된 기준선으로 고정하고 싶다. 그래야 리팩터링이 기존 사용자 가치를 바꾸었는지 객관적으로 판정할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-BAS-001~005, FR-SUC-001~002, NFR-UX-001~005
- **Components:** WEB-01, UI-01~10, W-01~05
- **Dependencies:** None
- **Acceptance Criteria:**
  - Given 정적 62개 소스 경로와 런타임에서 확인한 경로가 있을 때, When 실제 CSS breakpoint와 적용 가능한 상태를 연결하면, Then 소스·런타임 경로 집합 및 `경로×뷰포트×상태` 집합 차이가 0이고 각 항목은 `OBSERVED / UNVERIFIED / ACCESSIBILITY TARGET / CHANGE-APPROVAL REQUIRED / 승인된 N/A` 중 하나로 판정된다.
  - Given 실패·미완성·미확인 동작일 때, When 기준선을 분류하면, Then 정상 동작으로 미화하지 않고 결함 또는 처분 후보로 기록한다.
  - Given 기준선 승인이 없을 때, When 제품 변경을 시도하면, Then Construction 진입을 차단한다.
  - Given 핵심 여정과 고정 Chromium이 있을 때, When 접근성·상태 기준선을 검증하면, Then 키보드 핵심 동작 완료, 키보드 함정 0건, `axe-core` critical·serious 0건과 Firefox·WebKit 권고 결과를 증거 대장에 기록한다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 경로·계약·데이터 기준선을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### EN-02. 고위험 AI·음성·실시간 POC

**Story:** 운영자로서, AI·음성과 실시간 협업의 프로그램 중단 가능성이 큰 가정을 초기에 같은 합성 계약으로 검증하고 싶다. 그래야 낮은 위험 기능을 전달하면서도 후반의 설계 실패를 예방할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-INT-007, FR-OPS-008, ASM-005~006
- **Components:** AI-03, AI-09~10, RT-01~08, EXT-03~06
- **Dependencies:** EN-01
- **Acceptance Criteria:**
  - Given 동일한 한국어·장애·재연결 합성 시나리오가 있을 때, When 후보를 POC하면, Then 기능 동등성·지연·비용·보안·운영 결과를 같은 표로 비교한다.
  - Given 후보 실행 전일 때, When POC scorecard를 승인하면, Then 기능 동등성·한국어 품질·지연·실패·복구·보안·운영 부담·비용의 측정법·하드 게이트·결정권자·버전을 고정하고 미확정 항목은 `PENDING/BLOCKED`로 남긴다.
  - Given 후보가 하드 게이트에 실패했을 때, When 결정을 기록하면, Then 무근거 교체하지 않고 유지·대체·재검토 조건을 ADR에 남긴다.
  - Given POC가 시간 제한을 넘을 때, When 중단 기준에 도달하면, Then 전체 구현으로 확장하지 않고 미확실성과 다음 결정을 기록한다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 AI·음성과 실시간 POC를 각각 시간 제한 1~3일 Bolt로 분해하기 전까지 미충족이다.

### EN-03. 하나의 검증된 사용자·서비스 주체

**Story:** 보호된 사용자로서, HTTP·WebSocket·Socket.IO·Yjs와 내부 서비스 호출이 같은 검증된 신원과 권한을 사용하기를 원한다. 그래야 경계가 달라도 다른 사용자로 가장하거나 권한을 우회할 수 없다.

- **Priority:** Must Have
- **Trace:** FR-IAM-002~006, FR-COL-005, NFR-SEC-001~006
- **Components:** WEB-03~04, AI-02~04, RT-01~08
- **Dependencies:** US-01, EN-02. US-01에서 증명한 최소 HTTP 주체를 WebSocket·Socket.IO·Yjs와 서비스 경계로 확장한다.
- **Acceptance Criteria:**
  - Given 승인된 사용자·서비스 주체 계약일 때, When 각 프로토콜 경계를 호출하면, Then 같은 subject·audience·권한 의미를 검증한다.
  - Given `x-user-id`, 클라이언트 주장 ID 또는 재생된 내부 비밀만 있을 때, When 보호 작업을 시도하면, Then 거부한다.
  - Given 민감·운영 작업일 때, When 완료 또는 실패하면, Then 행위자·대상·결과·상관 ID가 감사 증거에 남는다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 프로토콜 경계별 1~3일 Bolt로 분해하기 전까지 미충족이다.

### EN-04. 단일 스키마 권한과 안전한 데이터 이행

**Story:** 보호된 사용자로서, 데이터 구조가 바뀌어도 승인된 관계·소유권·트랜잭션 의미가 유지되기를 원한다. 그래야 마이그레이션 중 데이터 손실이나 권한 누출이 발생하지 않는다.

- **Priority:** Must Have
- **Trace:** FR-DAT-001~005, NFR-REL-003~004, NFR-MNT-004
- **Components:** WEB-13, AI-11, RT-09, CR-05
- **Dependencies:** EN-01. 단일 스키마 권한은 워킹 스켈레톤과 병행 설계할 수 있으며, 각 마이그레이션은 합성 fixture로 독립 검증한다.
- **Acceptance Criteria:**
  - Given 단일 스키마·마이그레이션 권한이 승인됐을 때, When follower schema·런타임 DDL·별도 SQL을 처리하면, Then 생성·검증되거나 제거된 한 경로로 수렴한다.
  - Given 기존 합성 데이터가 있을 때, When 순방향 이행과 롤백·보상을 리허설하면, Then 관계·소유권·트랜잭션 결과가 기준선과 동등하다.
  - Given 사용자 삭제 또는 보존 만료일 때, When 수명주기를 실행하면, Then 관련 데이터와 백업·로그가 승인 정책을 따른다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 스키마 권한·이행·삭제·보존을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### EN-05. 재현 가능한 AWS 전달 경로

**Story:** 운영자로서, 동일한 불변 아티팩트를 격리된 조건에서 검증하고 승인된 경우에만 하나의 공유 AWS 환경에 배포하고 싶다. 그래야 장기 키·수동 드리프트·검증되지 않은 배포를 피할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-OPS-001~004, NFR-OPS-001~003, NFR-SEC-002~005
- **Components:** W-01~05, versioned delivery automation, AWS shared environment
- **Dependencies:** US-01. 워킹 스켈레톤에서 증명한 최소 공유 환경 전달 경로를 불변 아티팩트·격리 검증·승인·rollback 계약으로 성숙시킨다.
- **Acceptance Criteria:**
  - Given versioned delivery automation과 서비스·자원별 AWS 역할이 있을 때, When 배포하면, Then OIDC 단기 자격·최소 권한·IaC를 사용하고 EKS 및 복제된 dev/staging/production-like 자원은 0개다.
  - Given 승인된 integration candidate일 때, When pipeline을 실행하면, Then 한 번 만든 digest·SBOM 연결 아티팩트를 격리된 검증 창 또는 ephemeral test resource에서 검증하고 같은 digest만 공유 환경 배포 후보로 만든다. Git trigger와 merge 방식은 승인된 CI Pipeline 결정을 따른다.
  - Given 공유 환경 배포 요청일 때, When 독립 검토·CI·격리 검증·보안·마이그레이션·backup/restore·rollback 증거가 하나라도 실패하면, Then 배포를 중단한다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 OIDC·IaC·빌드·격리 검증·배포·rollback을 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### EN-06. 관측·품질·복구 합격 게이트

**Story:** 운영자로서, 핵심 여정의 성능·가용성·보안·품질과 복구 상태를 같은 증거로 확인하고 싶다. 그래야 악화된 현대화를 단순히 “배포됨”으로 승인하지 않는다.

- **Priority:** Must Have
- **Trace:** FR-OPS-005, FR-SUC-001~004, NFR-PERF, NFR-REL, NFR-SEC, NFR-MNT, NFR-OPS
- **Components:** W-01~05, AWS observability, CI quality gates
- **Dependencies:** EN-01, EN-05
- **Acceptance Criteria:**
  - Given 핵심 여정과 승인된 SLI·NFR 프로필이 있을 때, When 격리된 pre-deployment 검증을 실행하면, Then 로그·지표·추적·상관 ID와 pass/fail 결과가 연결된다.
  - Given 배포·데이터·서비스 장애 시나리오일 때, When 롤백·복원 훈련을 실행하면, Then RTO 4시간·RPO 24시간과 데이터 무결성을 충족한다.
  - Given M1 기준선과 M2 전 승인 목표가 있을 때, When 최종 결과를 비교하면, Then 보호 여정 100%, 시각 차이 0, 워크로드별 커버리지 80%, 미승인 신규 Critical·High 0과 목표-실적 판정을 제공한다.
  - Given `requirements.md`의 모든 NFR ID가 있을 때, When 검증 대장을 생성하면, Then 각 ID에 `target / actual / evidence / status / deployment_scope / date`가 있고 미보고 ID는 0건이다. 하나라도 `FAIL/PENDING`이거나 독립 검토·롤백 증거가 없으면 공유 환경 배포는 fail-closed한다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 관측·부하·보안·복구·목표 비교를 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

### EN-07. 검증된 레거시 종료와 포트폴리오 인수

**Story:** 운영자로서, 사용처가 없거나 교체된 레거시를 활성 트리·배포물에서 제거하고 전환 근거를 하나의 사례로 인수하고 싶다. 그래야 낡은 호환 코드 없이 새 구조를 운영하고 선택 이유를 설명할 수 있다.

- **Priority:** Must Have
- **Trace:** FR-LEG-001~005, FR-COL-007, FR-OPS-009, FR-SUC-004
- **Components:** AI-02·04, RT-05·08·10, CR-07, W-05와 전체 배포물
- **Dependencies:** 모든 해당 사용자 스토리, EN-01~06
- **Acceptance Criteria:**
  - Given 각 수직 슬라이스가 §2.3의 전환 종료 계약을 수행했을 때, When 최종 처분 대장을 감사하면, Then 소비자·작성자·source of truth·cutover·동등성·이행·롤백·제거 증거가 없는 후보는 0건이다.
  - Given 삭제가 승인·실행됐을 때, When 활성 트리와 새 아티팩트를 검사하면, Then 테스트·디버그·가짜 인증·410/501·deprecated shim과 관련 활성 문서·설정이 남지 않는다.
  - Given 최종 인수일 때, When 포트폴리오를 검토하면, Then 문제→대안→결정→구현→검증→운영 결과와 Git 태그·보관 브랜치가 재현 가능하게 연결된다.
- **INVEST:** N/V/T는 충족한다. I/E/S는 후보군별 감사·처분·인수를 각각 1~3일 Bolt로 분해하기 전까지 미충족이다.

## 6. 요구사항→스토리→증거 대장

아래 대장은 `requirements.md`의 모든 FR/NFR ID를 최소 하나의 envelope와 수용 기준 또는 공통 계약에 연결한다. 자동 완전성 검사는 요구사항 ID 집합과 이 대장 ID 집합의 차이를 양방향 0으로 확인해야 한다. 각 Delivery Planning Bolt는 여기서 상속한 정확한 요구사항·컴포넌트·증거 참조를 유지한다.

| 소유 스토리·계약 | 정확한 요구사항 ID | 컴포넌트 | 대표 증거 |
|---|---|---|---|
| EN-01 AC1~4, §2.1 | FR-BAS-001, FR-BAS-002, FR-BAS-003, FR-BAS-004, FR-BAS-005, NFR-UX-001, NFR-UX-002, NFR-UX-003, NFR-UX-004, NFR-UX-005 | WEB-01, UI-01~10, W-01~05 | 경로×뷰포트×상태 대장, 시각·키보드·axe 결과 |
| US-01 AC1~3 | FR-IAM-001, FR-IAM-005, FR-CAR-001, FR-OPS-006 | WEB-01~04, WEB-09, WEB-13 | 워킹 스켈레톤 결과·롤백 보고서 |
| US-02 AC1~3 | FR-CAR-001, FR-CAR-005, FR-DAT-003, FR-DAT-004, FR-DAT-005 | UI-01, WEB-02, WEB-13 | 승인 작업·데이터 invariant·삭제 결과 |
| US-03 AC1~3 | FR-CAR-002, FR-CAR-003, FR-CAR-004 | UI-01, UI-04, UI-06, AI-05 | 이력서·자소서·포트폴리오·채용 URL/관리 계약 회귀 |
| US-04 AC1~3 | FR-COM-001 | UI-02, WEB-02 | 콘텐츠 권한·동시성 결과 |
| US-05 AC1~3 | FR-COM-002, FR-COM-003, FR-COM-004 | UI-02, UI-05, WEB-02 | 멤버십 상태·알림 중복·권한 결과 |
| US-06 AC1~3 | FR-CRW-001, FR-CRW-004, FR-CRW-006 | UI-08, CR-01~06 | 정규화·중복·출처·부분 결과 |
| US-07 AC1~3 | FR-CRW-002, FR-CRW-003, FR-CRW-005 | CR-01~09 | 스케줄·재시도·격리·최신성 지표 |
| US-08 AC1~3 | FR-COL-001, FR-IAM-003~005 | RT-01~06, WEB-02 | 프로토콜별 입장·철회·거부 행렬 |
| US-09 AC1~5 | FR-COL-002, FR-COL-003, FR-COL-004, FR-COL-005, FR-COL-006, FR-COL-007, NFR-REL-005 | RT-03~08, WEB-02, WEB-13 | 변경 ID·상태 hash·재연결·일시 상태 정리 |
| US-10 AC1~3 | FR-INT-001, FR-INT-002, FR-INT-003, FR-INT-006, FR-INT-007 | UI-03, WEB-06, AI-01~10 | 세션·턴·신원 계약과 POC scorecard |
| US-11 AC1~3 | FR-INT-003, FR-INT-004, FR-INT-005, FR-INT-008, NFR-PERF-005 | AI-03, AI-07~11, UI-03 | 장애 주입·재시도·보고서·보존 검사 |
| EN-02 AC1~4 | FR-OPS-008 | AI-03, AI-09~10, RT-01~08, EXT-03~06 | 버전 고정 POC scorecard·ADR |
| EN-03 AC1~3 | FR-IAM-002, FR-IAM-003, FR-IAM-004, FR-IAM-005, FR-IAM-006, FR-COL-005, NFR-SEC-001, NFR-SEC-002, NFR-SEC-003, NFR-SEC-004, NFR-SEC-005, NFR-SEC-006 | WEB-03~04, AI-02~04, RT-01~08 | 프로토콜별 신원·권한·감사 행렬 |
| EN-04 AC1~3 | FR-DAT-001, FR-DAT-002, FR-DAT-003, FR-DAT-004, FR-DAT-005, NFR-REL-003, NFR-REL-004, NFR-MNT-004 | WEB-13, AI-11, RT-09, CR-05 | 스키마 드리프트·이행·롤백·수명주기 |
| EN-05 AC1~3 | FR-OPS-001, FR-OPS-002, FR-OPS-003, FR-OPS-004, NFR-OPS-001, NFR-OPS-002, NFR-OPS-003, NFR-SEC-002, NFR-SEC-003, NFR-SEC-004, NFR-SEC-005 | W-01~05, delivery automation, AWS | OIDC·IaC·digest·SBOM·격리 검증·배포·rollback 증거 |
| EN-06 AC1~4, §2.2 | FR-OPS-005, FR-SUC-001, FR-SUC-002, FR-SUC-003, FR-SUC-004, NFR-PERF-001, NFR-PERF-002, NFR-PERF-003, NFR-PERF-004, NFR-PERF-005, NFR-REL-001, NFR-REL-002, NFR-REL-003, NFR-REL-004, NFR-REL-005, NFR-SEC-001, NFR-SEC-002, NFR-SEC-003, NFR-SEC-004, NFR-SEC-005, NFR-SEC-006, NFR-SEC-007, NFR-MNT-001, NFR-MNT-002, NFR-MNT-003, NFR-MNT-004, NFR-MNT-005, NFR-MNT-006, NFR-OPS-001, NFR-OPS-002, NFR-OPS-003, NFR-OPS-004, NFR-OPS-005, NFR-OPS-006, NFR-OPS-007 | W-01~05, 관측·CI 게이트 | 모든 NFR target-vs-actual 대장, 미보고 0 |
| EN-07 AC1~3, §2.3 | FR-LEG-001, FR-LEG-002, FR-LEG-003, FR-LEG-004, FR-LEG-005, FR-COL-007, FR-OPS-009 | AI-02·04, RT-05·08·10, CR-07, W-05 | 처분 대장·활성 아티팩트 검사·인수 증거 |
| PC-01 전달 순서 | FR-OPS-007 | 전체 story map | §3 전달 순서와 Delivery Plan |
| §2.1 공통 UI 계약 | NFR-UX-001~005 | UI-01~10, WEB-01 | 상태·접근성·브라우저 결과 |

추적 중복은 허용하지만 누락은 허용하지 않는다. `FR-CAR-005`, `FR-COL-007`, `FR-OPS-007`, `NFR-UX-004`는 각각 US-02, US-09·EN-07, PC-01, EN-01·§2.1에 명시적으로 연결된다.

## 7. 기술 의존성과 전달 순서

아래 그래프는 실제 구현을 막는 기술 선행 조건만 표현한다. §3의 경력·커뮤니티 → 콘텐츠 → 워크스페이스 → AI 면접은 가치 전달 우선순위이며 기술 의존성 화살표가 아니다.

```mermaid
flowchart LR
    B["EN-01 기준선"]
    S["US-01 워킹 스켈레톤"]
    P["EN-02 고위험 POC"]
    I["EN-03 통합 신원"]
    M["EN-04 데이터 이행"]
    D["EN-05 AWS 전달 성숙"]
    Q["EN-06 품질·복구 게이트"]
    U["US-02~11 수직 기능"]
    X["EN-07 최종 감사·인수"]

    B --> S
    B --> P
    B --> M
    S --> I
    S --> D
    P --> I
    I --> U
    M --> U
    D --> Q
    U --> X
    Q --> X
```

텍스트 대체 설명: EN-01 기준선은 워킹 스켈레톤·POC·데이터 이행을 연다. US-01은 최소 HTTP 신원과 공유 AWS 환경 전달 경로를 직접 증명한다. 이후 EN-03은 신원을 다른 프로토콜로 확장하고 EN-05는 격리 검증·배포·rollback 경로를 성숙시킨다. 사용자 수직 기능과 품질 게이트 결과가 EN-07 최종 감사·인수로 합류한다.

## 8. 최소 운용 원칙

1. 이 문서의 18개 스토리를 기존 페이지별 기능 백로그로 확장하지 않는다.
2. 경로별 세부 행동은 승인된 기준선과 계약 시험이 소유하며, 미확인 동작은 신규 스토리가 아니다.
3. 모든 envelope는 Delivery Planning에서 1~3일 Bolt로 분해·추정되기 전까지 `Small / Estimable / Construction-ready`가 아니다. 분해 과정은 사용자 가치와 수용 기준을 유지하고 새로운 제품 범위를 추가하지 않는다.
4. Enabler는 연결된 사용자·운영 결과와 검증 증거가 없는 순수 기술 활동을 정당화하지 않는다.
5. 모든 최종 스토리는 `requirements.md`의 요구사항, `business-overview.md`의 가치 흐름, `component-inventory.md`의 실제 표면과 `team-practices.md`의 전달·시험 규칙에 추적된다.

## 9. Application Design 변경 제어 — 2026-07-27

- `application-design-questions.md` Q3에 따라 US-01, EN-05, EN-06의
  staging/production-like 복제·승격 계약을 하나의 공유 AWS 환경,
  격리된 검증 창 또는 ephemeral test resource, 동일 digest 배포,
  human approval과 rollback 계약으로 대체했다.
- 사용자가 Git 전략 고정을 철회했으므로 EN-05는 `main`, branch,
  merge 또는 squash 방식을 전제하지 않는다. Git workflow 후보 선택은
  Delivery Planning, ruleset·required checks·merge 방식 구현은 CI Pipeline이
  소유한다.
- 스토리 수와 요구사항 ID 집합은 바꾸지 않았다. 변경 전 `## Review`
  내용은 당시 snapshot이며 변경 후 교차 일관성은 Application Design
  reviewer Iteration 2에서 재검증한다.

## Review

**Reviewer:** aidlc-product-lead-agent
**Iteration:** 1
**Verdict:** READY

**Rationale:** 사용자 지시대로 산출물은 페이지별 기능 백로그를 재구성하지 않고 5개 경량 행동 페르소나와 18개 보호·전환 capability envelope(US 11개, EN 7개)로 제한된다. 기계 검사에서 `requirements.md`와 §6 대장의 고유 FR/NFR 집합은 각각 99개였고 양방향 누락·추가는 0개였으며, 각 대장 행은 story/AC 또는 공통 계약, 컴포넌트와 판정 증거를 함께 연결한다. envelope는 `Estimable / Small / Construction-ready`를 주장하지 않고 Delivery Planning의 독립 검증 가능한 1~3일 Bolt 분해까지 명시적으로 유예한다.

### Findings

- **차단 발견 없음.** 미확인 레거시는 제품 의도로 승격되지 않으며, §2.3과 EN-07은 소비자·작성자, source of truth, cutover, 동등성·이행, 수치형 롤백과 활성 트리·배포물 제거 증거를 요구한다.
- **의존성 및 공통 계약 확인.** US-01은 EN-01만 선행 조건으로 두고 최소 HTTP 신원·DB·AWS staging·텔레메트리·롤백 thin slice를 직접 소유한다. §2.1~2.2는 모든 적용 가능 UI/state/accessibility 조건과 버전 고정 결정적 합성 시험을 상속하며, §2.3은 교체가 있는 각 slice의 전환 종료를 강제한다.
- **후속 실행 조건.** Delivery Planning은 18개 envelope를 새 제품 범위 없이 1~3일 수직 Bolt로 분해하고, 정확한 요구사항·수용 기준·증거 참조와 FR-OPS-007 전달 순서를 보존해야 한다. 특정 AWS 서비스 선택은 Application/Infrastructure Design과 승인된 POC까지 계속 유예한다.
- **Mob 합의 확인.** Design, Developer, Quality 기여 파일이 모두 존재하며 Round 2에서 각자의 기존 OBJECT를 해결된 것으로 확인했고 유지되는 dissent는 없다.
