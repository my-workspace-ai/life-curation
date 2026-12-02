# API 계약 — `analyze` (POC)

앱(Expo)과 백엔드(Supabase Edge Function)가 공유하는 유일한 인터페이스. 바꾸려면 오케스트레이터와 먼저 합의한다.

## 엔드포인트
`POST {SUPABASE_URL}/functions/v1/analyze`

헤더
- `Content-Type: application/json`
- `Authorization: Bearer {토큰}`
  - 로그인 상태(카카오 로그인, Supabase Auth): **사용자 access token** → 분석 결과를 자동 저장한다 (아래 "저장").
  - 비로그인: `SUPABASE_ANON_KEY` → 분석만 하고 저장하지 않는다 (`saved: null`). 구버전 앱도 이 경로.
- `apikey: {SUPABASE_ANON_KEY}` — 새 Supabase 프로젝트의 `sb_publishable_...` 키는 JWT가 아니라서 함께 보낸다. 함수는 `verify_jwt = false`로 배포한다.

## Request
```json
{ "url": "https://www.tiktok.com/@user/video/123" }
```
- `url`: 공유 텍스트에서 앱이 추출한 첫 번째 http(s) URL. 앱은 추출만 하고 정규화는 백엔드가 한다.

## Response 200 — 분석 성공
```json
{
  "ok": true,
  "platform": "youtube | tiktok | instagram",
  "sourceUrl": "정규화된 URL",
  "caption": "수집한 캡션 원문",
  "thumbnailUrl": "string | null",
  "saved": { "postId": "uuid", "existing": false },
  "places": [
    {
      "place_name": "string",
      "address": "string | null",
      "category": "string | null",
      "recommended_menu": ["string"],
      "mood": "string | null",
      "lat": "number | null",
      "lng": "number | null",
      "naver_map_url": "string",
      "kakao_map_url": "string",
      "ends_on": "YYYY-MM-DD (선택, 마감 단서가 있을 때만)",
      "ends_reason": "popup | limited | seasonal | null (선택, ends_on이 있을 때만)"
    }
  ],
  "result": { "...": "deprecated — places[0] (아래 참고)" }
}
```
- `thumbnailUrl`: 게시물 썸네일 (https만, 없으면 `null`). 외부 유료 API 추가 호출 없이 캡션 수집 응답에서 꺼낸다.
  - YouTube: Data API `snippet.thumbnails` 중 가장 큰 것 (`maxres` → `standard` → `high` → `medium` → `default`)
  - Instagram: HikerAPI `thumbnail_url`, 없으면 `resources[0].thumbnail_url` (캐러셀)
  - TikTok: oEmbed `thumbnail_url`
  - 플랫폼 CDN 주소라 **만료될 수 있다** (Instagram·TikTok은 서명 URL). 앱은 로드 실패 시 숨긴다. 저장(My Page) 단계에서 보관 방식을 정한다.
  - 앱은 `https`가 아니거나 필드가 없으면(구버전 서버) `null`로 본다.
- `saved`: 저장 결과. 비로그인 호출이거나 저장에 실패하면 `null` (분석 결과는 그대로 `ok: true`, 실패 원인은 백엔드 로그에만).
  - 조회와 저장 사이에 같은 게시물이 먼저 저장된 경우(동시 요청): 이번 분석 결과에 `saved.existing: true`를 붙여 돌려주고, 방금 올린 썸네일 파일은 지운다.
  - `existing: false`: 이번에 새로 저장함. `existing: true`: 이 사용자가 **같은 게시물**(아래 `post_key`)을 이미 저장해 둠 → **외부 호출(캡션 수집·Claude) 없이** 저장된 게시물(`caption`, `thumbnailUrl`, `places`)을 그대로 돌려준다. 응답 헤더 `X-Analyze-Cache: saved`.
- `places`: 캡션에서 찾은 장소들, 캡션 등장 순. **새 분석은 0개 이상 최대 10개, 저장분 응답(`X-Analyze-Cache: saved`)은 최대 20개**(편집으로 게시물당 20곳까지 늘 수 있다. 저장 순서 `position` 순). 문자열 필드의 깨진 문자(짝 없는 서로게이트)는 U+FFFD로 바꾼다. 장소가 하나면 1개, 없으면 `[]` (`ok: true` 그대로. 실패 처리는 별도 마일스톤).
  - `place_name`은 항상 문자열 (이름을 특정할 수 없는 장소는 넣지 않는다). 이름이 같은 장소(공백·대소문자·문장부호 무시)는 하나만.
  - `lat`/`lng`: 게시물 **위치 태그**(현재 Instagram만)의 이름이 `place_name`과 맞는 장소 하나에만 채운다. 그 밖에는 둘 다 `null` (둘 중 하나만 채우지 않음).
  - 이름 맞춤: 공백·대소문자·문장부호를 무시하고 같으면 최우선, 아니면 **태그 이름이 장소명을 포함**할 때(장소명 2자 이상, 예: 태그 "해운대 암소갈비집 본점" ⊇ "암소갈비집"). 반대로 장소명이 태그 이름을 포함하면(태그 "성수동" ⊂ "성수동 감자탕") 동네·도시 태그일 가능성이 커서 붙이지 않는다. 동점이면 먼저 나온 장소. 맞는 장소가 없으면 장소가 하나뿐이어도 붙이지 않는다.
  - 맞은 장소의 `address`는 위치 태그 주소로 바꾼다. 태그에 주소가 없고 도시만 있으면 캡션 주소가 없을 때만 도시를 쓴다.
- `naver_map_url` / `kakao_map_url`: 백엔드가 만드는 지도 **웹** 링크 (외부 API 호출 없음, 항상 채움). iOS는 지도 앱이 있으면 앱으로, 없으면 브라우저로 연다.
  - 검색어 = `place_name` + `address`의 앞 두 덩어리(시·구 수준. 5자리 우편번호·앞뒤 쉼표는 빼고, `place_name`에 이미 있는 덩어리도 뺌). 예: `해운대 암소갈비집 부산 해운대구`.
  - 좌표 없음: 네이버 `https://map.naver.com/p/search/{검색어}`, 카카오 `https://map.kakao.com/link/search/{검색어}`.
  - 좌표 있음: 네이버 `https://map.naver.com/p/search/{검색어}?c={lng},{lat},17,0,0,0,dh` (검색 + 좌표 중심), 카카오 `https://map.kakao.com/link/map/{place_name},{lat},{lng}` (좌표에 핀, 이름의 쉼표는 공백으로).
  - 경로 조각은 `encodeURIComponent`, 좌표는 소수 6자리까지.
  - 앱은 `https` + 각 호스트(`map.naver.com`, `map.kakao.com`)일 때만 버튼을 보여 준다. 링크가 없는 응답(구버전 서버)은 버튼을 숨긴다.
- `result` (**deprecated**, 2026-12-01 places 도입): 구버전 앱 호환용. `places[0]`의 `place_name·address·category·recommended_menu·mood`(좌표 없음), 장소가 없으면 모든 필드 `null`·메뉴 `[]`. 설치된 앱이 모두 `places`를 읽는 버전으로 바뀌면 제거한다.
- 앱은 `places`가 없고 `result`만 있는 응답(구버전 서버)도 `result`를 1개짜리 `places`로 바꿔 처리한다.

### 결과 캐시 (2026-12-01 추가, 본문 형식 변경 없음)
- 같은 게시물을 다시 분석하면 캡션 수집·Claude 호출 없이 저장된 결과를 돌려준다. 키는 **플랫폼 + 게시물 ID**라
  `youtu.be/ID`·`/shorts/ID`·`/watch?v=ID`, Instagram `/reel/CODE`·`/p/CODE`는 같은 게시물로 본다.
  ID를 모르는 단축·공유 링크(`vm.tiktok.com/...`, `instagram.com/share/...`)는 정규화 URL이 키다.
- 성공(`ok: true`, 장소 0개 포함)만 **30일** 캐시한다. 실패 응답은 캐시하지 않는다.
- 캐시 응답도 본문은 같다. `sourceUrl`은 이번 요청 URL의 정규화 값, 지도 링크·`result`는 응답 때 다시 만든다.
  `thumbnailUrl`은 처음 분석할 때 값이라 만료됐을 수 있다 (앱은 로드 실패 시 숨김 — 기존 규칙 그대로).
- 응답 헤더 `X-Analyze-Cache: hit | miss | off | saved` (`off` = 서버에 캐시 저장소 없음, `saved` = 로그인 사용자의 저장분으로 응답). 디버그·QA용이며 앱은 읽지 않아도 된다.

## 저장 (로그인 사용자, 2026-12-01 추가)
- 테이블: `posts`(게시물 1건 = 1행, `unique(user_id, post_key)`) + `places`(게시물의 장소들, `position` 순). 마이그레이션 `supabase/migrations/20261201100000_posts_places.sql`.
  - `post_key` = 결과 캐시 키(플랫폼 + 게시물 ID, ID를 모르면 정규화 URL). `/shorts/ID`와 `youtu.be/ID`는 같은 게시물. `source_url`은 처음 저장할 때의 정규화 URL(표시용).
  - RLS: 사용자는 본인 행 **조회·삭제만**. 추가는 `rpc/save_analysis`(security definer, `set search_path = ''`)로만 — 소유자를 `auth.uid()`로 강제하고 입력을 검증한다: 장소 최대 10개, `place_name` 1~200자·`address` 300·`category` 50·`mood` 100자, 메뉴 20개×100자, `caption` 6,000자, 지도 링크는 `https://map.naver.com/`·`https://map.kakao.com/`로 시작, URL 2,048자, `thumbnail_path`는 `{auth.uid()}/{uuid}.{jpg|png|webp}`만. 백엔드는 같은 상한으로 먼저 잘라 보낸다(`_shared/posts.ts` `SAVE_LIMITS`).
