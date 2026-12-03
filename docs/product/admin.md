# 관리자 화면 고도화: 핵심 지표, 한도·비용 제어, 분석 실패

> 2026-12-02 작성. 앱 `/admin`의 새 탭 세 개(지표 / 한도 / 실패)와 상단 한도 경고의 설계 근거다.
> 기존 탭(회원 / 사용 / 비용·수입 / 신고)은 `CLAUDE.md` 관리자 화면 절과 `docs/setup.md` 6-2를 참고한다.
> 마이그레이션 `supabase/migrations/20261202180000_admin_insights.sql`, 함수 `supabase/functions/admin/`.

## 1. 한눈에 보기

| 탭 | 보여 주는 내용 | 데이터 |
|---|---|---|
| 지표 (첫 탭) | 저장 → 가 봤어요 전환율, 방문까지 걸린 일수, 주간 활성 회원, 리마인드 → 방문, 코스 퍼널 | `admin_core_metrics()` |
| 한도 | 호출 한도 12개를 보고 바꾸기, 지금 사용량, 변경 이력, HikerAPI 남은 호출 | `admin_list_settings()`·`admin_set_setting()`·`admin_setting_history()`, `admin` 함수 |
| 실패 | 플랫폼별 분석 실패율·실패 코드, 장소 0개 결과 비율, 좌표 없는 장소·장소 0개 게시물 목록 | `admin_failure_insights()` |
| 의견 | 안 읽은 수, 최신순 의견(글·버전·기기·보던 화면·시각), 처리함 표시. 회원은 익명 닉네임으로 구분한다(마이그레이션 `20261203150000_feedback.sql`) | `admin_list_feedback()`·`admin_set_feedback_done()` |
| 상단 경고 | 서비스 전체 한도의 오늘 사용량이 80% 이상이면 빨간 상자. 누르면 한도 탭 | `admin_list_settings()` |

`app/src/app/admin.tsx`의 변경 범위를 줄이려고 새 탭은 `app/src/components/admin/`에 따로 만들고 `admin.tsx`에는 탭 연결만 넣었다. 계산과 응답 해석은 순수 함수(`app/src/lib/adminInsights.ts`, `adminSettings.ts`)로 만들어 테스트한다.

## 2. 핵심 지표 정의

저장한 곳이 실제 방문으로 이어지는지를 북극성 지표로 삼는다. 베타 초기에는 관리자 테스트 데이터가 섞여 지표가 흔들리므로 모든 지표에서 **최고 관리자 본인의 데이터를 뺀다**.

| 지표 | 정의 |
|---|---|
| 저장 → 가 봤어요 (전체) | `places` 중 `visited_at`이 있는 비율 |
| 최근 30일 저장분 | 최근 30일에 저장한 장소 중 가 봤어요 비율. 아직 진행 중이라 낮게 나온다 |
| 30일 안 방문 (기준값) | 30~90일 전에 저장한 장소 중 **저장 후 30일 안에** 가 봤어요 비율. 기간이 다 지난 코호트라 주간 비교에 사용한다 |
| 방문까지 걸린 일수 | `visited_at - created_at`(일, 내림)을 당일·1~3·4~7·8~14·15~30·31~90·91일 이상으로 나눈 분포와 중앙값 |
| 주간 활성 회원 | KST 월요일 시작 8주. 활동 = 분석 요청(`analyze_events`), 장소 저장, 가 봤어요, 리마인드 노출, 코스 만들기, 후기 쓰기 중 하나 |
| 최근 7일 활성 회원 | 위 활동이 최근 7일(롤링)에 한 번이라도 있는 회원 수 |
| 리마인드 노출 → 방문 | 최근 90일 노출을 경로별(결과 화면 카드 / 공유 완료 알림)로, **14일이 지난 노출**을 분모로, 그 노출 뒤 **14일 안에** 가 봤어요 한 장소를 분자로 계산한다. 같은 장소는 한 번만 집계하고, 14일이 지나지 않은 노출만 있는 장소 수는 "아직 진행 중"으로 따로 보여 준다 |
| 코스 퍼널 | 최근 90일에 만든 코스 → 시작(`first_activated_at`, 한 번이라도 시작한 코스) → 도착 알림 열람 → 후기 1개 이상. 후기는 알림 없이도 쓸 수 있어 앞 단계보다 많을 수 있다 |

