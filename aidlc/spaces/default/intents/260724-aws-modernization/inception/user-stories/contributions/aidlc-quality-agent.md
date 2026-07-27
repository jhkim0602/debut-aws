**Collaborator:** aidlc-quality-agent

## Contribution

18개의 최소 보호·전환 스토리 구조는 유지할 수 있다. 다만 현재 초안은 스토리 수를 줄인 대신 일부 합격 계약을 `승인된`, `동등하다`, `일관된다`, `안전한`, `계약대로` 같은 외부 참조어에 맡기고 있어, 어떤 버전의 기준선·계약과 어떤 관측값으로 PASS/FAIL을 판정하는지 구현자와 QA가 추측할 여지가 있다. 새 스토리를 추가하기보다 아래 내용을 `stories.md`에 공통 품질 계약과 스토리별 보완으로 통합하는 것이 적절하다.

1. **모든 스토리에 적용되는 공통 검증 계약을 추가한다.**
   - 모든 Given은 결정적 합성 fixture/seed와 데이터셋 버전을 식별하고 실제 개인정보 검사 결과가 0건이어야 한다. 실제 데이터 징후가 발견되면 해당 실행은 실패하고 개인정보 게이트 전까지 중단한다.
   - `Dependencies`는 전달 순서일 뿐 시험 실행 순서가 아니다. 각 스토리는 자신의 합성 fixture로 선행 상태를 만들고 단독·반복·순서 무관 실행이 가능해야 한다.
   - `승인된/기준선/계약/동등/일관`을 사용하는 Then은 버전이 고정된 경로·상태 대장, 오류 카탈로그, 데이터 invariant 또는 POC scorecard를 이름으로 참조하고, 기대 집합과 실제 집합의 차이·상태 hash·중복 수·오류 코드처럼 관측 가능한 판정값을 남겨야 한다.
   - 실패 Then은 데이터 mutation 0건, 안정된 transport별 오류 코드·봉투, 상관 ID, 성공과 구별되는 UI 상태를 함께 검증한다. 로그의 존재만으로 권한·복구 성공을 판정하지 않는다.

2. **요구사항 추적을 완전성 검사 가능한 형태로 만든다.**
   - `requirements.md`의 모든 FR/NFR ID가 최소 하나의 스토리와 최소 하나의 수용 기준에 연결되는 `Requirement → Story → Acceptance Criterion/Evidence` 대장을 추가하고, 양쪽 ID 집합 차이 0을 완료 조건으로 둔다.
   - 현재 직접 추적이 빠지거나 문서 구조에만 암묵적으로 표현된 `FR-CAR-005`, `FR-COL-007`, `FR-OPS-007`을 각각 첫 전체 경력 묶음, 미사용 협업 레거시 처분, 스토리 맵 전달 순서의 명시적 Trace에 연결한다.
   - `US-09`는 Trace에 포함된 `FR-COL-004`를 실제로 판정하지 않는다. 연결 해제·timeout 시 presence/typing/audio 같은 일시 상태가 제거되고 영구 저장·재연결 복구 대상에 섞이지 않는 Given/When/Then을 추가한다.

3. **`EN-01`의 경로·뷰포트 보호를 완전한 관측 계약으로 강화한다.**
   - 정적 62개를 고정 진실로 가정하지 말고 런타임에서 확인한 source route 집합과 대조해 route 집합 차이 0을 먼저 판정한다.
   - 각 route를 실제 CSS breakpoint 기반 desktop/tablet/mobile 및 적용 가능한 정상·로딩·빈 상태·오류·권한 거부 상태에 연결하고, 미적용 상태는 근거와 승인자를 가진 `N/A`로 기록한다.
   - 승인된 정상 상태의 시각·상호작용 차이 0, 핵심 여정의 고정 Chromium 키보드 완료, `axe-core` WCAG 2.1 A/AA `critical`·`serious` 0을 증거 대장에 포함한다. Firefox/WebKit은 요구사항대로 권고 결과와 차단 판단을 기록한다.