- 백엔드는 **사용자 토큰으로** PostgREST·Storage를 호출한다 (service_role 키 미사용).
- 순서: 토큰 확인 → 같은 `post_key` 저장분 조회(있으면 그대로 응답) → 분석 → 썸네일 복사 → `rpc/save_analysis`(게시물+장소 한 트랜잭션).
- 토큰 판별(2026-12-02 변경, `analyze`·`places` 공통, `_shared/auth.ts`·`_shared/jwt.ts`): Bearer 토큰의 JWT payload가 `role: "authenticated"`이고 `sub`가 있으면 사용자 토큰으로 보고 검증한다. 그 밖(anon 키, `sb_publishable_...`, 토큰 없음)은 비로그인이다.
  - `{SUPABASE_URL}/auth/v1/.well-known/jwks.json`의 ES256 공개키로 먼저 서명, `exp`(시계 오차 30초), `role`·`aud` = `authenticated`, `iss` = `{SUPABASE_URL}/auth/v1`, `sub` uuid를 확인한다. 받아들이는 `alg`는 ES256뿐이다. `none`, `crit` 헤더, ES256 키의 `kid`로 다른 `alg`를 주장하는 토큰은 무효다.
  - JWKS는 인스턴스 메모리에 10분 캐시한다(본문 64KB까지, `key_ops`가 있으면 `verify`를 포함하고 `d`가 없는 키만 사용한다). 모르는 `kid`가 오면 다시 받되 1분에 한 번만, 받기에 실패하면 15초 뒤에 다시 시도한다. 다시 받지 못하는 동안은 마지막 키를 최대 1시간 사용한다.
  - 서명 키로 판단할 수 없는 토큰(HS256, 모르는 `kid`, JWKS 장애, 다른 `iss`·`aud`)만 `GET /auth/v1/user`로 확인한다. Supabase 문서 표에는 이 경로에 IP당 5분 30회 한도가 있으나 공개 소스에서는 `PUT`에만 제한을 걸고, `GET`과 운영 게이트웨이의 적용 여부는 미확인이다.
  - `AUTH_INVALID`는 서명 검증에서 무효로 확인됐거나, `GET /auth/v1/user`의 401·403 응답에 GoTrue 오류 코드 `bad_jwt`·`session_not_found`·`session_expired`·`user_not_found`·`user_banned`가 있거나, 사용자 id가 토큰 `sub`와 다를 때만 준다.
  - 사용자 토큰인데 확인할 수 없으면(그 밖의 401·403, 429, 5xx, 네트워크 오류) **503 `SERVICE_UNAVAILABLE`**(`Retry-After: 30`)을 주고 `save_error=auth` 로그를 남긴다. 저장분·캐시 조회와 외부 호출 전에 멈추므로 한도와 비용을 쓰지 않는다. 비로그인으로 진행하면 저장이 빠진 성공 응답이 되므로 오류로 응답한다.
  - 서명 검증은 세션 상태를 보지 않으므로 로그아웃·삭제·정지된 회원의 access token도 만료(기본 1시간)까지 통과한다. 저장과 조회는 사용자 토큰으로 PostgREST를 부르므로 RLS가 그대로 적용된다(PostgREST도 원래 서명과 만료만 확인한다). 남는 영향은 만료 전까지 그 회원 몫의 분석·검색 횟수를 쓰는 것이다. 정지된 회원은 만료 전까지 저장도 할 수 있고, 만료 뒤에는 토큰을 갱신하지 못한다. 정지된 회원의 토큰을 `GET /auth/v1/user`로 확인하면 `user_banned`(403)가 오며, 다시 시도해도 풀리지 않으므로 503이 아니라 `AUTH_INVALID`로 응답한다. 삭제된 회원은 외래 키 때문에 저장되지 않아 `saved: null`이 되고 요청 기록도 남지 않는다(호출 한도는 센다).
- 썸네일 복사: `thumbnailUrl` 호스트가 허용 목록(`i.ytimg.com`, `*.cdninstagram.com`, `*.fbcdn.net`, `*.tiktokcdn.com`, `*.tiktokcdn-us.com`)일 때만 받는다 (리다이렉트 불허, 5초, `image/jpeg|png|webp`, 2MB 이하). Storage `thumbnails` 버킷(공개 읽기) `{user_id}/{uuid}.{ext}`에 올린다.
  - 원본 CDN URL은 복사 성공 여부와 관계없이 `posts.thumbnail_source_url`에 저장한다 (https만).
  - 응답 `thumbnailUrl`과 My Page: `thumbnail_path`가 있으면 `{SUPABASE_URL}/storage/v1/object/public/thumbnails/{path}`, 없으면(복사 실패·시간 부족) 원본 CDN URL(만료됐을 수 있음 → 앱은 로드 실패 시 숨김), 둘 다 없으면 `null`.
- **처리 시간 상한**: 요청 시작부터 **40초** 마감(앱 타임아웃 45초 안). 토큰 확인·저장분 조회·캡션 수집·Claude·썸네일·업로드·RPC·정리의 타임아웃은 `min(단계 기본값, 남은 시간)`. 남은 시간이 0.5초 미만이면 그 단계를 건너뛴다. 캡션 수집은 Claude 몫 8초를 남기고 `min(수집 기본값, 남은 시간 - 8초)`(모자라면 `CAPTION_FETCH_FAILED`). 저장 단계는 RPC 몫 3초를 남기고 썸네일 다운로드·업로드에 각각 2초 이상 남을 때만 복사한다 — 시간이 모자라면 **썸네일을 건너뛰고 저장(RPC)을 우선**한다. 캐시·한도 저장소 호출(각 1.5초)은 고정. 시간이 모자라 건너뛴 단계는 `save_error=<단계> message=시간 부족...` 로그.
- 앱(My Page)은 supabase-js로 `posts`·`places`를 직접 읽고 지운다 (RLS). 게시물을 지우면 장소도 같이 지워진다(cascade). 썸네일 파일은 앱이 `thumbnails` 버킷에서 함께 지운다.
- 처리 순서 (캐시·호출 제한과 함께): 토큰 확인(`AUTH_INVALID`) → 저장분 조회(있으면 그대로 응답, 한도 미사용) → 캐시 조회(적중이면 한도 미사용) → Instagram이면 막힘 확인(`SERVICE_UNAVAILABLE`, 한도 미사용) → 호출 한도(`RATE_LIMITED`) → 분석 → 캐시 저장(응답을 막지 않음) → 자동 저장 → 응답. 캐시 적중 결과도 로그인 사용자면 저장된다.

## Response 4xx/5xx — 실패
```json
{ "ok": false, "platform": "tiktok | null", "error": { "code": "UNSUPPORTED_URL | CAPTION_FETCH_FAILED | LLM_FAILED | BAD_REQUEST | RATE_LIMITED | AUTH_INVALID | SERVICE_UNAVAILABLE", "message": "사람이 읽을 설명" } }
```
| code | HTTP | 의미 |
|------|------|------|
| BAD_REQUEST | 400 | body 없음 / url 없음 |
| AUTH_INVALID | 401 | 사용자 토큰으로 보이지만 검증 실패(만료·위조). 앱은 세션을 새로 고쳐 한 번 재시도하고, 그래도 실패하면 로그아웃 후 비로그인으로 재시도 |
| UNSUPPORTED_URL | 422 | YouTube·TikTok·Instagram 이외 |
| CAPTION_FETCH_FAILED | 502 | 캡션 수집 실패 |
| LLM_FAILED | 502 | Claude 호출·JSON 파싱 실패 |
| RATE_LIMITED | 429 | 호출 한도 초과 (2026-12-01 추가). `Retry-After` 헤더(초) |
| SERVICE_UNAVAILABLE | 503 | 일시적으로 처리할 수 없음 (2026-12-02 추가). 로그인 토큰을 확인할 수 없을 때, HikerAPI 잔액 소진(402, 공식 문서에서 확인되지 않음)·호출 초과(429)일 때와 그 뒤 막아 둔 동안(아래 "Instagram 막기")의 Instagram. `Retry-After`(초)가 붙는다. 앱은 `error.message`와 "다시 시도"를 보여 준다. 이 코드를 모르는 앱(빌드 3~7)도 `describeFailure`가 제목 "분석하지 못했어요"와 서버 문구, 재시도 버튼으로 처리하고 iOS 공유 확장은 "저장하지 못했어요 / 잠시 뒤 눌러서 다시 시도해요" 알림을 보낸다 |

### 호출 제한 (`RATE_LIMITED`)
- 외부 호출(캡션 수집 + Claude)을 하는 요청만 센다. **캐시 적중, `BAD_REQUEST`, `UNSUPPORTED_URL`은 세지 않는다.** 수집·분석이 실패해도 외부 호출을 했으면 센다.
- 검증된 로그인 회원은 `user:<uuid>`로, 비로그인과 익명 로그인(`is_anonymous`)은 IP 해시로 센다(2026-12-02 변경). 위조·만료 토큰은 `AUTH_INVALID`라 어느 한도도 쓰지 않고 외부 호출도 하지 않는다.
- 한도 (기본값, 관리자 한도 탭에서 조정. 적용 순서는 한도 탭 값 > 환경변수 > 기본값. 창은 KST 기준 고정 창):
  | 한도 | 기본 | 환경변수 |
  |---|---|---|
  | 회원당 1시간 | 20회 | 없음 |
  | 회원당 하루 | 50회 | 없음 |
  | 비로그인 전체 하루 | 30회 | 없음 |
  | 비로그인 IP당 1시간 (정시마다 초기화) | 5회 | `ANALYZE_LIMIT_IP_HOUR` |
  | 비로그인 IP당 하루 (자정 초기화) | 10회 | `ANALYZE_LIMIT_IP_DAY` |
  | 서비스 전체 하루 (회원 + 비로그인) | 150회 | `ANALYZE_LIMIT_GLOBAL_DAY` |
- Instagram 막기: HikerAPI가 402·429로 거절하면 402는 30분, 429는 60초 동안 Instagram 새 분석을 한도·외부 호출·요청 기록 없이 바로 503 `SERVICE_UNAVAILABLE`로 응답한다. 캐시 적중, 저장분, YouTube, TikTok은 그대로다. 표시는 `analyze_cache`의 `block:instagram` 행이고, 충전 직후 바로 풀려면 SQL Editor에서 이 행을 지운다. 저장소 오류면 막지 않는다. 거절된 첫 요청은 호출 한도를 1 쓰며(402가 하루 종일 이어지면 최대 48회 안팎), 요청 기록의 `hikerapi_calls`는 0이다.
- IP는 `cf-connecting-ip` → `x-real-ip` → `x-forwarded-for` 첫 항목 순으로 읽고, IPv6는 /64 단위로 묶는다. DB에는 IP 해시만 남는다.
- 초과 시 `429`, `platform`은 판별된 값, `error.message`는 다시 할 수 있는 때를 사람 말로 담는다
  (예: `요청이 너무 많아요. 50분 뒤에 다시 시도해 주세요`, `오늘 분석 한도를 다 썼어요. 내일 다시 시도해 주세요`, `오늘 로그인 없이 쓸 수 있는 분석을 다 썼어요. 로그인하면 이어서 분석할 수 있어요`).
  `Retry-After` 헤더는 다음 창이 열릴 때까지 남은 초.