- 장소를 지우면 저장·방문·리마인드 기록도 함께 사라지므로 전환율이 실제보다 높게 나올 수 있다(지표 탭에도 같은 안내를 표시한다).
- `courses.activated_at`은 완료·취소하거나 다른 코스를 시작하면 지워진다. 처음 시작한 시각을 트리거가 `courses.first_activated_at`에 한 번 기록하고 유지한다. 마이그레이션 때 진행 중이던 코스는 `activated_at`으로 채우고, 그전에 끝난 코스는 시작 시각이 남아 있지 않아 시작 수에서 빠진다.

### 리마인드·도착 알림 서버 기록 (`reminder_events`)
재노출 간격을 판단하는 리마인드 노출 기록은 기기 로컬(`reminderLogStorage.ts`)에 그대로 남기고, 지표 집계용 기록을 서버에 따로 남긴다.

- 한 행 = (회원, 경로, 대상, KST 날짜). 같은 날 같은 대상을 여러 번 보여도 한 행이다(유니크 인덱스, `on conflict do nothing`).
- 경로 `result`: 결과 화면 리마인드 카드가 그려질 때(`ForgottenReminderCard`). 시각은 항상 서버 시각을 사용한다.
- 경로 `notification`: 공유 확장이 알림에 붙여 소비한 후보를 앱이 로컬 기록에 반영할 때(`absorbShareReminderUsage`). 시각은 확장이 알림을 보낸 시각을 사용한다. 7일보다 오래됐거나 미래 시각이면 서버가 지금 시각으로 바꾼다.
- 경로 `course_arrival`: 코스 도착 알림을 눌러 앱을 열 때(`useNotificationRouting`). 도착 알림은 기기 안에서 20분 머문 뒤 예약 알림으로 나가고 떠나면 취소된다. 서버가 발송을 알 수 없으므로 퍼널 단계 이름을 "도착 알림 열람"으로 한다.
- 쓰기는 `log_reminder_shown(place_id, channel, shown_at)`·`log_course_arrival_opened(stop_id)` security definer RPC로만 한다. 본인 장소·코스 칸이 아니면 아무것도 하지 않고 `false`(존재 여부를 알리지 않는다). 앱 역할에는 테이블 직접 쓰기·읽기 권한을 주지 않는다.
- 장소·코스 칸을 지우면 기록도 함께 지운다(cascade). 180일 지난 기록은 RPC가 50번에 한 번꼴로 정리한다.
- 앱은 결과를 기다리지 않는다. `result`·`course_arrival`은 실패하면 로그만 남긴다. `notification`은 기기 대기열(`reminderOutbox.ts`, 최대 50건)에 저장한 뒤 보내고, 실패하면 다음 동기화 때 다시 보낸다. 서버가 소급을 허용하는 7일이 지나면 버린다. 로그인한 회원 본인의 기록만 보낸다.

## 3. 한도·비용 제어

### 설정 테이블 `app_settings`
| 키 | 기본값 | 범위 | 적용 대상 |
|---|---|---|---|
| `analyze.global_per_day` | 150 | 1~500 | analyze 서비스 전체 하루 |
| `analyze.user_per_hour` / `analyze.user_per_day` | 20 / 50 | 1~200 / 1~500 | analyze 로그인 회원당 |
| `analyze.anon_global_per_day` | 30 | 1~500 | analyze 비로그인 전체 하루 |
| `analyze.ip_per_hour` | 5 | 1~200 | analyze 비로그인 IP당 1시간 |
| `analyze.ip_per_day` | 10 | 1~1000 | analyze 비로그인 IP당 하루 |
| `taste.global_per_day` | 100 | 1~2000 | 코스 취향 문장 전체 하루 |
| `taste.user_per_day` | 10 | 1~100 | 코스 취향 문장 회원당 하루 |
| `places.search_per_hour` / `_per_day` | 60 / 300 | 1~600 / 1~5000 | 장소 검색·주변 회원당 |
| `places.course_per_hour` / `_per_day` | 10 / 30 | 1~100 / 1~500 | 코스 만들기 회원당 |

