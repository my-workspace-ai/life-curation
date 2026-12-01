# analyze (POC)

영상 URL → 플랫폼 판별·정규화 → 캡션 수집 → Claude(`claude-haiku-5-5`)로 장소 정보 추출 → 로그 + JSON 응답.
계약은 [`docs/api-contract.md`](../../../docs/api-contract.md). 계정·키·결제까지 포함한 전체 세팅은 [`docs/setup.md`](../../../docs/setup.md)
(한 번에 하려면 저장소 루트에서 `bash scripts/setup-backend.sh`).

```
analyze/index.ts         Deno.serve 진입점 (환경변수 읽어 주입만)
analyze/handler.ts       handleAnalyze(req, deps) — 검증·CORS·응답·로그
_shared/platform.ts      URL → youtube/tiktok/instagram + 정규화
_shared/collectors/      youtube.ts(Data API) · tiktok.ts(oEmbed) · instagram.ts(og 메타 태그)
_shared/claude.ts        Messages API 호출 + JSON 파싱·정규화 (모델 상수 CLAUDE_MODEL)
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

### 앱이 쓰는 공개 키 (anon / publishable)
- 배포 프로젝트: 대시보드 → Project Settings → **API Keys** → Publishable 키(`sb_publishable_...`) 또는 Legacy의 `anon` 키
- 로컬 스택: `supabase status` 출력의 `Publishable key`(또는 `anon key`)
- **secret / service_role 키는 앱이나 curl 예시에 쓰지 않는다.**

## 1. 로컬 실행

```bash
# supabase/.env.local (gitignore 대상)
ANTHROPIC_API_KEY=sk-ant-...
YOUTUBE_API_KEY=...

supabase start                      # 로컬 스택 (Docker 필요)
supabase status                     # API URL, Publishable/anon 키 확인
supabase functions serve analyze --env-file supabase/.env.local --no-verify-jwt
```

## 2. 배포

```bash
supabase secrets set ANTHROPIC_API_KEY=sk-ant-... YOUTUBE_API_KEY=...
supabase functions deploy analyze --no-verify-jwt
```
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

## 4. 로그 확인

- 로컬: `functions serve`를 띄운 터미널에 그대로 출력
- 배포: Supabase 대시보드 → Edge Functions → `analyze` → Logs

```
[analyze] platform=tiktok url=https://www.tiktok.com/@user/video/...
[analyze] caption="성수 숨은 파스타집 🍝 #성수맛집 ..." length=123        ← 앞 300자 + 전체 길이
[analyze] result={"place_name":"...","address":null,"category":"양식","recommended_menu":["..."],"mood":"..."}
[analyze] error=CAPTION_FETCH_FAILED message=TikTok oEmbed HTTP 400 detail="..."   ← detail은 로그에만
[analyze] platform=null url="https://naver.me/..."                       ← 지원하지 않는 URL (JSON 문자열)
```

## 5. 테스트 (Deno 없이 Node 22로)

```bash
node --experimental-strip-types --no-warnings --test tests/e2e/*.test.ts 'supabase/functions/_shared/__tests__/*.test.ts'
```

## 참고

- 모델: `claude-haiku-5-5` (`_shared/claude.ts`의 `CLAUDE_MODEL`). Haiku 5.5는 기본값이 아닌 `temperature`에 400을 반환하므로
  보내지 않고, 짧은 추출 작업이라 `thinking: {type: "disabled"}`로 thinking 토큰이 `max_tokens`(1024)를 쓰지 않게 한다.
- Claude 입력 캡션은 6,000자까지 (넘으면 잘렸다고 프롬프트에 표시). 캡션 안의 `<caption>` 태그는 이스케이프.
- 외부 호출 타임아웃: 캡션 수집 10초, Claude 20초.
- Instagram은 리다이렉트를 직접 따라가며(최대 5회) instagram.com 밖으로 나가면 실패. 로그인 벽이 뜨면 `CAPTION_FETCH_FAILED`.
  약관 회색지대라 실서비스 전 재판단 (CLAUDE.md 미결정 사항).
- TikTok oEmbed는 Embed 지원 종료 예고가 있어 응답 형식이 바뀔 수 있음 → `collectors/tiktok.ts`만 교체.