- 캐시·한도 저장소(DB)에 장애가 나면 한도 없이 분석한다 (fail-open, 로그 `quota=error`).
- 앱: `Retry-After`가 3600초 이하(시간 한도)면 "다시 시도"를 보여 주고, 더 길면(일일·전체 한도) 숨긴다.

### 세부 규칙 (백엔드 구현에서 확정)
- POST가 아닌 요청 → `BAD_REQUEST` 400 (OPTIONS는 CORS preflight로 204, 본문 없음)
- `error.message`에는 외부 API 응답 본문·URL·키를 싣지 않는다 (진단 정보는 백엔드 로그의 `detail`에만)
- http(s) URL이 아니거나 해석할 수 없는 문자열 → `UNSUPPORTED_URL` 422
- 예상 못 한 예외는 발생 단계에 따라 `CAPTION_FETCH_FAILED` 또는 `LLM_FAILED`로 감싼다 (500 코드 없음)

### `sourceUrl` 정규화
| 플랫폼 | 입력 | 정규화 |
|--------|------|--------|
| YouTube | shorts (www, m.youtube.com) | `https://www.youtube.com/shorts/ID` |
| YouTube | youtu.be, watch (www, m.youtube.com) | `https://www.youtube.com/watch?v=ID` |
| TikTok | 일반 | `https://www.tiktok.com/@user/video/ID` |
| TikTok | vm/vt 단축 URL | 쿼리만 제거하고 그대로 (oEmbed가 처리) |
| Instagram | `/reels/CODE` | `https://www.instagram.com/reel/CODE/` |
| Instagram | `/reel/`, `/p/` | 쿼리 제거, 경로 유지 |
| Instagram | `/share/...` 공유 링크 | `https://www.instagram.com/share/.../` (쿼리 제거, 경로 유지. 수집 시 리다이렉트를 따라가 `/reel/CODE`·`/p/CODE`의 코드를 얻고, instagram.com 밖으로 나가거나 코드를 못 얻으면 `CAPTION_FETCH_FAILED`) |

## 로그 (백엔드, POC 확인용)
```
[analyze] platform=tiktok url=<정규화 URL>
[analyze] user=<uuid> | user=anon                                ← platform 다음, caption 앞
[analyze] platform=null url="<사용자 입력 url, JSON 문자열, 앞 300자>"   ← 지원하지 않는 URL
[analyze] caption="<앞 300자, JSON 문자열>" length=<전체 글자 수>
[analyze] cache=hit key=youtube:<ID> places=<개수>                    ← 캐시 적중 (외부 호출 없음)
[analyze] quota=ok ip_source=cf-connecting-ip                         ← 한도 통과 (IP를 어느 헤더에서 읽었는지)
[analyze] quota=exceeded limit=user_hour|user_day|anon_global_day|ip_hour|ip_day|global_day ip_source=... (회원은 ip_source=user)
[analyze] cache=error op=read|write detail="..."  /  quota=error ...   ← 저장소 장애 (분석은 계속)
[analyze] places=[...]
[analyze] saved post=<uuid> existing=<true|false> thumbnail=<path|null>
[analyze] save_error=<단계> message=... detail="..."
```
`save_error` 단계: `config`(Supabase URL·키 없음 → 비로그인 처리), `auth`(토큰을 확인할 수 없음 → 503), `lookup`(기존 저장분 조회 실패 → 일반 분석), `rpc`(저장 실패 → `saved: null`)는 저장이 안 된 경우다. `thumbnail`(복사 실패), `upload`, `cleanup`(업로드 파일 정리 실패)은 **저장은 되고** 썸네일만 원본 CDN URL로 남는 경우다.
```
[analyze] error=CAPTION_FETCH_FAILED message=... detail="<외부 응답 본문 등, URL·키 제거, 300자>"
```
`detail`은 있을 때만 붙는다.

## 좌표 보강 (analyze, 2026-12-02 추가, 응답 형식 변경 없음)
- Claude 추출 뒤 `lat`·`lng`가 없는 장소마다 카카오 로컬 키워드 검색(`GET https://dapi.kakao.com/v2/local/search/keyword.json`, 헤더 `Authorization: KakaoAK {KAKAO_REST_API_KEY}`)을 호출한다. 검색어는 `mapQuery(place_name, address)`(`_shared/maps.ts`).
- 결과 중 **이름이 일치하는 첫 항목**만 사용한다. 이름은 공백·특수문자를 빼고 소문자로 바꿔 비교한다.
  - `address`에서 시·도나 시·군·구를 읽을 수 있으면 결과 주소의 시·도·시군구가 같아야 하고, 이름은 같거나 한쪽이 다른 쪽을 포함해야 한다(포함일 때 짧은 쪽 3자 이상).
  - `address`가 없거나 "성수동"처럼 지역을 읽을 수 없으면 이름이 정확히 같을 때만 일치로 본다("스타벅스"는 "스타벅스 강남R점"과, "카페"는 "카페 어니언 성수"와 일치하지 않는다).
  - 일치하는 결과가 없으면 그 장소는 그대로 둔다.
- 보강 시간은 `min(2초, 남은 마감 시간 - RPC 몫 3초)`라 자동 저장을 밀어내지 않는다.
- 채우는 값: `lat`·`lng`(카카오 `y`·`x`), `address`가 비어 있을 때만 도로명 주소(없으면 지번 주소). 이름·카테고리·메뉴는 바꾸지 않는다. 지도 링크는 채운 좌표로 다시 만든다.
- 시간: 장소들을 병렬로 검색하고 전체 2초(남은 마감 시간이 더 짧으면 그만큼)로 끊는다. `KAKAO_REST_API_KEY`가 없거나 실패하면 보강을 건너뛰고 분석은 성공으로 응답한다. 로그 `[analyze] geocode=<채운 수>/<대상 수>`.
- 보강한 결과를 캐시·저장한다. 캐시 버전을 `v2`로 올려 보강 전에 캐시된 결과는 읽지 않는다.

## 마감일 (analyze, 2026-12-02 추가, 마이그레이션 `20261202160000_place_deadline.sql`)
- 장소에 **선택 필드** `ends_on`(KST 달력 날짜 `YYYY-MM-DD`, 앱은 남은 날도 KST 날짜로 센다)·`ends_reason`(`popup` 팝업스토어 / `limited` 기간 한정 / `seasonal` 시즌·계절 메뉴 / `null` 이유 모름)이 붙을 수 있다. 마감 단서가 없으면 **두 필드 모두 생략**한다(대부분의 장소). 구버전 앱은 모르는 필드라 무시하고, 새 앱은 없으면 `null`로 본다.
- 채우는 조건: 캡션에 끝 날짜가 월·일 숫자로 적혀 있을 때만("12월 31일까지", "~12.31", "12/1~12/31"의 끝 날짜). "이번 주말까지", "이달 말까지", "곧 종료", "겨울 한정"은 채우지 않는다. 프롬프트로 지시하고 서버가 다시 검증한다(`_shared/endsOn.ts`).
  - 모델이 낸 월·일이 캡션의 숫자 날짜 표현에 있어야 한다(없으면 지어낸 것으로 보고 버림). 앞뒤가 숫자인 표기(전화번호 등)는 날짜로 보지 않는다.
  - 캡션에 그 날짜의 연도가 있으면 그 연도(두 자리면 20xx). 범위(`~`, `-`, `부터`)의 끝 날짜에 연도가 없으면 앞 날짜의 연도를 물려받고, 끝 월이 시작 월보다 작으면 다음 해로 본다("2025.12.1~2.28" → 2026-02-28).
  - 연도가 전혀 없으면 작년·올해·내년 중 분석일(KST)에 가장 가까운 날짜로 정한다(거리가 같으면 모델이 낸 연도). 지난 날짜가 더 가까우면 다음 해로 밀지 않고 그대로 둔다("10월 31일까지"를 12월 2일에 분석 → 2026-10-31, 끝남).
  - 분석일 ±366일 밖이거나 실제 없는 날짜(2월 30일 등)면 버린다. 이미 지난 마감은 그대로 둔다 → 앱은 "끝났어요"로 표시하고 리마인드하지 않는다.
  - `ends_reason`은 별칭(`팝업`, `기간 한정`, `시즌 메뉴` 등)을 세 값 중 하나로 바꾸고 그 밖의 값은 `null`로 둔다.
- 요청에는 user 메시지 맨 앞에 `오늘 날짜(한국 시간): YYYY-MM-DD`를 넣는다(연도 판단용).
- 캐시 버전을 `v3`로 올렸다. 마감일을 찾기 전 결과(`v2`)는 읽지 않는다.
- 저장: `places.ends_on date`·`ends_reason text`(check: 세 값 또는 null, 이유는 날짜가 있을 때만). `save_analysis` 시그니처는 그대로이며 `p_places` 원소의 `ends_on`·`ends_reason`을 검증(`YYYY-MM-DD` 실제 날짜, 이유 세 값)해 저장한다. 두 필드가 없는 요청(구버전 함수)도 그대로 받는다. 형식이 틀리면 저장 전체를 막지 않고 그 필드만 `null`로 저장한다(날짜가 틀리면 이유도 `null`).
- 저장분 응답(`X-Analyze-Cache: saved`)과 My Page 조회도 같은 두 필드를 읽는다(앱의 `places` select에 `ends_on, ends_reason` 추가는 2차 통합에서).
- 반영 순서: **마이그레이션 → 함수 배포**. 함수의 저장분 조회가 새 컬럼을 select 하므로 반대 순서면 저장분 조회가 실패(`save_error=lookup`)해 같은 게시물도 다시 분석한다.
- 장소 편집(`add`·`update`)은 마감일을 받지도 바꾸지도 않는다(수정해도 기존 마감 유지).

## 장소 편집 — `places` 함수 (로그인 사용자, 2026-12-02 추가)
`POST {SUPABASE_URL}/functions/v1/places`, 헤더는 analyze와 같다(`Authorization: Bearer <사용자 access token>`, `apikey`). 게이트웨이 JWT 검증은 끄고(`verify_jwt = false`) 함수가 analyze와 같은 방식(토큰 서명 검증, 판단할 수 없으면 `GET /auth/v1/user`)으로 사용자를 확인한다. 사용자 토큰이 아니면 401 `AUTH_REQUIRED`.

