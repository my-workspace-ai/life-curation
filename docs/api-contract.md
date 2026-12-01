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
      "kakao_map_url": "string"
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
- `places`: 캡션에서 찾은 장소들, 캡션 등장 순, **0개 이상 최대 10개**. 문자열 필드의 깨진 문자(짝 없는 서로게이트)는 U+FFFD로 바꾼다. 장소가 하나면 1개, 없으면 `[]` (`ok: true` 그대로. 실패 처리는 별도 마일스톤).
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
- 토큰 판별: Bearer 토큰의 JWT payload가 `role: "authenticated"`이고 `sub`가 있으면 사용자 토큰으로 보고 `GET /auth/v1/user`로 검증한다. 그 밖(anon 키, `sb_publishable_...`, 토큰 없음)은 비로그인.
  - `AUTH_INVALID`는 401·403 응답의 GoTrue 오류 코드가 `bad_jwt`·`session_not_found`·`session_expired`·`user_not_found`이거나 사용자 id가 토큰 `sub`와 다를 때만. 그 밖의 401·403(예: 게이트웨이 `{"message":"Invalid API key"}` = 서버 키 설정 문제)·5xx·네트워크 오류는 **비로그인으로 진행**하고 `save_error=auth` 로그만 남긴다 (서버 설정 실수로 모든 사용자가 로그아웃되지 않게).
- 썸네일 복사: `thumbnailUrl` 호스트가 허용 목록(`i.ytimg.com`, `*.cdninstagram.com`, `*.fbcdn.net`, `*.tiktokcdn.com`, `*.tiktokcdn-us.com`)일 때만 받는다 (리다이렉트 불허, 5초, `image/jpeg|png|webp`, 2MB 이하). Storage `thumbnails` 버킷(공개 읽기) `{user_id}/{uuid}.{ext}`에 올린다.
  - 원본 CDN URL은 복사 성공 여부와 관계없이 `posts.thumbnail_source_url`에 저장한다 (https만).
  - 응답 `thumbnailUrl`과 My Page: `thumbnail_path`가 있으면 `{SUPABASE_URL}/storage/v1/object/public/thumbnails/{path}`, 없으면(복사 실패·시간 부족) 원본 CDN URL(만료됐을 수 있음 → 앱은 로드 실패 시 숨김), 둘 다 없으면 `null`.
- **처리 시간 상한**: 요청 시작부터 **40초** 마감(앱 타임아웃 45초 안). 토큰 확인·저장분 조회·캡션 수집·Claude·썸네일·업로드·RPC·정리의 타임아웃은 `min(단계 기본값, 남은 시간)`. 남은 시간이 0.5초 미만이면 그 단계를 건너뛴다. 캡션 수집은 Claude 몫 8초를 남기고 `min(수집 기본값, 남은 시간 - 8초)`(모자라면 `CAPTION_FETCH_FAILED`). 저장 단계는 RPC 몫 3초를 남기고 썸네일 다운로드·업로드에 각각 2초 이상 남을 때만 복사한다 — 시간이 모자라면 **썸네일을 건너뛰고 저장(RPC)을 우선**한다. 캐시·한도 저장소 호출(각 1.5초)은 고정. 시간이 모자라 건너뛴 단계는 `save_error=<단계> message=시간 부족...` 로그.
- 앱(My Page)은 supabase-js로 `posts`·`places`를 직접 읽고 지운다 (RLS). 게시물을 지우면 장소도 같이 지워진다(cascade). 썸네일 파일은 앱이 `thumbnails` 버킷에서 함께 지운다.
- 처리 순서 (캐시·호출 제한과 함께): 토큰 확인(`AUTH_INVALID`) → 저장분 조회(있으면 그대로 응답, 한도 미사용) → 캐시 조회(적중이면 한도 미사용) → 호출 한도(`RATE_LIMITED`) → 분석 → 캐시 저장(응답을 막지 않음) → 자동 저장 → 응답. 캐시 적중 결과도 로그인 사용자면 저장된다.

