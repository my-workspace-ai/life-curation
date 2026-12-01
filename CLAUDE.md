# Life Curation — Claude Code 작업 맥락

> **결정의 원본은 claude.ai Project "life curation" 지식의 `decisions/decision-log.md`(ADR)다.**
> 이 파일과 다르면 결정 로그가 맞다. 결정 로그를 읽을 수 없는 환경이면 아래 "핵심 결정"을 기준으로 삼는다.
> 작업 중 새 결정이 나오거나 기존 결정이 바뀌면 사용자에게 한 줄로 알리고, 결정 로그(ADR)에 반영할 수 있게 요약을 남긴다.
> 확정되지 않은 방향은 "가안"으로 다룬다 (예: 가격 정책).

## 사용자와 일하는 방식
- 답하기 전에 질문자의 의도를 인터뷰 형식으로 먼저 확인한다 (선택지 질문 1~4개).
- 사용자는 Kotlin/Spring 개발 경험이 있는 풀스택 개발자. 언어보다 최적 구조를 우선한다.
- 빠른 POC가 최우선. 비용은 최소로 (월 3만원 이하).
- 계정 생성, API 키 입력, 결제는 사용자가 직접 한다. Claude는 대신하지 않고, 단계와 명령을 준비한다.

## 저장소와 브랜치
- GitHub `my-workspace-ai/life-curation`
- **작업 브랜치: `redesign/expo-supabase`** (이 파일이 있는 브랜치). 재설계 코드만 있다.
- `main`은 재설계 이전 구버전(Spring Boot + Next.js + Python `poc.py`, 카카오 로그인·포트원 결제·어드민 포함). **건드리지 않는다.** 병합 시점·기존 기능 재사용 여부는 미결정 (ADR-022).

## 현재 상태 (2026-12-01)
- POC 코드 완료. 테스트 134개 전부 통과 (실제 API·Deno 런타임·기기 빌드는 아직 미검증).
- **다음 작업: POC 실기기 세팅·검증** (아래 체크리스트). 사용자는 Claude 앱의 Code에서 작업한다.

### POC 실기기 검증 체크리스트
사용자와 함께 진행한다. 키 발급·로그인·결제는 사용자가 직접 하고, Claude는 명령 실행과 문제 해결을 돕는다. 상세는 `docs/setup.md`.
- [ ] Supabase 프로젝트 생성 (Free, 리전 Northeast Asia (Seoul))
- [ ] Claude API 키 발급 + 크레딧 충전 (최소 $5)
- [ ] YouTube Data API v3 키 발급 (이 API로만 제한)
- [ ] `brew install supabase/tap/supabase` → `bash scripts/setup-backend.sh` (secrets 저장, `analyze` 배포, `app/.env` 작성, curl 동작 확인)
- [ ] `cd app && npm install && npx expo install --fix && npx expo prebuild`
- [ ] `npx expo run:android` (또는 `npx expo run:ios --device` — Apple 개발자 계정 필요할 수 있음)
- [ ] YouTube 쇼츠 / TikTok / Instagram 릴스 각각 공유 → 결과 카드 + Supabase 함수 로그 확인
- [ ] 확인할 것: 공유 시트에 앱이 뜨는지, 실제 공유 payload 형태, Haiku 5.5 추출 품질(한국어 캡션), `thinking: disabled` 수용 여부, TikTok vt/vm 단축 URL, Instagram 로그인 벽 비율, 응답 시간(앱 타임아웃 45초 안)
- [ ] 결과와 발견한 문제를 정리해 사용자에게 보고 → 결정이 필요하면 ADR로

## 작업 방식: 오케스트레이터 + maker 서브에이전트 (ADR-015)
메인 세션이 오케스트레이터다: 작업 분배, 계약 관리, 병합, 결정 정리, 디자인 sync(사용자와 직접).
`.claude/agents/`에 등록된 서브에이전트에게 일을 나눈다.

