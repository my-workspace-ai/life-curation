# analyze (POC)

영상 URL → 플랫폼 판별·정규화 → (로그인이면 토큰 검증·저장분 조회) → (캐시 적중이면 분석 생략 / 아니면 호출 한도 확인) → 캡션 수집 → Claude(`claude-haiku-5-5`)로 장소 목록 추출(0~10개) → 위치 태그 적용 → 캐시 저장(백그라운드) → (로그인이면 썸네일 복사·저장) → 로그 + JSON 응답.
계약은 [`docs/api-contract.md`](../../../docs/api-contract.md). 계정·키·결제까지 포함한 전체 세팅은 [`docs/setup.md`](../../../docs/setup.md)
(한 번에 하려면 저장소 루트에서 `bash scripts/setup-backend.sh`).

```
analyze/index.ts         Deno.serve 진입점 (환경변수 읽어 주입만)
analyze/handler.ts       handleAnalyze(req, deps) — 검증·CORS·응답·로그
_shared/platform.ts      URL → youtube/tiktok/instagram + 정규화
_shared/collectors/      youtube.ts(Data API) · tiktok.ts(oEmbed) · instagram.ts(HikerAPI) → CollectedPost {caption, location, thumbnailUrl}
_shared/claude.ts        Messages API 호출 + JSON 파싱·정규화 → PlaceResult[] (모델 상수 CLAUDE_MODEL, 상한 MAX_PLACES)
_shared/places.ts        위치 태그(Instagram) → 이름이 맞는 장소에 주소·좌표 (attachLocation)
_shared/maps.ts          장소 → 네이버·카카오 지도 웹 링크 (withMapLinks, 외부 호출 없음)
_shared/guard.ts         결과 캐시 키·TTL·버전, 호출 제한(회원·IP·비로그인 전체·전체 한도, KST 창) — AnalyzeStore 인터페이스만 사용
_shared/store.ts         AnalyzeStore 실제 구현 (PostgREST + service_role, fetch만 사용)
../migrations/           analyze_cache, analyze_rate_limits 테이블 + analyze_consume_quota 함수 (RLS on, service_role만)
_shared/save.ts          저장 흐름 묶음: resolveUser(토큰 판별) · findExisting(저장분 조회) · autoSave(썸네일 복사 + RPC)
_shared/auth.ts          JWT payload 디코드(검증 없이) → 사용자 토큰 후보 → 서명 검증(jwt.ts) → 판단할 수 없으면 GET /auth/v1/user
_shared/jwt.ts           JWKS 캐시(10분) + ES256 서명·exp·iss·aud 검증 (Web Crypto)
_shared/posts.ts         PostgREST: posts+places 조회, DB 행 → 응답 Place, rpc/save_analysis
_shared/thumbnail.ts     썸네일 허용 호스트·MIME·크기 검사, 다운로드 → Storage `thumbnails` 업로드·정리
_shared/supabase.ts      Supabase REST 공통 (URL 정규화, 사용자 토큰 헤더, SaveStepError)
_shared/__tests__/       node:test 단위 테스트 (가짜 fetch)
```

> 아래 명령은 모두 **저장소 루트**(`supabase/` 폴더가 보이는 곳)에서 실행한다.

## 0. 준비

### Supabase CLI 설치 + 로그인 + 프로젝트 연결
```bash
brew install supabase/tap/supabase      # macOS. Windows: scoop install supabase / Linux: 릴리스 바이너리
supabase --version
supabase login                          # 브라우저가 열림
supabase link --project-ref <PROJECT_REF>
```
`<PROJECT_REF>`: Supabase 대시보드 → Project Settings → General → Project ID
(대시보드 주소 `https://supabase.com/dashboard/project/<PROJECT_REF>`의 값과 같음).