| action | 요청 본문 | 성공 응답 (200) |
|---|---|---|
| `search` | `{ "action": "search", "query": "가게 이름 (1~100자)" }` | `{ "ok": true, "results": [SearchResult] }` (최대 10개) |
| `add` | `{ "action": "add", "postId": "<uuid>", "place": PlaceInput }` | `{ "ok": true, "place": SavedPlace }` |
| `update` | `{ "action": "update", "placeId": "<uuid>", "place": PlaceInput }` | `{ "ok": true, "place": SavedPlace }` |

- `SearchResult` = `{ "place_name", "address" (도로명, 없으면 지번), "category" (카카오 category_name의 마지막 단계, 없으면 null), "lat", "lng" }`.
- `PlaceInput` = `{ "place_name" (필수), "address"?, "category"?, "lat"?, "lng"?, "recommended_menu"? (문자열 배열), "mood"? }`. `lat`·`lng`는 둘 다 있거나 둘 다 없다. 길이 상한은 저장과 같고 앞뒤 공백을 뺀 문자 수(코드 포인트)로 잰다(`place_name` 1~200자, `address` 300, `category` 50, `mood` 100, 메뉴 20개×100자).
- `update`는 보낸 필드로 장소를 **통째로 바꾼다**(빠진 선택 필드는 null·빈 배열). 이름이나 주소가 바뀌면 앱은 검색 결과를 고르게 해 좌표도 같이 보낸다. 좌표 없이 이름만 고친 경우 서버는 좌표를 지운다.
- `SavedPlace` = My Page가 `places`에서 읽는 행과 같은 필드: `id`, `post_id`, `position`, `place_name`, `address`, `category`, `recommended_menu`, `mood`, `lat`, `lng`, `naver_map_url`, `kakao_map_url`, `origin`, `created_at`, `updated_at`.
- 지도 링크는 서버가 `buildMapLinks`로 만든다(앱이 보내지 않는다).
- 삭제는 함수를 거치지 않고 앱이 supabase-js로 `places` 행을 직접 지운다(RLS 본인 행 삭제).

실패 응답은 `{ "ok": false, "error": { "code", "message" } }`.

| code | HTTP | 언제 |
|---|---|---|
| `BAD_REQUEST` | 400 | JSON이 아니거나 action·필드 형식·길이가 맞지 않음 |
| `AUTH_REQUIRED` | 401 | 사용자 토큰이 없거나 검증 실패. RPC 401·403은 토큰 오류 코드(GoTrue `bad_jwt`·`session_not_found`·`session_expired`·`user_not_found`, PostgREST `PGRST301`~`PGRST303`)일 때만 |
| `NOT_FOUND` | 404 | 게시물·장소가 없거나 본인 것이 아님 |
| `LIMIT_EXCEEDED` | 409 | 게시물당 장소 20개 초과 |
| `RATE_LIMITED` | 429 | 사용자당 `search`·`nearby`·`course` 합산 시간 60회·하루 300회 초과 (`Retry-After` 헤더). 한도는 요청 형식 검증 뒤, 기준 장소 조회 전에 차감하므로 404·좌표 없음 응답도 1회로 센다 |
| `SEARCH_FAILED` | 502 | 카카오 검색 실패·시간 초과(3초) |
| `CONFIG_MISSING` | 500 | `KAKAO_REST_API_KEY` 등 서버 설정 없음 |
| `SERVICE_UNAVAILABLE` | 503 | auth 서버·PostgREST 장애, 게이트웨이 키 오류(`Invalid API key`), RPC 5xx·네트워크 오류. 서버 설정 문제로 앱이 로그아웃하지 않도록 401과 구분한다 |

### 주변 추천 — `nearby` action (2026-12-02 추가)
요청 `{ "action": "nearby", "placeId": "<uuid>" }` → 성공 `{ "ok": true, "center": { "place_name", "lat", "lng" }, "saved": [NearbySaved], "suggestions": [SearchResult & { "distance_m" }] }`.
- 기준 장소는 사용자 본인의 `places` 행이어야 하고 좌표가 있어야 한다. 없거나 남의 것이면 404 `NOT_FOUND`, 좌표가 없으면 400 `BAD_REQUEST`(message에 좌표 없음).
- `saved`: 같은 사용자가 저장한 다른 장소 중 기준점에서 1km 안에 있는 것, 가까운 순 최대 5개. 같은 게시물의 장소와 기준 장소 자신은 뺀다. `NearbySaved` = `{ "id", "post_id", "place_name", "address", "category", "lat", "lng", "distance_m" }`. 조회는 사용자 토큰으로 PostgREST를 호출하고(RLS), 위경도 사각형으로 먼저 거른 뒤 거리를 계산한다.
- `suggestions`: 카카오 로컬 카테고리 검색(`GET https://dapi.kakao.com/v2/local/search/category.json`, `x`=경도, `y`=위도, `radius=800`, `sort=distance`)을 음식점(`FD6`)과 카페(`CE7`)로 각각 한 번 호출한다. 결과 중 이름이 기준 장소나 `saved`, 같은 게시물의 장소와 일치하는 것(좌표 보강의 이름 정규화 기준)은 빼고, 음식점과 카페를 번갈아 섞어 가까운 순으로 최대 6개를 돌려준다. 형식은 `SearchResult`에 `distance_m`(정수, 카카오 `distance`)를 더한 것이다.
- 카카오 호출 하나가 실패하면 나머지 결과만으로 응답한다. 둘 다 실패하거나 `KAKAO_REST_API_KEY`가 없으면 `saved`만 채우고 `suggestions`는 빈 배열로 200을 돌려준다(장애 시에도 저장한 근처 장소는 보이게, `nearby`는 `CONFIG_MISSING`을 쓰지 않는다). 시간 상한은 카카오 호출 각 3초.
- 섞는 방식: 음식점과 카페를 각각 거리순으로 세운 뒤 순번마다 하나씩 번갈아 놓는다(같은 순번이면 가까운 쪽 먼저). 그래서 전체 목록이 엄격한 거리순은 아니다.
- 사각형 조회는 최대 1,000행까지 읽고, 같은 게시물 장소 이름은 거리와 관계없이 따로 조회해 제외한다.
- 호출 한도는 `search`와 같은 사용자당 시간 60회·하루 300회를 함께 쓴다(`nearby` 1회 = 1회).
- 추천 장소를 담을 때 앱은 기존 `add`를 쓴다(게시물은 지금 보고 있는 게시물, `origin = 'user'`).

### 가 봤어요 + 한 줄 기록 (2026-12-02 추가, 마이그레이션 `20261202120000_place_visits.sql`)
- `places`에 `visited_at timestamptz`(null = 아직 안 감), `visit_note text`(null 허용, 앞뒤 공백 뺀 1~200자) 추가.
- 앱은 함수를 거치지 않고 supabase-js로 `rpc/set_place_visit(p_place_id uuid, p_visited boolean, p_note text)`를 부른다. security definer, `set search_path = ''`, 소유자 = `auth.uid()` 검증(아니면 예외 `NOT_FOUND`, errcode `P0002`), `p_note`는 앞뒤 공백 문자(탭·줄바꿈·CR·유니코드 공백 포함)를 지운 뒤 빈 문자열이면 null, 200자(코드 포인트) 초과면 예외 `BAD_REQUEST`(errcode `22023`). `p_visited = true`면 `visited_at`을 기존 값이 있으면 유지, 없으면 `now()`로 두고 `visit_note`를 p_note로 바꾼다. `false`면 `visited_at`·`visit_note`를 모두 null로. `updated_at = now()`. 반환은 바뀐 `public.places` 행. `authenticated`에게만 실행 권한.
- My Page·상세 조회의 `places` select에 `visited_at`, `visit_note`를 더한다. 마이그레이션 전 서버에서는 기존 대체 조회(`selectPostsWithFallback`)가 컬럼 없음(42703)을 처리한다.

### 코스 만들기 — `course` action (2026-12-02 추가)
요청 `{ "action": "course", "placeIds": ["<uuid>", ...], "slots": ["lunch", "sight", "cafe", "dinner"], "transport": "walk" }` → 성공 `{ "ok": true, "course": { "transport", "stops": [CourseStop], "missing": [slot], "total_distance_m" } }`.
- `placeIds`: 후보로 쓸 본인 저장 장소 1~30개(uuid, 중복은 하나로). 사용자 토큰으로 PostgREST를 조회하므로 남의 것·없는 id는 빠진다. 좌표가 있는 후보가 하나도 없으면 400 `BAD_REQUEST`(message에 좌표 없음).
- `slots`: `lunch`(점심)·`sight`(볼거리)·`cafe`(카페)·`dinner`(저녁) 중 1~4개, 중복 불가. 응답은 항상 이 순서다. `transport`: `walk`·`transit`·`car`.
- 장소 종류는 `category` 문자열로 정한다. 카페·커피·디저트·베이커리 등은 카페, 관광·공원·전시·미술관·데이트 등은 볼거리, 숙소·술집·주점·바는 후보에서 뺀다. 나머지 음식 카테고리는 식사(점심·저녁)다. category가 없는 장소는 배치하지 않는다.
- 저장 장소 배치: 칸마다 그 종류의 후보 또는 빈 칸으로 모든 조합을 따져 ① 이동수단 구간 상한(직선 거리, 걷기 1.5km·대중교통 5km·자동차 15km)을 넘는 구간 수가 적은 순 ② 채운 칸이 많은 순 ③ 총 거리에 되돌아가는 거리의 절반을 더한 비용이 적은 순으로 고른다(2026-12-02 변경, 요청·응답 형식은 그대로). 한 장소는 한 칸에만 놓는다.
- 빈 칸 채우기: 카카오 카테고리 검색(`FD6` 식사, `AT4` 뒤 결과가 없으면 `CT1` 볼거리, `CE7` 카페)을 빈 칸마다 호출한다. 기준점은 앞 칸 저장 장소, 없으면 뒤 칸, 둘 다 없으면 후보 좌표 평균이다. 반경은 걷기 800m·대중교통 2km·자동차 5km. 결과 중 이름이 후보 장소·코스의 다른 칸과 같은 곳은 빼고, 앞 칸과 뒤 칸까지 거리 합에 코스 전체에서 되돌아가는 거리의 절반을 더한 비용이 가장 적은 곳을 고른다. 카카오 실패·결과 없음·`KAKAO_REST_API_KEY` 없음이면 그 칸은 `missing`에 넣고 200으로 응답한다.
- `CourseStop` = `{ "slot", "source" ("saved" | "suggested"), "place_id" (saved면 places.id, 아니면 null), "place_name", "address", "category", "lat", "lng", "naver_map_url", "kakao_map_url", "leg_distance_m" (바로 앞 칸에서 직선 거리 m 정수, 첫 칸 null) }`. `total_distance_m`은 `leg_distance_m` 합.
- 호출 한도(2026-12-02 변경): `course` 전용 사용자당 시간 10회·하루 30회(KST, 저장소 키 `places-course:user:`)와 `search`·`nearby` 공통 버킷(시간 60회·하루 300회)을 한 번에 1씩 함께 쓴다(둘 중 하나라도 넘으면 아무것도 세지 않고 429 `RATE_LIMITED` + `Retry-After`, message는 "코스 짜기가 너무 많아요…" 또는 "오늘 코스 짜기 한도를 다 썼어요…"). 카카오 호출은 칸마다 3초, 최대 5번(볼거리 칸은 2번까지)이라 사용자당 카카오 호출은 하루 최대 150번이다. 한도 저장소 오류는 허용(fail-open, `search`와 같음).
- 취향 문장(2차, 선택): 요청에 `"taste": "조용한 곳 위주로"`(공백 정리 후 1~100자, 빈 문자열·null은 없음으로 본다, 넘으면 400)를 넣으면 Claude Haiku(`claude-haiku-5-5`, thinking 끔, 8초)에 후보 이름·카테고리만 짧은 id(`c1`…)로 보내 `preferred`·`avoid`·한 줄 `summary`(60자)를 받는다. `avoid` 후보는 빼고(다 빠지면 그대로), 배치 기준 ②(채운 칸 수) 다음에 ③ 선호 장소 수가 많은 조합을 고른다. 한도는 사용자당 하루 10회 + 전체 하루 100회(KST, 저장소 키 `course-taste:`). 한도를 셀 수 없으면 Claude를 부르지 않는다(fail-closed): 한도 저장소가 없으면 `reason: "off"`, 저장소 오류면 `"failed"`. Claude를 부른 뒤에는 토큰을 `analyze_events`에 한 행(`outcome = 'course_taste'`, `platform` null, `cache` `off`)으로 남겨 관리자 비용 화면에 더한다(관리자 요청·실패 수에서는 뺀다). 응답 `course.taste` = `{ "applied": boolean, "reason": null | "none" | "off" | "limit" | "failed", "summary": string | null }`. 한도 초과·키 없음·호출 실패여도 취향 없이 200이다. 앱은 취향 문장이 있을 때 시간 상한을 25초로 늘린다.

