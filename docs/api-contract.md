# API 계약 — `analyze` (POC)

앱(Expo)과 백엔드(Supabase Edge Function)가 공유하는 유일한 인터페이스. 바꾸려면 오케스트레이터와 먼저 합의한다.

## 엔드포인트
`POST {SUPABASE_URL}/functions/v1/analyze`

헤더
- `Content-Type: application/json`
- `Authorization: Bearer {SUPABASE_ANON_KEY}` (POC는 인증 없음, anon key만)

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

## 로그 (백엔드, POC 확인용)
```
[analyze] platform=tiktok url=...
[analyze] caption="..."
[analyze] result={...}
[analyze] error=CAPTION_FETCH_FAILED message=...
```