### API 키
- **Claude**: https://platform.claude.com → Settings → Billing에서 크레딧 충전 → API Keys → Create Key (`sk-ant-...`)
- **YouTube Data API v3**:
  1. https://console.cloud.google.com 에서 프로젝트 생성(또는 선택)
  2. API 및 서비스 → 라이브러리 → **YouTube Data API v3** → **사용 설정**
  3. API 및 서비스 → 사용자 인증 정보 → 사용자 인증 정보 만들기 → **API 키**
  4. (권장) 키 수정 → API 제한사항 → YouTube Data API v3만 허용
  - 키는 요청 헤더 `X-Goog-Api-Key`로만 보낸다 (URL·로그·응답에 남지 않음).
- **HikerAPI** (Instagram 수집, 유료): https://hikerapi.com 에서 가입 → 크레딧 충전 → Access Key 발급
  - 키는 요청 헤더 `x-access-key`로만 보낸다 (URL·로그·응답에 남지 않음).
  - 키가 없으면 Instagram만 `CAPTION_FETCH_FAILED`("HIKERAPI_KEY가 설정되지 않음")로 실패하고 YouTube·TikTok은 그대로 동작한다.

### 앱이 쓰는 공개 키 (anon / publishable)
- 배포 프로젝트: 대시보드 → Project Settings → **API Keys** → Publishable 키(`sb_publishable_...`) 또는 Legacy의 `anon` 키
- 로컬 스택: `supabase status` 출력의 `Publishable key`(또는 `anon key`)
- **secret / service_role 키는 앱이나 curl 예시에 쓰지 않는다.**

## 0-1. DB 마이그레이션 (저장 + My Page)

`supabase/migrations/20261201100000_posts_places.sql`: `posts`·`places` 테이블(RLS 본인 행만), `save_analysis` RPC, `thumbnails` 버킷(공개 읽기, 2MB, jpeg·png·webp).

```bash
supabase db push            # 연결된 원격 프로젝트에 적용 (link 필요)
supabase migration list     # 적용 여부 확인
# 로컬 스택: supabase start 시 자동 적용, 다시 적용하려면 supabase db reset
```
마이그레이션이 없으면 로그인 사용자도 분석은 그대로 되고 `saved: null` (로그 `save_error=lookup`·`save_error=rpc`).

## 1. 로컬 실행

```bash
# supabase/.env.local (gitignore 대상)
ANTHROPIC_API_KEY=sk-ant-...
YOUTUBE_API_KEY=...
HIKERAPI_KEY=...

supabase start                      # 로컬 스택 (Docker 필요)
supabase status                     # API URL, Publishable/anon 키 확인
supabase functions serve analyze --env-file supabase/.env.local --no-verify-jwt
```

로컬에서 캐시·호출 제한까지 확인하려면 `supabase start` 뒤 `supabase db reset`(로컬 DB에 마이그레이션 적용)을 먼저 한다.
`functions serve`는 로컬 `SUPABASE_URL`·`SUPABASE_SERVICE_ROLE_KEY`를 자동으로 넣어 준다.
`SUPABASE_URL`·`SUPABASE_ANON_KEY`는 Edge Functions에 자동 주입되므로 `.env.local`에 넣지 않는다.
둘 중 하나라도 없으면 저장 기능만 꺼지고(로그 `save_error=config`) 분석은 그대로 동작한다.

## 2. 배포

```bash
supabase secrets set ANTHROPIC_API_KEY=sk-ant-... YOUTUBE_API_KEY=... HIKERAPI_KEY=...
supabase secrets set ANALYZE_IP_SALT=$(openssl rand -hex 32)   # IP 해시용 HMAC 키 (한 번만. 바꾸면 그날 카운터가 새로 시작)
supabase db push                                   # 마이그레이션(캐시·호출 제한 테이블) 적용 — 함수보다 먼저
supabase functions deploy analyze --no-verify-jwt
```
- `ANALYZE_IP_SALT`가 없으면 IP를 HMAC 없이 SHA-256으로 해시하고 시작 로그에 `warn=ANALYZE_IP_SALT 없음`을 남긴다 (동작은 함).
- **순서: `db push` → `functions deploy`.** 테이블 없이 새 함수가 먼저 뜨면 캐시·한도 호출이 실패해 로그에 `cache=error`·`quota=error`가 남고,
  분석은 한도 없이 계속된다 (fail-open).