### 코스 저장·후기 (2026-12-02 추가, 마이그레이션 `20261202130000_courses.sql`)
- 테이블 `courses`(제목·동네·날짜·이동수단·인원·상태 `planned|active|done`·`is_public`·총 거리), `course_stops`(칸 순서·slot·source·`place_id` (places on delete set null)·이름·주소·카테고리·좌표·지도 링크·구간 거리), `reviews`(칸당 1개: `rating` 1~5, `body` null 또는 1~500자, `visited_at`). RLS 본인 행만. `authenticated` 권한은 `courses`·`reviews` select·delete, `course_stops` select. 코스를 지우면 칸·후기가 cascade로 지워진다.
- 앱은 함수를 거치지 않고 supabase-js로 RPC를 부른다(모두 security definer, `set search_path = ''`, `authenticated`만 실행).
  - `rpc/save_course(p_title text, p_region_label text, p_course_date date, p_transport text, p_party_size smallint, p_stops jsonb) → uuid`: `p_stops`는 `CourseStop` 배열(1~4개, 코스 순서, slot 중복 불가). 제목 1~60자, 동네 60자 이하, 인원 1~20. `place_id`가 본인 장소가 아니면 null로 저장한다. 사용자당 코스 200개를 넘으면 `LIMIT_EXCEEDED`(errcode `22023`), 형식 오류는 `BAD_REQUEST`(22023), 길이·지도 URL 접두사·좌표 범위는 테이블 check 제약(23514)이 막는다.
  - `rpc/set_course_status(p_course_id uuid, p_status text) → courses`: `planned` ↔ `done`만 (`active`는 2차 방문 감지에서 연다). 없거나 남의 것이면 `NOT_FOUND`(P0002).
  - `rpc/save_stop_review(p_stop_id uuid, p_rating smallint, p_body text) → reviews`: 칸 후기 저장·수정(있으면 덮어씀). 글은 앞뒤 공백을 지우고 비면 null, 500자 초과는 `BAD_REQUEST`. 칸이 저장 장소를 가리키면 그 장소의 `visited_at`이 비어 있을 때 `now()`로 채운다(`visit_note`는 그대로). 글이 바뀌면 `body_public`을 `false`로 되돌린다(20261202170000, 별점만 바꾸면 그대로).
  - `save_course` 입력 검증 보강(20261202170000): 제목·동네·장소 이름·주소·카테고리는 후기 글과 같은 공백 집합(공백·탭·줄바꿈·CR·VT·FF·NBSP·전각 공백·BOM)으로 앞뒤를 지우고, 제어문자(U+0001~U+001F, U+007F)가 있거나 위도 -90~90·경도 -180~180·`leg_distance_m` 0~1,000,000을 벗어나거나 이름 1~200자·주소 300자·카테고리 50자·지도 URL 접두사·2048자를 어기면 `BAD_REQUEST`(22023). 예전처럼 check 제약(23514)까지 가지 않는다.
- 조회: `courses` select + `course_stops(..., reviews(...))` 중첩 select. 삭제: `courses`·`reviews` 행 직접 삭제.

### 코스 활성화 (2차, 마이그레이션 `20261202140000_course_activation.sql`)
- `courses.activated_at timestamptz` 추가. `status = 'active'`일 때만 값이 있다(check 제약). 사용자당 활성 코스는 하나(부분 유일 인덱스).
- `rpc/activate_course(p_course_id uuid) → courses`: 날짜가 오늘(KST)이거나 비어 있는 코스만 켠다(비어 있으면 오늘로 채움). 다녀온(`done`) 코스·다른 날 코스는 `BAD_REQUEST`(22023), 없거나 남의 것은 `NOT_FOUND`(P0002). 다른 활성 코스는 `planned`로 되돌린다.
- `rpc/set_course_status`는 그대로 `planned`·`done`만 받고 `activated_at`을 지운다(코스 끝내기 = `planned`).
- 활성 상태는 `activated_at`에서 12시간 뒤 끝난 것으로 본다(앱이 판단). 방문 감지(지오펜싱)·도착 알림은 기기 안에서만 하고 서버로 위치를 보내지 않는다. 알림 `data.url` = `lifecuration://course/<courseId>?review=<stopId>` → 앱 경로 `/course/<courseId>?review=<stopId>`.

### 공개 코스 (3차, 마이그레이션 `20261202150000_public_courses.sql`)
- 사용자 결정 1·3·5: 무료는 동네별 최신 3개, 프리미엄(`my_plan() = 'premium'`)은 최신 50개와 가져오기. 코스는 작성자가 고를 때만 공개(기본 비공개), 작성자는 익명 닉네임. 후기는 별점만 공개하고 글은 작성자가 고를 때만. 결제는 구현하지 않는다.
- 컬럼: `courses.published_at`(공개일 때만 값이 있다), `courses.hidden_at`(신고 3건이면 자동), `reviews.body_public boolean default false`. 테이블 `course_reports`(코스·신고자·사유 `spam|inappropriate|privacy|other`, 한 사람 한 번, service_role만 조회).
- RPC (모두 security definer, `authenticated`만):
  - `set_course_public(p_course_id uuid, p_public boolean) → courses`, `set_review_body_public(p_stop_id uuid, p_public boolean) → reviews`: 본인 것만(아니면 `NOT_FOUND`).
  - `public_course_regions() → table(region text, course_count int)`: 공개·숨김 아님 코스가 있는 동네(최대 50).
  - `public_courses(p_region text) → jsonb { plan, total, locked, courses: [{ id, title, region, transport, total_distance_m, published_at, nickname, mine, stops: [{ slot, place_name, category, address, lat, lng, naver_map_url, kakao_map_url, leg_distance_m, source, rating, review_body }] }] }`. 회원 id·날짜·인원·카카오 정보는 돌려주지 않는다. `nickname`은 회원 id에서 정해지는 "형용사 명사 #0000"(`anon_nickname`). `review_body`는 `body_public`일 때만.
  - `copy_public_course(p_course_id uuid) → uuid`: 프리미엄만(무료는 22023 `PLAN_REQUIRED`). 장소 이름·좌표·지도 링크만 복사하고 `place_id`·후기는 가져오지 않는다(`source = 'suggested'`). 코스 200개 상한(`LIMIT_EXCEEDED`).
  - `report_course(p_course_id uuid, p_reason text) → boolean`: 본인 코스·숨긴 코스는 `NOT_FOUND`. 서로 다른 3명이 신고하면 `hidden_at = now()`.
- 원본 테이블 RLS는 그대로 본인 행만이다.

### 공개 코스 관리 (App Store 1.2 UGC, 마이그레이션 `20261202170000_course_moderation.sql`)
- 이 작성자 숨기기: 테이블 `course_author_blocks(user_id, blocked_user_id)`(RLS, 정책 없음, `anon`·`authenticated` 권한 없음, service_role만). 앱에는 작성자 id를 주지 않으므로 코스 id로 요청한다.
  - `rpc/block_course_author(p_course_id uuid) → boolean`: 공개 중인 코스의 작성자를 숨긴다. 본인 코스·없는 코스·비공개 코스는 `NOT_FOUND`(P0002), 500명 넘게 숨기면 `LIMIT_EXCEEDED`(22023).
  - `rpc/clear_course_author_blocks() → integer`: 숨긴 작성자를 모두 다시 보이게 한다(반환 = 해제 수).
  - `public_course_regions()`·`public_courses()`는 숨긴 작성자의 코스를 빼고 센다. `public_courses` 응답에 `blocked_authors`(내가 숨긴 작성자 수)를 더한다.
- 이용 규칙 동의: `user_profiles.course_terms_accepted_at`.
  - `rpc/accept_course_terms() → timestamptz`: 처음 동의한 시각을 남긴다(다시 불러도 처음 시각 유지). `rpc/course_terms_accepted_at() → timestamptz | null`.
  - `set_course_public(p_course_id, true)`는 동의가 없으면 `TERMS_REQUIRED`(22023). 공개 해제(`false`)는 동의와 관계없다.
  - 앱은 공개를 켤 때 노출 항목(코스 이름·동네·이동수단·총 거리·공개 시각, 장소 이름·주소·좌표·카테고리·별점)을 안내하고, 칸의 저장 장소 중 `places.origin = 'user'`(직접 추가하거나 고친 장소)가 있으면 이름을 들어 경고한다. 동의 전이면 이용 규칙(불쾌한 내용·광고·남의 개인정보 금지, 위반 시 숨기거나 삭제)을 함께 보이고 확인을 누르면 `accept_course_terms` → `set_course_public` 순서로 부른다.