## Response 4xx/5xx — 실패
```json
{ "ok": false, "platform": "tiktok | null", "error": { "code": "UNSUPPORTED_URL | CAPTION_FETCH_FAILED | LLM_FAILED | BAD_REQUEST | RATE_LIMITED | AUTH_INVALID", "message": "사람이 읽을 설명" } }
```
| code | HTTP | 의미 |
|------|------|------|
| BAD_REQUEST | 400 | body 없음 / url 없음 |
| AUTH_INVALID | 401 | 사용자 토큰으로 보이지만 검증 실패(만료·위조). 앱은 세션을 새로 고쳐 한 번 재시도하고, 그래도 실패하면 로그아웃 후 비로그인으로 재시도 |
| UNSUPPORTED_URL | 422 | YouTube·TikTok·Instagram 이외 |
| CAPTION_FETCH_FAILED | 502 | 캡션 수집 실패 |
| LLM_FAILED | 502 | Claude 호출·JSON 파싱 실패 |
| RATE_LIMITED | 429 | 호출 한도 초과 (2026-12-01 추가). `Retry-After` 헤더(초) |

### 호출 제한 (`RATE_LIMITED`)
- 외부 호출(캡션 수집 + Claude)을 하는 요청만 센다. **캐시 적중, `BAD_REQUEST`, `UNSUPPORTED_URL`은 세지 않는다.** 수집·분석이 실패해도 외부 호출을 했으면 센다.
- 한도 (기본값, 서버 환경변수로 조정. 창은 KST 기준 고정 창):
  | 한도 | 기본 | 환경변수 |
  |---|---|---|
  | IP당 1시간 (정시마다 초기화) | 10회 | `ANALYZE_LIMIT_IP_HOUR` |
  | IP당 하루 (자정 초기화) | 30회 | `ANALYZE_LIMIT_IP_DAY` |
  | 서비스 전체 하루 | 150회 | `ANALYZE_LIMIT_GLOBAL_DAY` |
- IP는 `cf-connecting-ip` → `x-real-ip` → `x-forwarded-for` 첫 항목 순으로 읽고, IPv6는 /64 단위로 묶는다. DB에는 IP 해시만 남는다.
- 초과 시 `429`, `platform`은 판별된 값, `error.message`는 다시 할 수 있는 때를 사람 말로 담는다
  (예: `요청이 너무 많아요. 50분 뒤에 다시 시도해 주세요`, `오늘 분석 한도를 다 썼어요. 내일 다시 시도해 주세요`).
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
[analyze] quota=exceeded limit=ip_hour|ip_day|global_day ip_source=...
[analyze] cache=error op=read|write detail="..."  /  quota=error ...   ← 저장소 장애 (분석은 계속)
[analyze] places=[...]
[analyze] saved post=<uuid> existing=<true|false> thumbnail=<path|null>
[analyze] save_error=<단계> message=... detail="..."
```
`save_error` 단계: `config`(Supabase URL·키 없음 → 비로그인 처리), `auth`(auth 서버 오류 → 비로그인 처리), `lookup`(기존 저장분 조회 실패 → 일반 분석), `rpc`(저장 실패 → `saved: null`)는 저장이 안 된 경우다. `thumbnail`(복사 실패), `upload`, `cleanup`(업로드 파일 정리 실패)은 **저장은 되고** 썸네일만 원본 CDN URL로 남는 경우다.
```
[analyze] error=CAPTION_FETCH_FAILED message=... detail="<외부 응답 본문 등, URL·키 제거, 300자>"
```
`detail`은 있을 때만 붙는다.

## 알려진 한계 (2026-12-01)
- 사용자 토큰처럼 보이는 위조 JWT를 보내면 요청마다 `GET /auth/v1/user`를 한 번 부른다. 이 호출 자체에는 호출 제한이 없다 (IP 한도는 분석 단계에서만 쓴다).
- 계정을 삭제해도(`auth.users` cascade) Storage `thumbnails/{user_id}/` 파일은 남는다. 계정 삭제 기능을 만들 때 함께 지운다.
