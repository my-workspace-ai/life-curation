# API 계약 — `analyze` (POC)

앱(Expo)과 백엔드(Supabase Edge Function)가 공유하는 유일한 인터페이스. 바꾸려면 오케스트레이터와 먼저 합의한다.

## 엔드포인트
`POST {SUPABASE_URL}/functions/v1/analyze`

헤더
- `Content-Type: application/json`
- `Authorization: Bearer {SUPABASE_ANON_KEY}` (POC는 인증 없음, anon key만)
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
  "result": {
    "place_name": "string | null",
    "address": "string | null",
    "category": "string | null",
    "recommended_menu": ["string"],
    "mood": "string | null"
  }
}
```
캡션에 장소가 없으면 `ok: true`, `result.place_name: null` 로 온다 (실패 처리는 별도 마일스톤, 앱은 그대로 보여주기만).

## Response 4xx/5xx — 실패
```json
{ "ok": false, "platform": "tiktok | null", "error": { "code": "UNSUPPORTED_URL | CAPTION_FETCH_FAILED | LLM_FAILED | BAD_REQUEST", "message": "사람이 읽을 설명" } }
```
| code | HTTP | 의미 |
|------|------|------|
| BAD_REQUEST | 400 | body 없음 / url 없음 |
| UNSUPPORTED_URL | 422 | YouTube·TikTok·Instagram 이외 |
| CAPTION_FETCH_FAILED | 502 | 캡션 수집 실패 |
| LLM_FAILED | 502 | Claude 호출·JSON 파싱 실패 |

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
[analyze] platform=null url="<사용자 입력 url, JSON 문자열, 앞 300자>"   ← 지원하지 않는 URL
[analyze] caption="<앞 300자, JSON 문자열>" length=<전체 글자 수>
[analyze] result={...}
[analyze] error=CAPTION_FETCH_FAILED message=... detail="<외부 응답 본문 등, URL·키 제거, 300자>"
```
`detail`은 있을 때만 붙는다.