- 신고 관리(최고 관리자만, 함수가 `is_super_admin()`을 검사, 아니면 42501):
  - `rpc/admin_list_course_reports(p_limit int default 100) → table(course_id, title, region, nickname, is_public, hidden_at, moderated_at, report_count, open_report_count, reasons text[], last_reported_at)`: 신고가 1건 이상인 코스, 숨김 먼저·최근 신고 순, 최대 200. 작성자는 익명 닉네임만.
  - `rpc/admin_set_course_hidden(p_course_id uuid, p_hidden boolean) → table(course_id, hidden_at)`: 숨기기·복구. 어느 쪽이든 `courses.moderated_at = now()`. 없는 코스는 `NOT_FOUND`.
  - `report_course`는 `moderated_at` 뒤에 들어온 신고만 자동 숨김(서로 다른 3명)에 센다. 처리 뒤 같은 사람이 다시 신고하면 새 신고로 센다.
- 관리자 사용량 함수(`admin_overview`·`admin_daily_usage`·`admin_month_usage`)는 `outcome = 'course_taste'` 행을 요청·새 분석·실패 수에서 빼고 토큰 합계에는 넣는다.

### DB (마이그레이션 `20261202110000_place_editing.sql`)
- `places`에 `origin text not null default 'ai' check (origin in ('ai', 'user'))`, `updated_at timestamptz not null default now()` 추가. 함수로 추가·수정한 장소는 `origin = 'user'`.
- `rpc/add_place(p_post_id, p_place jsonb, p_naver_map_url, p_kakao_map_url)`, `rpc/update_place(p_place_id, p_place jsonb, p_naver_map_url, p_kakao_map_url)`: security definer, `set search_path = ''`. 게시물·장소 소유자가 `auth.uid()`가 아니면 `NOT_FOUND`로 처리할 수 있게 예외를 낸다. 입력 상한과 지도 링크 접두사는 `save_analysis`와 같이 검증한다. `add_place`의 `position`은 그 게시물의 최댓값 + 1이고, 장소가 20개면 거부한다. `authenticated`에게만 실행 권한을 준다.
- 함수는 사용자 토큰으로 RPC를 호출한다(service_role 미사용).

## 관리자 고도화 (2026-12-02 추가, 마이그레이션 `20261202180000_admin_insights.sql`, 설계 `docs/product/admin.md`)
분석 응답(`analyze`)과 `places` 응답 형식은 바뀌지 않는다. 한도 값만 DB 설정에서 읽는다.

### 리마인드·도착 알림 기록 (로그인 회원, 앱이 supabase-js로 직접 호출)
- `rpc/log_reminder_shown(p_place_id uuid, p_channel text, p_shown_at timestamptz default null) → boolean`: `p_channel`은 `result`(결과 화면 카드)·`notification`(공유 완료 알림). 본인 장소가 아니면 `false`. `p_shown_at`은 `notification`에서만 사용하고 `result`는 항상 서버 시각으로 기록한다. 7일보다 오래됐거나 5분 넘게 미래면 서버 시각. 같은 날(KST) 같은 장소·경로는 한 번만 남는다. 잘못된 경로는 `BAD_REQUEST`(22023), 비로그인 42501.
- `rpc/log_course_arrival_opened(p_stop_id uuid) → boolean`: 코스 도착 알림을 눌러 연 칸. 본인 칸이 아니면 `false`.
- 앱은 결과를 기다리지 않고 실패해도 흐름을 막지 않는다. `notification` 기록은 실패하면 기기에 보관했다가 다음 동기화 때 다시 보낸다. 테이블 `reminder_events`는 RLS + 정책 없음, `anon`·`authenticated` 권한 없음.

### 관리자 RPC (최고 관리자만, 아니면 42501)
- `rpc/admin_core_metrics() → jsonb`: `{ visit: {places, visited, recent_places, recent_visited, matured_places, matured_visited_30d}, visit_days: {buckets: [{label, count}], median_days}, wau: [{week_start, users}] (8주), wau_now, reminders: [{channel, shown, matured, matured_visited, in_progress}], course: {created, activated, arrival_opened, reviewed} }`. 최고 관리자 본인 데이터 제외. 리마인드 전환율 = `matured_visited / matured`(14일이 지난 노출), `activated`는 한 번이라도 시작한 코스(`courses.first_activated_at`).
- `rpc/admin_failure_insights(p_days int default 30, p_limit int default 30) → jsonb`: `{ days, platforms: [{platform, requests, failed, ok, zero_places}], codes: [{platform, code, count}], saved: {posts, empty_posts, ai_places, ai_no_coords, ai_no_address_no_coords}, unlocated: [{place_name, address, category, platform, source_url, caption_excerpt, created_at}], empty_posts: [{platform, source_url, caption_excerpt, created_at}] }`. `p_days` 1~180, `p_limit` 1~100. 회원 식별자는 없다. `unlocated`는 `origin = 'ai'` 장소만, 캡션은 앞 200자. 목록의 `created_at`은 KST 날짜(`YYYY-MM-DD`), `source_url`은 TikTok 단축 링크·Instagram `/share/`면 null.
- `rpc/admin_list_settings() → table(key, value, default_value, min_value, max_value, updated_at, used_now, used_scope)`: `value` null = 기본값. `used_scope`는 `global`(서비스 전체 카운터) 또는 `max_subject`(가장 많이 쓴 IP·회원 한 명). 시간 한도는 이번 KST 시간, 나머지는 오늘.
- `rpc/admin_set_setting(p_key text, p_value integer) → void`: `p_value` null이면 기본값으로 되돌림. 모르는 키 `UNKNOWN_KEY`, 범위 밖 `OUT_OF_RANGE`(둘 다 22023). 바뀔 때만 이력을 남긴다.
- `rpc/admin_setting_history(p_limit int default 30) → table(key, old_value, new_value, changed_at, changed_by_name)`: 최대 100.
- 설정 키·기본값·범위: `analyze.global_per_day` 150(1~500), `analyze.user_per_hour` 20(1~200)·`analyze.user_per_day` 50(1~500)·`analyze.anon_global_per_day` 30(1~500)(`20261202185000_user_rate_limits.sql`), `analyze.ip_per_hour` 5(1~200), `analyze.ip_per_day` 10(1~1000), `taste.global_per_day` 100(1~2000), `taste.user_per_day` 10(1~100), `places.search_per_hour` 60(1~600), `places.search_per_day` 300(1~5000), `places.course_per_hour` 10(1~100), `places.course_per_day` 30(1~500).
- `analyze`·`places` 함수는 `app_settings`를 service_role로 읽어 60초 캐시한다. 값이 있으면 환경변수·코드 기본값보다 우선하고, 못 읽으면 마지막으로 읽은 값, 그것도 없으면 환경변수·기본값으로 동작한다.

### 관리자 함수 `admin` (`POST /functions/v1/admin`)
- 헤더 `Authorization: Bearer <사용자 access token>`, 본문 `{ "action": "hikerapi_balance" }`.
- 200 `{ "ok": true, "hikerapi": { "requests": 87, "amount": 0.5, "currency": "USD" } }`. `requests` = HikerAPI 남은 호출 수(실시간), `amount` = 남은 금액(한 시간마다 정산, 없으면 null).
- 실패 `{ "ok": false, "error": { "code", "message" } }`: `BAD_REQUEST` 400, `AUTH_REQUIRED` 401(토큰 없음·잘못됨), `FORBIDDEN` 403(최고 관리자 아님), `CONFIG_MISSING` 500(`HIKERAPI_KEY` 없음), `UPSTREAM_FAILED` 502.
- 함수는 사용자 토큰으로 `rpc/is_super_admin`을 불러 권한을 확인한다. HikerAPI 키는 응답·로그에 남기지 않는다. 게이트웨이 JWT 검증은 끈다(`verify_jwt = false`).

## 문장 추천과 투표 — `polls` 함수 (2026-12-02 추가, 마이그레이션 `20261202200000_prompt_polls.sql`, 설계 `docs/product/prompt-poll.md`)
- `POST /functions/v1/polls`, 본문 `{ "action": ... }`. 게이트웨이 JWT 검증은 끈다(`verify_jwt = false`).
- 회원 액션(`parse`·`recommend`·`create`·`mine`·`close`·`reopen`·`reset`·`delete`)은 `places`와 같은 방식으로 사용자 토큰을 확인한다. 공개 액션(`view`·`vote`·`report`)은 토큰을 확인하지 않으며 웹 투표 페이지가 헤더 없이 호출한다.
- `status`는 토큰 없이 호출하며 `{ ok: true, ready: boolean }`을 돌려준다. `POLL_WEB_BASE_URL`·`ANALYZE_IP_SALT`·service_role 키가 모두 있고 마이그레이션이 적용됐으면(`polls_ready` RPC) `ready: true`. 하나라도 없으면 `parse`·`recommend`·`create`는 Claude·카카오 호출과 한도 차감 전에 `CONFIG_MISSING`으로 답한다. 공개 액션은 환경변수가 없을 때 `CONFIG_MISSING`으로 답한다. DB가 일시적으로 답하지 않으면 `SERVICE_UNAVAILABLE`로 답하며 준비 안 됨으로 판정하지 않는다. 함수 인스턴스는 DB 확인 결과를 준비됨이면 5분, 안 됨이면 30초 동안 기억하고 앱도 같은 시간 동안 다시 묻지 않는다.
- CORS는 `POLL_WEB_BASE_URL`의 출처를 허용한다(로컬 주소면 다른 로컬 주소도). 공개 액션에 다른 `Origin`이 있으면 `FORBIDDEN`으로 거절한다.
- 실패 `{ "ok": false, "error": { "code", "message" } }`: `BAD_REQUEST` 400, `AUTH_REQUIRED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFIRM_REQUIRED`·`LIMIT_EXCEEDED`·`CLOSED` 409, `RATE_LIMITED` 429(`Retry-After`), `CONFIG_MISSING` 500, `SEARCH_FAILED` 502, `SERVICE_UNAVAILABLE` 503.
- 요청 본문이 8KB를 넘으면 `BAD_REQUEST`로 거절한다.