- 회원·비로그인 전체 키 3개는 `20261202185000_user_rate_limits.sql`이 더했다. 로그인 회원은 같은 와이파이를 써도 횟수를 나눠 쓰지 않고, 비로그인 호출은 합쳐서 하루 30회까지만 전체 한도(150회)를 쓴다. 익명 로그인(`is_anonymous`)은 계정을 무한히 만들 수 있어 비로그인으로 센다. 같은 마이그레이션이 비로그인 IP 기본값을 시간 10 → 5, 하루 30 → 10으로 낮춰 한 IP가 비로그인 전체 30회를 다 쓰지 못한다. 한도 탭에서 이미 바꾼 값이나 환경변수가 있으면 그 값이 적용된다.
- 구버전 앱은 모르는 설정 키를 버리므로(`toAdminSettings`·`toSettingHistory`) 새 키가 보이지 않을 뿐 깨지지 않는다.
- 환경변수는 `ANALYZE_LIMIT_IP_HOUR`·`ANALYZE_LIMIT_IP_DAY`·`ANALYZE_LIMIT_GLOBAL_DAY` 세 개뿐이고 새 키에는 없다.
- 우선순위: `app_settings` 행(한도 탭에서 바꾼 값) > 환경변수(`ANALYZE_LIMIT_*`, analyze 한도만) > 코드 기본값. 관리자가 바꾼 값을 바로 적용하려고 DB 값을 먼저 적용한다. 환경변수는 앱이 읽을 수 없어 기본값 상태에서는 한도 탭에 코드 기본값이 나온다. 운영에는 환경변수를 설정하지 않고 한도 탭을 사용하며, 한도 탭에도 이 안내를 표시한다.
- 키·기본값·범위는 SQL `app_setting_specs()`, 서버 `_shared/settings.ts`, 앱 `adminSettings.ts` 세 곳에 있고 테스트가 셋이 같은지 확인한다. 기본값이 코드 기본 한도와 같은지도 테스트한다.
- **범위 검증**: 0(코드에서 "제한 없음")과 터무니없이 큰 값은 저장하지 않는다. 관리자 RPC가 `22023 OUT_OF_RANGE`로 막고, 테이블 check 제약도 같은 범위를 건다(SQL Editor 실수도 막음). 앱 입력 칸도 같은 범위로 먼저 검사한다.
- 상한은 실수로 값을 크게 넣어도 비용이 감당할 수준을 넘지 않도록 정했다. 전체 분석 1회는 Claude(약 $0.0006)와 Instagram이면 HikerAPI(무료 100회 뒤 유료, 단가 미정)를 함께 호출한다. 상한 500회/일이면 Claude가 월 약 $9(환율 ₩1,400으로 약 ₩12,600)라 월 3만원 원칙에서 HikerAPI 몫이 남는다. 2000회/일은 Claude만 월 약 $36(약 ₩50,400)이라 원칙을 넘는다. 500회도 HikerAPI 단가에 따라 3만원을 넘을 수 있으므로 전체 한도를 올릴 때는 한도 탭의 HikerAPI 남은 호출을 함께 확인한다.
- 권한: `app_settings`·`app_settings_history`는 RLS + 정책 없음, `service_role`만 읽기. 쓰기는 관리자 RPC(`admin_set_setting`)만 한다. 이력에는 바꾼 사람·이전 값·새 값·시각을 남긴다.

### Edge Function 읽기 방식
- `analyze`·`places` 함수의 `index.ts`가 인스턴스(isolate)마다 `CachedSettings` 하나를 만든다. PostgREST `GET /app_settings?select=key,value`를 service_role로 읽는다.
- 성공한 값은 **60초** 캐시한다. 관리자가 바꾼 값은 최대 1분 뒤 적용된다.
- 읽기에 실패하면 마지막으로 읽은 값을 계속 사용하고, 읽은 값이 없으면 코드 기본값(또는 환경변수 값)으로 동작한다(fail-safe). 200이어도 응답이 배열이 아니면 읽기 실패로 처리하고, 행 하나의 값이 이상하면 그 키의 직전 값을 유지한다. 실패한 뒤 15초 동안은 다시 읽지 않는다(DB 장애 때 요청마다 1.5초씩 기다리지 않게).
- 한도를 실제로 차감할 때만 설정을 읽는다(analyze는 캐시 미스일 때, places는 검색·코스·취향 문장 때). 캐시 적중 요청에는 지연이 없다.
- 마이그레이션 전에 함수가 먼저 배포돼도 읽기만 실패하고 기본값으로 동작한다(로그 `[settings] read=error keep=default`).