| 에이전트 | 담당 | 범위 |
|---|---|---|
| `app-maker` | Expo 앱 | `app/` |
| `backend-maker` | Supabase Edge Functions | `supabase/` |
| `qa-maker` | 독립 검증 (만든 쪽과 분리) | `tests/e2e/`, 리뷰 보고 |

- 앱과 백엔드의 유일한 인터페이스는 `docs/api-contract.md`. 바꾸려면 오케스트레이터가 먼저 합의하고 양쪽에 알린다.
- 앱·백엔드는 병렬, QA는 둘이 끝난 뒤. 각자 브랜치(또는 worktree)에서 작업하고 오케스트레이터가 `redesign/expo-supabase`에 병합.
- 디자인 값은 `app/src/theme/tokens.ts`에만. 화면에 색 하드코딩 금지.

## 테스트
```bash
# 전체 (Node 22+, 설치 불필요 — 순수 로직 + 가짜 fetch)
node --experimental-strip-types --no-warnings --test \
  'supabase/functions/_shared/__tests__/*.test.ts' \
  'app/src/lib/__tests__/*.test.ts' \
  'tests/e2e/*.test.ts'
```
- strip-types는 상대 import에 `.ts` 확장자가 필요하다 (백엔드 코드는 Deno와 같이 `.ts`를 붙인다).
- Edge Function 핸들러는 `handleAnalyze(req, deps)` 순수 함수로 분리돼 있고 `index.ts`는 얇은 진입점.

---

## 핵심 결정 (요약, 원본은 결정 로그)
| 영역 | 결정 | ADR |
|---|---|---|
| 서비스 | 쇼츠·릴스·틱톡을 공유 한 번으로 저장 → 게시글 캡션을 AI가 분석해 장소 정리 → My Page. 이후 AI 추천·여행 코스 | 001 |
| 앱 | Expo (React Native) + `expo-sharing`, 설치형 앱 (PWA 아님 — iOS PWA는 공유 시트 대상 불가) | 010 |
| 백엔드 | Supabase Edge Functions (TypeScript/Deno), 직접 운영하는 서버 없음 | 009 |
| DB | Supabase Postgres + pgvector | 006 |
| 분석 입력 | 게시글 캡션(제목·설명·해시태그)만. 자막·영상 미사용 | 011 |
| 분석 모델 | Claude Haiku 5.5 (`claude-haiku-5-5`). temperature 미지정(보내면 400), `thinking: {type: "disabled"}` | 020 |
| RAG | MVP는 저장 장소를 텍스트로 통째 전달, 데이터 증가 시 pgvector로 ~20개 선별 | 007 |
| 분석 실패 처리 | 별도 마일스톤 (POC·MVP 범위 아님) | 013 |
| 디자인 | 깔끔·미니멀. 시그니처 Coral 라이트 #FF6B57 / 다크 #FF8574 (아쉬우면 Ultramarine #3D4BFF / #6E78FF). 메뉴바·칩은 연한 회색 | 016–018 |
| 인프라 | 무료 티어 중심. POC·베타는 Supabase Free + Expo 무료 + Claude 선불. 정식 출시 때 Supabase Pro 검토 | 019 |
| 가격 | **가안** — 무료 ₩0 / 스타터 ₩2,900 / 프리미엄 ₩6,900. 비즈니스 전략과 함께 나중에 확정. 결제 구현 금지 | 021 |

### 플랫폼별 캡션 수집 (ADR-011)
| 플랫폼 | 방법 | 주의 |
|---|---|---|
| YouTube | Data API `videos.list` (snippet), 키는 `X-Goog-Api-Key` 헤더 | 키가 로그·응답에 새지 않게 |
| TikTok | oEmbed `https://www.tiktok.com/oembed?url=...` (인증 불필요), `title` = 캡션 | 기존 Embed Videos 종료 예정 공지 → 응답 변경 가능 |
| Instagram | 페이지 메타 태그 best-effort, `/share/`는 instagram.com 안에서만 리다이렉트 | 공식 oEmbed는 메타데이터 추출·저장 금지. 약관 회색지대 |
- 위치 태그는 공식 경로로 받기 어려움 → 캡션 본문·해시태그에서 추출. Claude 입력 캡션은 6,000자 제한.