타입:
- `PollKind` = `"meal" | "cafe" | "sight" | "bar"`
- `Conditions` = `{ region: string | null, date: "YYYY-MM-DD" | null, kind: PollKind | null, keyword: string | null }`. `region` 20자 이하(한글·영문·숫자·공백·`·`), `keyword` 15자 이하.
- `Candidate` = `{ source: "saved" | "suggested", place_id: uuid | null, place_name, address: string | null, category: string | null, lat: number | null, lng: number | null, naver_map_url, kakao_map_url, reason: string, manual: boolean, sig?: string }`. `sig` = 검색 결과 후보의 서명(회원·제목 지역별, 24시간). `manual` = 직접 추가하거나 고친 장소. `reason`은 앱에서만 보여 주고 투표 링크에는 넣지 않는다.
- `SignedRegion` = `{ label: string, sig: string }`. 서버가 확인한 투표 제목의 지역과 서명(회원별, 24시간).
- `PollOption` = `{ position: 0~4, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, votes: number | null }`

회원 액션:
- `parse` `{ text }`(1~200자) → `{ ok: true, conditions, understood: boolean, reason: null | "unclear" | "limit" | "failed" | "off", dateMissed: boolean, dateRange: boolean, ignored: string[] }`. `dateMissed` = 날짜로 보이는 말이 있는데 찾지 못했거나 지났음, `dateRange` = 여러 날을 적어 첫날을 `date`에 넣었음, `ignored` = 추천에 반영하지 않는 말(최대 4개). Claude Haiku 5.5로 조건만 추출한다. `region`(덩어리별)·`keyword`는 문장에 있는 글자일 때만 받는다. 연도 없는 월·일은 올해로 해석하고 지났으면 내년 날짜가 오늘(KST)부터 90일 이내일 때만 내년으로 해석한다. 더 멀면 null이다. 문장에 적힌 연도는 그대로 사용하고 지난 날짜는 null로 바꾼다. 날짜는 모델이 고른 요일 코드로 서버가 한국 날짜를 계산한다. 문장과 맞지 않는 코드(지난 날, "내후년", "다다음 주", "3일 뒤", 문장에 없는 월·일)는 null로 바꾼다. 호출 실패·한도·이해 실패는 200에 `understood: false`와 빈 조건으로 답한다. 문장은 저장하거나 로그로 남기지 않는다.
- `recommend` `{ conditions }`(`region` 필수) → `{ ok: true, candidates: Candidate[], spares: Candidate[], kakao: "ok" | "partial" | "fail" | "off", area: string | null, region: SignedRegion }`. `area` = 서버가 해석한 지역. `region.label`은 카카오에서 같은 이름의 지역·역·장소를 찾았으면 `conditions.region`, 찾지 못했으면 저장 장소 주소의 시·도, 시·도도 없으면 "우리 동네"다. `candidates`는 최대 5곳, `spares`는 바꾸기용 최대 10곳. 저장 장소는 가 보지 않은 곳만 넣는다. 카카오로 지역 위치를 찾지 못하면 주소에 지역 이름이 있는 저장 장소만 고른다.
- `create` `{ region, conditions, options, confirmedPlaceIds, requestId }` → `{ ok: true, poll: OwnerPoll }`. `region` = `recommend`가 준 `SignedRegion` 그대로(후보가 모두 저장 장소여도 필요). `conditions.region`은 사용하지 않는다. `options` 2~5개, 각각 `{ place_id }` 또는 `{ place_name, address, category, lat, lng, sig }`(`recommend`가 준 값 그대로, 다르거나 하루가 지났으면 `BAD_REQUEST`). 같은 `requestId`(uuid)로 다시 보내면 먼저 만든 투표를 돌려준다. 약속 날짜가 끝나는 한국 자정과 7일 뒤 중 이른 때에 마감한다. 저장 장소 정보는 서버가 DB에서 복사한다. `manual` 장소의 id가 `confirmedPlaceIds`(공개해도 된다고 확인한 저장 장소 id)에 없으면 `CONFIRM_REQUIRED`. 한국 날짜로 하루 10개(지워도 줄지 않음)·보관 중 30개를 넘으면 `LIMIT_EXCEEDED`.
- `OwnerPoll` = `{ id, title, share_url, region, date, kind, created_at, closes_at, purge_at, closed, decided: position | null, hidden, can_reopen, removed, voters, options: (PollOption & { place_id })[] }`
- `mine` → `{ ok: true, polls: OwnerPoll[] }`(최근 순). `close` `{ pollId, position | null }` → `{ ok: true, poll }`(다시 부르면 정해진 곳만 바꾼다). `delete` `{ pollId }` → `{ ok: true }`. `reopen` `{ pollId }` → 신고로 닫힌 링크를 한 번 다시 연다(두 번째는 `LIMIT_EXCEEDED`). `reset` `{ pollId }` → 받은 표를 모두 지운다(마감 뒤 `CLOSED`).
- 저장 장소를 지우거나 이름·주소·위치를 고치면 그 후보와 표가 투표에서 빠지고 `removed`가 늘어난다. 후보가 한 곳 남으면 투표를 마감하고 없으면 투표를 지운다. 종류(`category`)만 고치면 후보와 표는 남기고 사본의 종류를 비운다.

공개 액션 (`token` = 링크의 32자 hex, `voterId` = 브라우저가 만든 무작위 uuid):
- `view` `{ token, voterId }` → `{ ok: true, poll: PublicPoll }`. `PublicPoll` = `{ title, date, closes_at, closed, decided, my_votes: position[], removed: number, voters: number | null, options: PollOption[] }`. `voters`·`votes`는 투표했거나 마감된 뒤에만 숫자이고 그 전에는 null이다.
- `vote` `{ token, voterId, positions }`(1~5개) → `{ ok: true, poll: PublicPoll }`. 같은 브라우저가 다시 보내면 이전 선택을 바꾼다. 마감 뒤에는 `CLOSED`, 투표 하나에 100명이나 같은 IP 8명을 넘으면 `LIMIT_EXCEEDED`로 거절한다.
- `report` `{ token, voterId, reason: "privacy" | "spam" | "other" }` → `{ ok: true, counted: boolean }`. 투표한 브라우저의 신고를 집계한다(`counted`). `privacy`는 한 건, 나머지는 서로 다른 IP 3곳이면 링크가 `NOT_FOUND`가 된다. 마감된 투표에서는 투표하지 않은 브라우저의 `privacy`도 집계하고 서로 다른 IP 3곳이면 링크를 닫는다. 링크를 다시 연 뒤에는 `privacy`도 3곳을 채워야 닫는다. 한 번 집계한 신고는 투표 초기화 뒤 다시 신고해도 집계에 남는다.
- `view`·`mine`·`create`는 삭제 시점이 지난 투표를 함께 지운다. 익명 로그인 계정은 회원 액션에서, 정지·탈퇴 계정은 `create`에서도 `AUTH_REQUIRED`로 거절한다. 공개 액션의 IP는 `cf-connecting-ip`, 없으면 `x-forwarded-for` 마지막 항목이다.
- 공개 응답에는 만든 사람·투표 id·저장 장소 id·메모·캡션·영상 링크가 없다.
- 호출 한도(KST): `parse` 회원 하루 20·전체 하루 200, `recommend` 회원 시간 20·하루 60, `view` IP 시간 240, `vote`·`report` IP 시간 60. `parse`는 호출 횟수를 집계할 수 없으면 Claude를 호출하지 않는다. 나머지는 저장소 오류가 나도 통과시킨다.

## 서랍 (2026-12-02 추가, 마이그레이션 `20261202210000_bookmark_drawer.sql`, 설계 `docs/product/bookmark-drawer.md`)

앱이 supabase-js로 직접 부른다. 모두 로그인 회원만 실행할 수 있고 본인 장소만 다룬다. 로그인하지 않았으면 42501, 입력 형식이 틀리면 22023 `BAD_REQUEST`다.

| 함수 | 입력 | 결과 |
| --- | --- | --- |
| `start_drawer()` | 없음 | 서랍을 시작한 시각. 예정일이 없는 안 간 장소에 예정일을 정한다. 내 장소 목록에서만 부른다. 여러 번 불러도 시작 시각은 그대로다 |
| `drawer_holds()` | 없음 | `[{place_id, kind, until_on}]`. 약속에 들어 시듦을 멈춘 장소와 마지막 날(한국 날짜). 다녀온 코스는 코스 날짜(없으면 다녀온 날)까지, 떨어진 투표 후보는 마감한 날까지, 숨긴 투표는 숨긴 날까지다. `kind`는 `course`, `poll`, `ended`다. `ended`는 지우거나 짧아져 끝난 약속과 그 끝난 날이며, 앱은 시듦을 멈추지 않고 7일 여유만 준다. 앱은 모르는 값을 약속으로 처리한다. 약속이 끝나고 7일까지 포함한다 |
| `take_out_places(p_place_ids)` | 장소 id 1~1000개 | 바뀐 장소의 `[{id, fade_from, drawer_on}]`. 없는 장소, 남의 장소, 가 본 곳, 나중에 갈 곳은 건너뛴다 |
| `set_place_later(p_place_id, p_later)` | 장소 id, 여부 | `[{id, fade_from, later_at, drawer_on}]`. 장소가 없으면 P0002 `NOT_FOUND` |

`places`에 `fade_from`, `later_at`, `drawer_on`이 추가됐고 조회 권한은 기존과 같다(본인 행). `drawer_on`은 서랍으로 내려갈 예정일(한국 날짜)이며 null이면 예정이 없다. 지금 서랍에 있는지는 앱이 예정일, 마감일, 약속으로 계산한다(`app/src/lib/fading.ts` `placeFadeStage`). 코스나 투표를 지우거나 투표 약속이 짧아져도 `drawer_on`은 그대로이며, `drawer_holds()`의 `ended`로 7일 여유를 준다. `set_place_visit` 응답 행의 `drawer_on`과 `fade_from`을 화면에 반영한다.