- `SUPABASE_URL`·`SUPABASE_SERVICE_ROLE_KEY`는 Supabase가 Edge Function에 자동으로 넣어 준다. **secrets set 할 필요 없고, 앱에는 절대 넣지 않는다.**
- 한도 조정: 앱 관리자 화면 "한도" 탭에서 바꾼다(1분 안에 적용, 재배포 불필요). 적용 순서는 한도 탭 값(`app_settings`) > 환경변수
  `ANALYZE_LIMIT_IP_HOUR`·`ANALYZE_LIMIT_IP_DAY`·`ANALYZE_LIMIT_GLOBAL_DAY` > 코드 기본값이다. 환경변수는 한도 탭에 보이지 않고 0이면 그 한도가 꺼지므로
  설정하지 않는다. 이미 있으면 `supabase secrets unset`으로 지우고 함수를 다시 배포한다.

### 배포 후 확인
```bash
# 같은 URL을 두 번: 첫 번째 x-analyze-cache: miss, 두 번째 hit
curl -s -D - -o /dev/null -X POST "$SUPABASE_URL/functions/v1/analyze" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $SUPABASE_ANON_KEY" -H "apikey: $SUPABASE_ANON_KEY" \
  -d '{"url":"https://youtube.com/shorts/<ID>"}' | grep -i x-analyze-cache
```
- 로그의 `quota=ok ip_source=...`로 IP를 어느 헤더에서 읽는지 확인한다. `ip_source=none`이면 모든 요청이 한 IP로 묶이니 알려 줄 것.
- 테이블이 앱 키로 안 보이는지: `curl "$SUPABASE_URL/rest/v1/analyze_cache?select=key" -H "apikey: $SUPABASE_ANON_KEY"` → 401/403(권한 없음)이어야 한다.
- 캐시 비우기(프롬프트를 바꿨는데 버전을 안 올렸을 때 등): 대시보드 SQL Editor에서 `delete from analyze_cache;`
`main`에 병합되면 `.github/workflows/ci.yml`이 테스트 후 자동 배포한다 (저장소 Secrets 설정 시, `docs/setup.md` 7단계).

## 3. curl 예시

```bash
# 로컬: http://127.0.0.1:54321 / 배포: https://<PROJECT_REF>.supabase.co
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_ANON_KEY=<publishable 또는 anon 키>

curl -i -X POST "$SUPABASE_URL/functions/v1/analyze" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
  -H "apikey: $SUPABASE_ANON_KEY" \
  -d '{"url":"https://www.tiktok.com/@user/video/1234567890123456789"}'
```

다른 플랫폼: `https://youtube.com/shorts/<ID>`, `https://youtu.be/<ID>`, `https://vm.tiktok.com/<CODE>/`,
`https://www.instagram.com/reel/<CODE>/`, `https://www.instagram.com/share/reel/<TOKEN>/`

로그인 사용자로 호출하려면 `Authorization`에 사용자 access token을 넣는다 (`apikey`는 그대로 anon 키).
토큰은 앱 로그인 후 supabase-js `session.access_token`에서, 또는 대시보드 Authentication에서 테스트 사용자를 만들어
`POST $SUPABASE_URL/auth/v1/token?grant_type=password`로 받는다.

## 4. 저장 흐름 (로그인 사용자, 계약 "저장")