4. **보안·동시성·복구 기준을 결과 중심으로 보완한다.**
   - `US-04`의 “일관된 최종 상태”는 동시 요청 후 승인된 변경 한 건만 반영되거나 안정된 conflict로 거부되고, UI/API/DB가 같은 결과를 보이며 lost update·중복 mutation이 0건인 것으로 구체화한다.
   - `US-08`의 “재인증 시점”은 다음 보호 요청 또는 실시간 재인증 중 먼저 오는 시점으로 고정하고, 그 뒤 추가 room event·mutation이 0건임을 확인한다.
   - `US-09`는 성공 확인된 변경의 식별자와 마지막 영구 상태 hash를 기록한 뒤 연결 종료와 프로세스 재시작을 각각 주입하여, 재연결 후 확인된 변경 손실 0건·중복 적용 0건·승인된 수렴 결과를 판정한다.
   - `US-11`은 원본 음성이 처리 완료 후 DB·object storage·로그에서 0건이고, 대화·보고서 삭제가 관계·소유권과 백업/로그 수명주기 계약을 지키는지 확인한다. 즉시 삭제 대상과 보존 만료 후 삭제 대상을 구분한다.
   - `EN-03`의 인증 행렬은 HTTP/WebSocket/Socket.IO/Yjs마다 owner/member, non-member, 다른 tenant/room, 위조 ID, 누락·만료·철회 credential을 포함하고 모든 거부가 subscription 또는 mutation 전에 일어나는지 검증한다.

5. **미확정 POC와 NFR을 거짓 PASS로 만들지 않는 게이트를 추가한다.**
   - `EN-02`와 `US-10`은 “POC에서 승인한 범위”만으로는 현재 PASS/FAIL을 작성할 수 없다. 후보 실행 전 기능 동등성, 한국어 품질, 지연, 실패/복구, 보안, 운영 부담, 비용의 측정법·하드 게이트·결정권자·scorecard 버전을 고정하고, 미확정 항목은 PASS가 아니라 `PENDING/BLOCKED`로 남긴다.
   - `EN-06`은 단순히 “승인된 SLI·NFR 프로필”을 참조하지 말고 모든 NFR ID의 `target / actual / evidence / status / environment / date`가 있는 검증 대장과 미보고 ID 0건을 요구한다. 최소 차단 항목은 요구사항에 이미 확정된 부하 프로필과 p95/오류율, 30일 99.5% 가용성, RTO 4시간·RPO 24시간, 보호 여정 100%, 시각 차이 0, 워크로드별 라인 커버리지 80% 및 변경 코드 비회귀, 신규 미승인 Critical·High 0, 권한·데이터 손실 0이다.
   - production-like 승격은 위 차단 결과 중 하나라도 FAIL/PENDING이거나 독립 검토·롤백 증거가 없으면 fail-closed해야 하며, 긴급 예외는 이 스토리의 성공으로 간주하지 않고 별도 권한·근거·만료·후속 검토를 기록한다.

이 보완을 적용하면 18개 스토리는 상세 테스트 카탈로그가 아니라 품질 게이트를 잃지 않는 최소 추적 장치로 유지된다. 반대로 공통 검증 계약과 완전성 대장 없이 현재처럼 넓은 스토리를 후속 task 분해에만 맡기면, 일부 route/state/NFR/negative case가 빠져도 각 스토리가 “통과”할 수 있으므로 최소 개수가 핵심 품질 게이트를 보호한다고 볼 수 없다.

## Positions

- AGREE: 다섯 행동 페르소나와 11개 사용자 가치 스토리·7개 Enabler의 최소 구분은 Brownfield 현대화 목적에 적합하다 — 페이지별 백로그를 재생성하지 않으면서 사용자 가치와 운영 결과를 함께 보존한다.
- AGREE: 합성 데이터 전용, 승인되지 않은 레거시의 스토리 제외, 인증·데이터·배포·복구의 fail-closed 방향은 요구사항과 팀 Testing Posture에 부합한다.
- OBJECT: 현재 수용 기준만으로는 모든 스토리가 독립적이고 반복 가능한 PASS/FAIL 계약을 갖췄다고 볼 수 없다 — 외부 참조어의 버전·판정값, 순서 독립 fixture, 오류·동시성·복구 관측 결과를 명시해야 한다.
- OBJECT: 요구사항 추적이 완전성 검사 가능한 ledger가 아니며 `FR-CAR-005`, `FR-COL-007`, `FR-OPS-007`과 `US-09`의 `FR-COL-004` 행동 커버리지가 암묵적이거나 누락돼 있다.
- OBJECT: `EN-06`의 포괄 Trace만으로 NFR 품질 게이트를 보호할 수 없다 — 모든 NFR의 target-vs-actual 상태와 미보고 ID 0건, 확정된 hard gate의 차단 의미가 수용 기준에 포함돼야 한다.

## Round 2

### Verification