## 친구 (2026-12-02 추가, 마이그레이션 `20261202220000_friends_overlap.sql`·`20261202230000_friend_alerts.sql`, 설계 `docs/product/friends-overlap.md`)
앱이 supabase-js로 직접 부른다. 모두 security definer이며 `authenticated`만 실행한다. 다른 회원의 `places`·`posts` 원본은 계속 읽을 수 없다.
- 오류: 비로그인·정지·탈퇴·익명 42501, 없음·만료·이미 씀·차단·당사자 아님은 구분 없이 `NOT_FOUND`(P0002), 입력 `BAD_REQUEST`(22023), 이름 없음 `NICKNAME_REQUIRED`(22023), 상한 `LIMIT_EXCEEDED`(22023), 숨긴 가게 상한 `HIDE_LIMIT`(22023).
- `rpc/friend_set_profile(p_nickname text, p_paused boolean) → void`: 친구에게 보이는 이름(한글·영문·숫자·가운데 공백 1~12자)과 잠시 숨기기. 숨기기를 끄면 다음 월요일부터 다시 보인다.
- `rpc/friend_create_invite() → jsonb { id, code, expires_at }`: 코드 16자(80비트), 48시간, 한 번. 열린 초대 3개, 24시간에 10개, 친구 10명까지. 코드 원문은 이 응답에만 있다.
- `rpc/friend_cancel_invite(p_id uuid) → void`: 초대한 사람의 취소·거절 또는 수락한 사람의 취소.
- `rpc/friend_peek_invite(p_code text) → jsonb { nickname, expires_at }`, `rpc/friend_accept_invite(p_code text, p_nickname text) → jsonb { id, nickname, check_code }`: 수락만으로는 연결되지 않는다. 유효한 초대에서만 본인이 만든 초대는 `SELF_INVITE`, 이미 연결된 상대의 초대는 `ALREADY_FRIENDS`(둘 다 P0002)를 낸다. 만료·사용·차단·정지는 먼저 확인해 `NOT_FOUND`로 같으므로 두 오류로 상대의 차단이나 끊김을 알 수 없다.
- `rpc/friend_confirm_invite(p_id uuid, p_check_code text) → jsonb { result: 'connected', pair_id } | { result: 'mismatch', attempts_left }`: 초대한 사람만, 수락 뒤 48시간 안에. 다섯 번 틀리면 초대가 끝난다. 연결만 확정한다. 앱은 이어서 `friend_overlaps`를 불러 첫 비교를 실행한다.
- `rpc/friend_disconnect(p_pair_id uuid)`, `rpc/friend_block(p_pair_id uuid, p_invite_id uuid)`(둘 중 하나), `rpc/friend_unblock(p_id uuid)`: 알림 없음. 상대의 응답은 해제와 차단이 같다. `friend_disconnect`는 상대가 정지 중이거나 이미 끊긴 연결이어도 성공한다(남의 연결·없는 연결만 `NOT_FOUND`).
- `rpc/friend_candidates() → jsonb [{ place_id, place_name, address, category, excluded, returns_at }]`: 비교에 쓰는 최근 내 장소(최근 2,000행 안에서 최대 1,000). `returns_at`은 다시 넣은 곳이 돌아오는 시각이며 계속 숨긴 곳은 null. `rpc/friend_set_place_excluded(p_place_id uuid, p_excluded boolean)`: 이름 키가 같고 300m 안인 내 저장까지 함께 뺀다. 좌표가 없거나 유효하지 않은 장소는 거리와 관계없이 이름 키가 같은 내 저장을 모두 뺀다. 빼기는 바로, 다시 넣기는 다음 월요일부터 반영한다.
- `rpc/friend_state() → jsonb { profile: { nickname, paused, hidden_until } | null, next_batch_at, friends: [{ id, nickname, overlap_count }], requests: [{ id, nickname }], waiting: [{ id, nickname, check_code }], invites: [{ id, expires_at }], blocks: [{ id, nickname }], past: [{ id, nickname }] }`: `friends[].id`와 `past[].id`는 연결 id이며 회원 id는 없다. 비교를 실행하지 않는다. `overlap_count`는 본인이 `friend_overlaps`를 마지막으로 부른 주(연결한 주 포함)까지 열린 곳만 센다. `past`는 지금 보이지 않는 연결로 `friend_disconnect`·`friend_block`에 쓴다.
- `rpc/friend_overlaps(p_pair_id uuid) → jsonb { nickname, next_batch_at, places: [{ place_id, post_id, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, visited }], alert_on, pending? }`: `pending`이 true면 비교를 끝내지 못했으니 잠시 뒤 다시 부른다(없으면 false). 장소 값은 모두 요청한 회원 자신의 행이다. `alert_on`은 본인의 친구별 알림 설정이다. 저장할 때 열린 곳은 저녁 시각부터(저장한 사람은 바로) 들어간다.
- 비교: 한국 시간 월요일 0시 기준 주 1회, 그 주에 처음 `friend_overlaps`를 부를 때 한 번(첫 비교 포함). 2초 안에 끝나지 않으면 진행을 기록하고 이미 열린 곳만 돌려준다. 10분 이상 지난 호출에서 이어서 하며 그 주에 세 번까지 시도한다. 첫 비교는 판정한 곳을 먼저 열고 처음 세 번은 1분, 그 뒤 10~60분 간격으로 이어서 하며 30번 시도하고 2주가 지나면 끝낸다. 다른 요청이 비교하고 있으면 기다리지 않는다. 처음에는 회원마다 100곳을 비교해 10곳까지, 그 뒤 주마다 5곳을 더 비교해 2곳까지 드러난다. 연결한 뒤 저장한 곳은 저장한 지 3일이 지나야 주 1회 비교에 들어간다. 저장할 때의 비교와 더해 한 주 5곳(첫 비교가 처음 열린 주 하나는 10곳)을 넘지 않는다. 이름이 60자(NFKC)를 넘는 곳은 비교하지 않는다. `origin = 'ai'`이고 서버 분석 캐시에 같은 이름·주소·좌표가 있었던 곳만 사용한다. `friend_place_evidence`(해시만)는 `analyze_cache` 트리거가 채운다.

### 겹침 알림 (2026-12-02 추가)
`analyze`의 요청과 응답은 바뀌지 않는다. 앱은 `saved.existing = false`인 응답을 받은 뒤 아래를 부른다.
- `rpc/friend_saved_overlaps(p_post_id uuid) → jsonb { notices: [{ pair_id, nickname, post_id, places: [{ place_id, place_name }] }], pending }`: 저장한 지 3일 안인 내 장소를 친구와 비교하고 안내를 돌려준다. 장소는 모두 요청한 회원의 행이다. `p_post_id`가 있으면 그 게시물의 안내(다시 불러도 같다), null이면 아직 보지 않은 최근 7일의 안내다. 본 것으로 기록하지 않으므로 앱이 그린 뒤 `friend_ack_notices`를 부른다. 비교가 시간 안에 끝나지 않거나 하루 시도 상한(비교할 곳이 없던 호출은 세지 않는다)을 넘으면 이미 열린 안내만 돌려준다. `pending = true`면 방금 저장한 게시물의 분석 증거가 아직 없으니 잠시 뒤 다시 부른다. 상한 때문에 열지 않은 곳과 겹치지 않은 곳의 응답은 같다.
- `rpc/friend_ack_notices(p_pair_ids uuid[], p_place_ids uuid[]) → void`: 안내를 본 것으로 기록한다. 같은 순서의 연결 id와 내 장소 id이며 1~100개다. 본인이 저장해 열린 안내만 바뀐다. 길이가 다르거나 비어 있으면 `BAD_REQUEST`.
- `rpc/friend_set_alert(p_pair_id uuid, p_on boolean) → void`: 이 친구와의 안내와 저녁 알림을 켜고 끈다. 상대의 응답은 바뀌지 않는다.
- `rpc/friend_register_push(p_token text, p_device_key text) → boolean`: Expo 푸시 토큰 등록. `p_device_key`는 앱이 만든 무작위 16진수 64자다. 이 회원에게 등록됐으면 true. 다른 회원의 토큰은 기기 키가 같을 때만 옮기고 다르면 아무것도 바꾸지 않고 false. 형식 오류는 `BAD_REQUEST`. 서버가 저녁 알림을 보낼 수 없으면(48시간 안에 `friend_alert_ran`이 남긴 실행 기록이 없거나, 마지막 인증 확인이 48시간 안에 거절됐으면) 등록을 바꾸지 않고 false. `friend_unregister_push`는 이 조건과 관계없이 해제한다.
- `rpc/friend_push_registered(p_device_key text) → boolean`: 이 기기가 지금 이 회원에게 등록돼 있는지. 서버가 저녁 알림을 보낼 수 없으면 등록이 남아 있어도 false.
- `rpc/friend_unregister_push(p_device_key text) → void`: 기기 키가 같은 등록을 지운다. 로그인하지 않아도(`anon`) 부를 수 있다. 없거나 형식이 다르면 아무것도 하지 않는다.
- 저녁 알림의 `data.url`은 `lifecuration://friends` 또는 `lifecuration://friends/{pair_id}`다.
- 함수 `POST /functions/v1/friend-alerts`(헤더 `x-friend-alert-secret`): pg_cron 전용. 시크릿이 없거나 다르면 404, 실행하면 `200 { ok }`. `service_role`로 `friend_alert_ran(p_accepted boolean)`(실행 기록), `friend_alert_prepare() → uuid | null`(비교할 다음 회원), `friend_alert_compare(p_user uuid) → boolean`, `friend_alert_finish(p_user uuid, p_ok boolean)`, `friend_alert_claim`, `friend_alert_result`, `friend_alert_tickets`만 부른다. 비교할 회원이나 다시 시도할 회원이 남았으면 `friend_alert_claim`은 저녁 시각부터 40분까지 새 알림을 돌려주지 않는다. 알림의 수는 3곳까지 적는다. 함수는 `friend_alert_prepare`가 한 번이라도 성공하면(비교할 회원이 없거나 저녁이 아니어도) 발송하기 전에 `friend_alert_ran`을 부른다. `p_accepted`는 회원의 토큰과 티켓을 넣지 않은 Expo 요청의 결과다. 성공이면 true, 401·403이 세 번 이어지면 false, 확인하지 못했으면 null(앞 기록 유지)이다. 발송 결과와 영수증은 준비 상태를 바꾸지 않는다.
- 앱은 이 RPC가 없는 서버(`PGRST202`)에서 안내와 저녁 알림 설정만 동작하지 않는다.

## 알려진 한계 (2026-12-01)
- 사용자 토큰처럼 보이는 위조 JWT 중 서명 키로 판단할 수 없는 것(HS256, 모르는 `kid`)을 보내면 요청마다 `GET /auth/v1/user`를 한 번 부른다. 그 경로의 한도가 차도 ES256 토큰을 가진 회원은 영향이 없다. 이 호출 자체에는 호출 제한이 없다 (IP 한도는 분석 단계에서만 쓴다).
- 계정을 삭제해도(`auth.users` cascade) Storage `thumbnails/{user_id}/` 파일은 남는다. 계정 삭제 기능을 만들 때 함께 지운다.