```
Authorization 토큰
 ├─ JWT payload가 role=authenticated + sub 아님 (anon 키, sb_publishable_..., 없음) → 비로그인: 분석만, saved:null
 └─ 사용자 토큰 후보 → JWKS 서명 검증 (무효면 AUTH_INVALID, HS256·모르는 kid·JWKS 장애·다른 iss·aud만 GET /auth/v1/user, 합쳐서 5초)
     ├─ 401·403 + GoTrue 토큰 오류 코드(bad_jwt·session_not_found·session_expired·user_not_found·user_banned) 또는 id ≠ sub → AUTH_INVALID 401
     ├─ 그 밖의 401·403(게이트웨이 "Invalid API key" 등)·429·5xx·네트워크 오류 → 503 SERVICE_UNAVAILABLE, 외부 호출 전에 멈춤 (save_error=auth)
     └─ 서명 검증 통과, 또는 200이고 id = sub → user=<uuid>
         ├─ GET /rest/v1/posts?post_key=eq.<캐시 키>&select=...,places(...)  (5초)   ← shorts/ID·youtu.be/ID 같은 게시물
         │    ├─ 있음 → 캡션 수집·Claude 없이 저장분 그대로 응답 (saved.existing=true, X-Analyze-Cache: saved)
         │    └─ 실패 → 로그만 (save_error=lookup), 일반 분석으로
         ├─ 캡션 수집 → Claude → 장소 정리
         ├─ 썸네일 복사: 허용 호스트(i.ytimg.com, *.cdninstagram.com, *.fbcdn.net, *.tiktokcdn.com, *.tiktokcdn-us.com)만,
         │    redirect:"error", 5초, image/jpeg|png|webp, 2MB(content-length 먼저, 본문도 실제 바이트로 다시)
         │    → POST /storage/v1/object/thumbnails/{uid}/{uuid}.{jpg|png|webp}
         │    실패하면 thumbnail_path=null, 응답 thumbnailUrl=원본 CDN URL (save_error=thumbnail / upload)
         └─ POST /rest/v1/rpc/save_analysis (게시물 + 장소 한 트랜잭션, 10초. security definer + 입력 검증, 원본 썸네일 URL도 저장)
              ├─ [{post_id, existing:false}] → saved, thumbnailUrl = {SUPABASE_URL}/storage/v1/object/public/thumbnails/{path}
              ├─ existing:true (조회 후 다른 요청이 먼저 저장) → 방금 올린 썸네일은 지우고 원본 URL
              └─ 실패 → saved:null, ok:true (save_error=rpc), 올린 썸네일은 지움 (실패 시 save_error=cleanup)
```
- 모든 호출은 **사용자 토큰**으로 한다. service_role 키는 쓰지 않는다. posts·places 직접 INSERT는 RLS로 막혀 있고 `save_analysis`로만 추가된다.
- **전체 마감 40초** (`_shared/deadline.ts`): 위 각 호출과 캡션 수집·Claude의 타임아웃 = min(기본값, 남은 시간). 캡션 수집은 Claude 몫 8초(`CLAUDE_RESERVE_MS`)를 남긴다. 저장은 RPC 몫 3초를 남기고 썸네일 다운로드·업로드에 각 2초 이상 남을 때만 복사 → 모자라면 썸네일을 건너뛰고 RPC 우선. 남은 시간이 0.5초 미만인 단계는 건너뛰고 `save_error=<단계> message=시간 부족...`.
- supabase-js 없이 주입된 `fetch`로 REST를 직접 부른다 (Node 테스트에서 가짜 fetch로 검증, `tests/e2e/save-flow.test.ts`).
- 로그·응답에 사용자 토큰·anon 키·API 키를 남기지 않는다 (`detail`은 URL 제거 + 비밀값 `***` + 300자).
- 캡션 수집·Claude가 실패하면(4xx/5xx 응답) 저장하지 않는다.

## 5. 로그 확인

- 로컬: `functions serve`를 띄운 터미널에 그대로 출력
- 배포: Supabase 대시보드 → Edge Functions → `analyze` → Logs