### 처리 흐름 — `analyze`
공유 → 앱이 텍스트에서 URL 추출 → `POST /functions/v1/analyze {url}` (헤더 `Authorization: Bearer` + `apikey`) → 플랫폼 판별·정규화 → 캡션 수집 → Claude로 JSON 추출 → 로그 + 응답. 계약 상세는 `docs/api-contract.md`.

### 데이터 설계 (POC는 DB 저장 안 함)
```sql
places (
  id UUID PRIMARY KEY, user_id UUID REFERENCES auth.users(id),
  source_url VARCHAR, source_platform VARCHAR, caption TEXT,
  place_name VARCHAR, address VARCHAR, category VARCHAR,
  recommended_menu JSONB, mood VARCHAR,
  naver_map_url VARCHAR, kakao_map_url VARCHAR, thumbnail_url VARCHAR,
  is_public BOOLEAN DEFAULT false, embedding vector(1536), created_at TIMESTAMP
)
```

## 프로젝트 구조
```
├── CLAUDE.md
├── .claude/agents/               ← app-maker, backend-maker, qa-maker
├── .github/workflows/ci.yml      ← 테스트 + main 병합 시 analyze 자동 배포 (Secrets 필요)
├── docs/
│   ├── api-contract.md           ← 앱↔백엔드 유일한 계약
│   └── setup.md                  ← 사용자가 직접 할 계정·키·결제 단계
├── scripts/setup-backend.sh      ← 백엔드 원클릭 세팅
├── app/                          ← Expo SDK 58, Expo Router
│   ├── app.json / eas.json
│   └── src/
│       ├── app/                  ← _layout, index, handle-share, +native-intent
│       ├── components/Button.tsx
│       ├── lib/                  ← extractUrl, analyzeClient (+ __tests__)
│       └── theme/                ← tokens.ts (라이트·다크), useTheme.ts
├── supabase/
│   ├── config.toml               ← [functions.analyze] verify_jwt = false
│   └── functions/
│       ├── analyze/              ← index.ts(진입점), handler.ts, README.md
│       └── _shared/              ← platform, claude, types, collectors/{youtube,tiktok,instagram} (+ __tests__)
└── tests/e2e/                    ← 공유 문구 → extractUrl → handleAnalyze 통합 테스트
```

## 개발 시 주의
- 공유 수신은 네이티브 코드 → **Expo Go 불가**, 개발 빌드(`npx expo run:*`) 필요. `expo-sharing`의 공유 수신은 문서상 실험적 기능 (대안: `expo-share-intent`).
- iOS는 공유 시 메인 앱이 열리는 방식. Share Extension의 App Group 때문에 iOS 실기기는 Apple 개발자 계정이 필요할 가능성이 높다.
- 로컬 백엔드(`127.0.0.1:54321`)는 폰·Android 에뮬레이터에서 안 보인다 → LAN IP 또는 `10.0.2.2`.
- `analyze`는 인증 없는 공개 주소 → 베타 전에 호출 제한 또는 로그인 필요 (미결정).
- secret / service_role 키는 앱에 넣지 않는다.

## 미결정 사항
- 가격 정책 확정 (ADR-021 가안)
- 기존 main 처리와 병합 시점, 카카오 로그인·포트원 결제·어드민 재사용 여부 (ADR-022)
- 베타 때 iOS 포함 여부, 베타 전 `analyze` 호출 제한·로그인 방식
- 캡션 분석 실패 영상 처리 (ADR-013), Instagram 수집 약관 검토, 한국 스토어 구독 수수료, 도메인
