# analyze (POC)

영상 URL → 플랫폼 판별·정규화 → 캡션 수집 → Claude로 장소 정보 추출 → 로그 + JSON 응답.
계약은 [`docs/api-contract.md`](../../../docs/api-contract.md).

```
analyze/index.ts         Deno.serve 진입점 (환경변수 읽어 주입만)
analyze/handler.ts       handleAnalyze(req, deps) — 검증·CORS·응답·로그
_shared/platform.ts      URL → youtube/tiktok/instagram + 정규화
_shared/collectors/      youtube.ts(Data API) · tiktok.ts(oEmbed) · instagram.ts(og 메타 태그)
_shared/claude.ts        Messages API 호출 + JSON 파싱·정규화
_shared/__tests__/       node:test 단위 테스트 (가짜 fetch)
```

## 로컬 실행

```bash
# supabase/.env.local (gitignore 대상)
ANTHROPIC_API_KEY=sk-ant-...
YOUTUBE_API_KEY=...

supabase start                      # 로컬 스택 (Docker 필요)
supabase functions serve analyze --env-file supabase/.env.local --no-verify-jwt
```

## 배포

```bash
supabase link --project-ref <PROJECT_REF>
supabase secrets set ANTHROPIC_API_KEY=sk-ant-... YOUTUBE_API_KEY=...
supabase functions deploy analyze --no-verify-jwt
```

## curl 예시

```bash
# 로컬: http://127.0.0.1:54321 / 배포: https://<PROJECT_REF>.supabase.co
curl -i -X POST "http://127.0.0.1:54321/functions/v1/analyze" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
  -d '{"url":"https://www.tiktok.com/@user/video/1234567890123456789"}'
```

다른 플랫폼: `https://youtube.com/shorts/<ID>`, `https://youtu.be/<ID>`, `https://vm.tiktok.com/<CODE>/`,
`https://www.instagram.com/reel/<CODE>/`

## 로그 확인

- 로컬: `functions serve`를 띄운 터미널에 그대로 출력
- 배포: Supabase 대시보드 → Edge Functions → `analyze` → Logs
  (또는 `supabase functions logs analyze` — CLI 버전에 따라 미지원일 수 있음)

```
[analyze] platform=tiktok url=https://www.tiktok.com/@user/video/...
[analyze] caption="성수 숨은 파스타집 🍝 #성수맛집 ..."
[analyze] result={"place_name":"...","address":null,"category":"양식","recommended_menu":["..."],"mood":"..."}
[analyze] error=CAPTION_FETCH_FAILED message=...
```

## 테스트 (Deno 없이 Node 22로)

```bash
node --experimental-strip-types --no-warnings --test 'supabase/functions/_shared/__tests__/*.test.ts'
```

## 참고

- Instagram은 로그인 벽이 뜨면 `CAPTION_FETCH_FAILED`. 약관 회색지대라 실서비스 전 재판단 (CLAUDE.md 미결정 사항).
- TikTok oEmbed는 Embed 지원 종료 예고가 있어 응답 형식이 바뀔 수 있음 → `collectors/tiktok.ts`만 교체.
- 외부 호출 타임아웃: 캡션 수집 10초, Claude 30초.