```
[analyze] platform=tiktok url=https://www.tiktok.com/@user/video/...
[analyze] user=anon                                                      ← 또는 user=<uuid> (검증된 로그인 사용자)
[analyze] caption="성수 숨은 파스타집 🍝 #성수맛집 ..." length=123        ← 앞 300자 + 전체 길이
[analyze] places=[{"place_name":"...","address":null,"category":"양식","recommended_menu":["..."],"mood":"...","lat":null,"lng":null,"naver_map_url":"https://map.naver.com/p/search/...","kakao_map_url":"https://map.kakao.com/link/search/..."}]
[analyze] saved post=<uuid> existing=false thumbnail=<uid>/<uuid>.jpg   ← 저장 성공 (thumbnail=null 이면 원본 URL 응답)
[analyze] save_error=thumbnail message=허용하지 않는 썸네일 호스트 detail="\"evil.example.com\""
[analyze] save_error=rpc message=save_analysis HTTP 403 detail="..."      ← 저장 실패: 응답은 ok:true, saved:null
[analyze] error=AUTH_INVALID message=로그인 세션이 만료되었거나 올바르지 않습니다 detail="auth HTTP 401: ..."
[analyze] error=CAPTION_FETCH_FAILED message=TikTok oEmbed HTTP 400 detail="..."   ← detail은 로그에만
[analyze] platform=null url="https://naver.me/..."                       ← 지원하지 않는 URL (JSON 문자열)
[analyze] cache=hit key=youtube:<ID> places=1                             ← 캐시 적중 (외부 호출 없음)
[analyze] quota=ok ip_source=cf-connecting-ip                             ← 한도 통과
[analyze] quota=exceeded limit=ip_hour ip_source=...  /  error=RATE_LIMITED message=...
```

`save_error=<단계>`: `config`(SUPABASE_URL·ANON_KEY 없음) · `auth`(토큰 확인 불가 → 503) · `lookup` · `thumbnail` · `upload` · `rpc` · `cleanup`.
`thumbnail`·`upload`·`cleanup`은 저장 자체는 성공할 수 있다 (뒤따르는 `saved post=` 줄로 확인).

## 6. 테스트 (Deno 없이 Node 22로)

```bash
node --experimental-strip-types --no-warnings --test \
  'supabase/functions/_shared/__tests__/*.test.ts' \
  'app/src/lib/__tests__/*.test.ts' \
  'tests/e2e/*.test.ts'
```

## 참고

- 모델: `claude-haiku-5-5` (`_shared/claude.ts`의 `CLAUDE_MODEL`). Haiku 5.5는 기본값이 아닌 `temperature`에 400을 반환하므로
  보내지 않고, 짧은 추출 작업이라 `thinking: {type: "disabled"}`로 thinking 토큰이 `max_tokens`(2048, 장소 최대 10개 여유)를 쓰지 않게 한다.
- 프롬프트는 `{"places":[...]}` 형식을 요구한다. 파서는 최상위 배열 `[...]`과 구 형식 단일 객체 `{"place_name":...}`도 받는다.
  이름 없는 항목·이름 중복(공백·대소문자·문장부호 무시)은 버리고 10개까지 자른다. 응답의 `result`는 구버전 앱 호환용(`places[0]`).
- Claude 입력 캡션은 6,000자까지 (넘으면 잘렸다고 프롬프트에 표시). 캡션 안의 `<caption>` 태그는 이스케이프.
- 외부 호출 타임아웃: 캡션 수집 10초(Instagram은 HikerAPI 지연을 고려해 `/share/` 리다이렉트 포함 20초), Claude 20초.
- Instagram은 HikerAPI `GET /v1/media/by/code?code=<shortcode>`로 `caption_text`와 위치 태그(`location.name`, 주소·도시)를 받는다.
  위치 태그가 있으면 캡션 뒤에 빈 줄을 두고 `위치 태그: 이름 (주소, 도시)` 한 줄을 붙인다. 게시물 페이지 HTML은 로그인 벽 때문에 쓰지 않는다.
  위치 태그는 구조화해서도 넘겨(`CollectedPost.location`), Claude가 뽑은 장소 중 이름이 맞는 곳에 태그 주소와 좌표(`lat`/`lng`)를 붙인다 (`_shared/places.ts`).
  - shortcode는 `/reel/CODE`·`/p/CODE`에서 꺼낸다. `/share/...` 링크는 instagram.com 리다이렉트를 직접 따라가며(최대 5회)
    Location이 `/reel/CODE`·`/p/CODE`가 되는 순간 그 코드를 쓴다. instagram.com 밖으로 나가거나 코드를 끝내 못 얻으면 실패.
  - 실패 메시지: 크레딧 부족(402, 공식 문서에서 확인되지 않음)·호출 초과(429) → 503 `SERVICE_UNAVAILABLE`(게시물 문제가 아니라고 안내, 원인은 로그 detail, 402는 30분·429는 60초 동안 Instagram만 바로 503, `analyze_cache`의 `block:instagram` 행), 404 → "Instagram 게시물을 찾을 수 없음 (비공개/삭제)",
    그 밖의 HTTP 오류 → `Instagram 수집 API HTTP <status>`. 응답 본문은 로그 `detail`에만 남는다.
  - 약관 회색지대라 실서비스 전 재판단 (CLAUDE.md 미결정 사항).