### 지금 사용량과 80% 경고
- `admin_list_settings()`가 `analyze_rate_limits` 카운터에서 지금 창(오늘, 시간 한도는 이번 시간)의 사용량을 함께 돌려준다.
  - 전체 한도(`global`): 서비스 전체 카운터 값.
  - 비로그인 전체 한도도 `global`이라 80%를 넘으면 상단 경고에 나온다(막히는 것은 비로그인 호출뿐이다).
  - IP·회원 한도(`max_subject`): 가장 많이 쓴 IP 또는 회원 한 명의 값.
- 서비스 전체 한도를 다 쓰면 그날은 모든 회원이, 비로그인 전체 한도를 다 쓰면 비로그인 호출이 모두 막히므로 상단 경고는 **전체 한도만** 검사한다. IP·회원 한도는 그 사람만 막으므로 한도 탭에 사용량만 보여 준다.

### HikerAPI 남은 호출
- HikerAPI에 공식 잔액 조회 `GET https://api.hikerapi.com/sys/balance`가 있다(무료, 남은 호출 수를 차감하지 않음, 2026-12-02 OpenAPI 문서로 확인). `requests` = 남은 호출 수(실시간), `amount` = 남은 금액(한 시간마다 정산).
- 키가 필요해서 새 Edge Function `admin`(action `hikerapi_balance`)이 서버에서 부른다. 함수는 사용자 토큰으로 `rpc/is_super_admin`을 불러 `true`일 때만 진행한다. 키는 `x-access-key` 헤더로만 보내고 응답·로그에 남기지 않는다(테스트로 확인). 리다이렉트는 따라가지 않고 실패로 처리해 키 헤더가 다른 호스트로 전달되지 않게 한다.
- 잔액 조회가 실패하면(함수 미배포·HikerAPI 장애) 앱이 `analyze_events`의 HikerAPI 호출 누계로 "무료 100회 중 남은 호출 약 N회"를 보여 주고, 추정치라고 적는다. 180일 넘은 기록은 정리되므로 실제보다 많이 남은 것처럼 보일 수 있다는 점도 함께 적는다.

## 4. 분석 실패 현황

- 요청 기록(`analyze_events`)에서 최근 30일 **새로 분석한 요청**(cache `miss`·`off`)만 집계한다. 캐시·저장분 응답은 결과를 다시 내준 요청이라 실패율을 실제보다 낮추므로 빼고, 호출 제한(`RATE_LIMITED`), 토큰 오류(`AUTH_INVALID`), 취향 문장(`course_taste`)도 분석 실패와 무관하므로 뺀다.
  - 실패율 = 실패(`ok`가 아닌 결과) / 요청. 실패 코드는 지금 `CAPTION_FETCH_FAILED`·`LLM_FAILED`·`SERVICE_UNAVAILABLE`. `SERVICE_UNAVAILABLE`은 HikerAPI가 잔액 소진(402)·호출 초과(429)로 거절한 요청만 해당하고(과금되지 않아 `hikerapi_calls` 0), 그 뒤 막아 둔 동안의 Instagram 요청, 로그인 확인 실패(503), 토큰 오류(`AUTH_INVALID`)는 분석을 시작하지 않으므로 기록하지 않는다.
  - 장소 0개 비율 = 성공 중 `places_count = 0`.