- `stories.md` §2.2는 모든 스토리에 버전 고정 결정적 합성 fixture·seed·데이터셋, 실제 개인정보 0건, 시험 실행 순서 독립, 버전 고정 기준선·오류 카탈로그·data invariant·POC scorecard, 관측 가능한 Then 결과를 공통 적용한다. 실패 Then은 mutation 0건, transport별 안정 오류 봉투, 상관 ID와 성공과 구별되는 UI 상태를 요구하므로 Round-1의 독립성·반복성·PASS/FAIL 계약 objection을 해결했다.
- `personas.md` §4와 `stories.md` §2.1·EN-01은 P1~P4 전체에 키보드·터치·보조기술·작은 화면·불안정 네트워크 맥락을 적용하고, source/runtime route 및 `경로×실제 CSS breakpoint 기반 desktop/tablet/mobile×적용 가능 상태` 집합 차이 0을 요구한다. 정상·로딩·빈 상태·오류·권한 거부·부분 결과·연결 끊김·재시도, 승인된 `N/A`, 고정 Chromium 키보드 완료, 키보드 함정 0, `axe-core` WCAG 2.1 A/AA critical·serious 0과 Firefox/WebKit 권고 결과가 명시돼 route/viewport/state/accessibility 누락 위험을 닫았다.
- 보안·동시성·복구 결과는 US-04 AC3의 lost update·중복 mutation 0, US-08 AC2~3의 위조·만료·비회원 거부와 철회 후 room event·subscription·mutation 0, US-09 AC3~5의 안정 오류·재동기화 가시 상태·일시 presence/typing/audio 정리, US-11 AC1~3의 조건부 degraded 행동·멱등 재시도·원본 음성 0으로 판정 가능해졌다. EN-03과 §6 증거 대장은 HTTP/WebSocket/Socket.IO/Yjs·내부 서비스의 신원·권한·감사 행렬을 소유하며 §2.2 실패 계약을 상속한다.
- `stories.md` §6의 exact-ID ledger를 `requirements.md`와 기계적으로 비교한 결과 양쪽 모두 고유 FR/NFR ID 99개이고 `requirements − ledger = 0`, `ledger − requirements = 0`이다. 각 행은 정확한 ID를 Story/AC 또는 공통 계약, 컴포넌트, 대표 증거에 연결한다. Round-1에서 지적한 `FR-CAR-005`, `FR-COL-007`, `FR-OPS-007`, `FR-COL-004`는 각각 US-02, US-09·EN-07, PC-01, US-09 AC1~5에 명시적으로 연결됐다.
- EN-06 AC4는 모든 NFR ID에 `target / actual / evidence / status / environment / date`를 요구하고 미보고 ID 0건을 판정한다. 하나라도 `FAIL/PENDING`이거나 독립 검토·롤백 증거가 없으면 production-like 승격을 fail-closed하므로 포괄 Trace만으로 통과할 수 없다. AC2~3은 RTO 4시간·RPO 24시간, 보호 여정 100%, 시각 차이 0, 워크로드별 커버리지 80%, 미승인 신규 Critical·High 0과 목표-실적 판정을 유지한다.
- 다른 Round-1 기여에서 제기된 envelope 정직성·의존성·전환 종료 문제도 §1의 Construction-ready 출구 조건, §2.3의 per-slice cutover/rollback/legacy 제거 계약, §3·§7의 전달 순서와 기술 의존성 분리로 통합됐다. 따라서 18개 envelope를 유지해도 후속 Bolt 분해에서 품질 게이트가 암묵적으로 사라지지 않는다.

### Positions

- AGREE: Round-1의 독립적·결정적 PASS/FAIL 계약 OBJECT는 §2.2 공통 결정적 시험 계약과 스토리별 관측 가능한 negative/degraded/recovery 기준으로 해결됐다.
- AGREE: Round-1의 traceability OBJECT는 §6 exact-ID ledger와 실제 양방향 집합 차이 0 검증으로 해결됐다.
- AGREE: Round-1의 EN-06 OBJECT는 모든 NFR target-vs-actual 필드, 미보고 0건, `FAIL/PENDING` 및 증거 부재의 production-like fail-closed 규칙으로 해결됐다.
- AGREE: 5개 페르소나와 18개 capability envelope를 유지하면서 route·viewport·state·accessibility·security·recovery·NFR 품질 게이트를 보호하므로 추가 스토리 없이 인간 승인 게이트로 진행할 수 있다.
- AGREE: 유지하는 OBJECT 없음. Quality 관점의 Round-2 dissent는 없다.