- 썸네일(`thumbnailUrl`)은 수집 응답에 이미 있는 값만 쓴다 (추가 호출 없음): YouTube `snippet.thumbnails` 최대 크기,
  Instagram `thumbnail_url`(없으면 `resources[0]`), TikTok oEmbed `thumbnail_url`. https가 아니면 `null`. CDN 서명 URL이라 만료될 수 있다.
- 지도 링크(`naver_map_url`, `kakao_map_url`)는 URL 조립만 한다 (유료 지도 API 미사용). 검색어는 "장소명 + 주소 앞 두 덩어리".
  좌표가 있으면 카카오는 `link/map/이름,위도,경도` 핀, 네이버는 검색에 `?c=경도,위도,17,0,0,0,dh`로 중심만 맞춘다. 규칙은 계약 문서 참고.
- 결과 캐시(`_shared/guard.ts`): 성공만 30일(`CACHE_TTL_SECONDS`). 키는 `플랫폼:게시물ID`(ID 없으면 `플랫폼:url:정규화URL`).
  저장 값은 지도 링크를 붙이기 전 장소 목록이라 지도 규칙이 바뀌어도 캐시를 비울 필요가 없다. 모델·프롬프트·장소 형식을 바꾸면
  `CACHE_VERSION`을 올린다 (모델 ID는 자동 포함). 만료 행은 `analyze_consume_quota` 호출 50번에 한 번꼴로 정리된다.
- 호출 제한: 캐시 미스 요청만 회원당 시간 20·하루 50(`user:<uuid>`), 비로그인은 IP당 시간 5·하루 10과 비로그인 전체 하루 30,
  회원·비로그인 합산 전체 하루 150 (KST 고정 창). 해당하는 카운터를 한 트랜잭션에서 올리고 하나라도 넘으면
  아무것도 올리지 않는다. IP 원문은 저장하지 않는다(`ANALYZE_IP_SALT` HMAC 해시). `x-forwarded-for`는 위조될 수 있어 전체 한도가 비용 상한 역할을 한다.
  한도 주체는 `rateLimitSubject()` 하나가 정한다. 토큰 검증을 통과한 회원 id만 넘긴다(익명 로그인은 비로그인으로 센다). 주체 계산·DB 오류는 모두 fail-open.
- 지연: DB 호출 타임아웃 1.5초. 응답 경로에는 캐시 읽기·한도 두 번만 있고, 캐시 쓰기는 응답 뒤에 돈다
  (`EdgeRuntime.waitUntil`, 없으면 기다리지 않음). Instagram 최악(수집 20초 + Claude 20초) + 3초 < 앱 타임아웃 45초.

### 알려진 한계 (이번 범위 밖)
- 전체 한도는 캐시 미스 요청을 센다. 캡션 수집에서 실패해 Claude를 부르지 않은 요청도 1회로 센다 (Claude 호출만 세지 않음).
- `instagram.com/share/...`·`vm.tiktok.com/...`은 ID를 몰라 정규화 URL이 키라, 같은 게시물이 `/reel/CODE` 키와 따로 캐시된다 (중복 분석 가능).
- 같은 게시물 동시 요청은 합치지 않는다 — 첫 결과가 캐시되기 전에 온 요청은 각자 분석한다.
- 로그에 한도 주체(해시) 접두사를 남기지 않아 특정 IP의 요청을 로그로 묶어 보기 어렵다.
- TikTok oEmbed는 Embed 지원 종료 예고가 있어 응답 형식이 바뀔 수 있음 → `collectors/tiktok.ts`만 교체.