- 저장된 데이터(로그인 회원 계정에 이미 저장된 것만):
  - 장소 0개로 저장된 게시물: 분석 성공이면 장소가 0개여도 자동 저장된다(`autoSave`는 장소 수를 검사하지 않는다). 회원이 장소를 모두 지운 게시물도 여기에 들어간다.
  - 좌표 없는 장소: AI가 캡션에서 추출한 장소(`origin = 'ai'`)만 집계하고 보여 준다. 회원이 직접 넣거나 고친 장소(집·회사일 수 있음)는 제외한다.
  - 목록은 최근 30건. 장소 이름·주소·카테고리·플랫폼·원본 게시물 링크·캡션 앞 200자·저장 날짜(KST)만 돌려준다. 단축·공유 링크(`vm.tiktok.com`, `vt.tiktok.com`, TikTok `/t/`, Instagram `/share/`)는 공유한 사람을 추정하는 단서가 될 수 있어 `null`로 바꾼다. **누가 저장했는지(회원 id·닉네임·이메일)는 돌려주지 않는다.**

## 5. 개인정보 판단

- 처리방침 원칙 "분석 기록에 URL·캡션을 따로 수집하지 않는다"는 그대로 지킨다. `analyze_events`·`reminder_events`에는 URL·캡션·위치가 없다.
- 실패 목록의 링크·캡션은 회원 계정에 이미 저장된 게시물에서 관리자 RPC로 읽는다. 게시물 캡션은 원래 공개된 글이고, 관리자 RPC는 회원과 연결되는 정보와 회원이 직접 넣은 장소를 돌려주지 않는다.
- 새로 수집하는 것은 리마인드 노출·도착 알림 열람 기록(장소·코스 칸, 경로, 시각)뿐이다. `docs/privacy.md` 1·2·4항에 이 기록과, 관리자가 저장된 게시물·장소를 분석 품질 개선에 확인한다는 목적을 넣었다.

## 6. 운영 반영 순서

1. `supabase db push --linked`로 `20261202180000_admin_insights.sql`을 적용한다.
2. 함수 배포: `analyze`·`places`(설정 읽기), 새 `admin`(HikerAPI 잔액). CI가 `redesign/expo-supabase` 병합 때 세 함수를 자동 배포한다. 수동이면 `supabase functions deploy admin --no-verify-jwt`(analyze·places도 같은 방식). `HIKERAPI_KEY` secret은 analyze와 함께 사용하므로 새로 넣을 secret은 없다.
3. 앱 새 빌드(TestFlight). 서버 기록(`reminder_events`)은 이 빌드부터 쌓인다.

함수를 마이그레이션보다 먼저 배포하면 설정 읽기만 실패해 기본값으로 동작한다. 앱이 먼저 나가면 기록 RPC가 없어 로그만 남고, 관리자 새 탭은 "마이그레이션 전" 안내를 보여 준다.

## 7. 실기기 확인 항목

1. 관리자 계정으로 `/admin` → 첫 탭이 "지표", 탭 7개가 두 줄로 감겨 보이는지.
2. 한도 탭: 값을 바꾸고 저장 → 변경 이력에 한 줄, "기본값으로" → 원래 값. 0이나 범위 밖 값은 저장 전에 안내 문구.
3. 한도 탭 HikerAPI 카드가 "실시간"으로 남은 호출 수를 보여 주는지(`admin` 함수 배포 뒤).
4. 전체 분석 한도를 오늘 사용량보다 조금 높게(80% 넘게) 낮추고 1분 뒤 → 상단 빨간 경고. 확인 뒤 되돌린다.
5. 로그인 상태로 공유 → 결과 화면에 리마인드 카드가 뜨면, SQL Editor에서 `select channel, count(*) from reminder_events group by 1;`에 `result`가 생기는지.
6. 공유 확장 알림(백그라운드 저장)에 리마인드가 붙은 뒤 앱을 열면 `notification` 행이 생기는지.
7. 코스 시작 → 도착 알림을 눌러 열면 `course_arrival` 행이 생기는지.
8. 실패 탭 목록의 "원본 열기"가 게시물로 이동하는지.

## 8. 남은 과제

- 기존 탭의 `Kpi`·`Row`·`Card`는 `admin.tsx` 안에, 새 탭의 같은 컴포넌트는 `components/admin/AdminParts.tsx`에 있어 같은 모양을 두 곳에서 정의한다. `admin.tsx` 정리 작업이 끝나면 하나로 합친다.
- 지표 RPC는 부를 때마다 전체 테이블을 집계한다. 회원이 수천 명을 넘으면 일별 집계 테이블을 검토한다.
