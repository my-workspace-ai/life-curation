# Life Curation — Project Context

> **결정의 원본은 claude.ai Project "life curation" 지식의 `decisions/decision-log.md`(ADR)다.**
> 이 파일과 내용이 다르면 결정 로그가 맞다. 작업 중 새 결정이 나오면 결정 로그를 먼저 갱신하고 이 파일을 맞춘다.

> 2026-12-01 재설계: Kotlin/Spring + Python Lambda + Next.js 구조를 폐기하고
> **Expo + Supabase + Claude API (TypeScript 단일 언어)** 로 전환했다.
> 이전 구조(Spring, Lambda, yt-dlp, Whisper, H2, poc.py)는 더 이상 사용하지 않는다.

## 서비스 개요
쇼츠·릴스·틱톡에서 본 맛집/장소 영상을 **공유 버튼 한 번으로 저장**하면,
게시글 캡션을 AI가 분석해 장소 정보를 정리해주는 모바일 앱. 실제 서비스 런칭이 목표.

- 문제: 링크를 카톡 '나에게 보내기' 등에 저장하지만 다시 보지 않거나 찾지 못함
- 해결: 영상 앱 공유 시트 → Life Curation 아이콘 탭 → 장소명·주소·카테고리·추천 메뉴·분위기·지도 링크 자동 정리 → My Page 목록
- 확장: 쌓인 데이터 기반 AI 추천("강남 분위기 좋은 맛집 3개"), 여행 일정 큐레이션("제주 2박3일 코스")
- 추천 근거는 내 데이터 또는 다른 사용자의 공개 데이터

## 기능과 마일스톤
| 단계 | 기능 |
|------|------|
| Phase 1 (MVP) | 공유 시트로 저장(iOS·Android), 캡션 분석으로 장소 추출, My Page 목록 |
| Phase 2 | 공개 데이터 탐색(공개/비공개), 지역·카테고리 필터 |
| Phase 3 | AI 채팅 추천 (RAG) |
| 확장 | 여행 일정 큐레이션 |
| 별도 마일스톤 | **캡션 분석 실패 영상 처리** — 방식 미정, POC·MVP 범위 아님 |

---

## 기술 스택
| 구성 요소 | 기술 | 역할 |
|-----------|------|------|
| 앱 | Expo (React Native) + `expo-sharing` | iOS·Android 공유 수신, 화면 |
| API | Supabase Edge Functions (TypeScript/Deno) | 캡션 수집, Claude 호출, 저장 |
| DB | Supabase Postgres + pgvector | 장소 데이터, 추후 벡터 검색 |
| 인증 | Supabase Auth | 로그인 (POC 제외) |
| LLM | Claude API — 분석 `claude-haiku-5-5` (비용 절감, ADR-005) | 캡션 → 장소 정보 JSON, 추천·일정 생성 |

직접 운영하는 서버는 없다. 언어는 TypeScript 하나.

### 재설계 이유
우선순위: iOS·Android 공유 완전 지원 / 빠른 개발 / 초기 비용 최소 / 운영 부담 최소. 언어는 무관.
- PWA → Expo: iOS PWA는 공유 시트 대상이 될 수 없음. iOS 단축어 우회는 최초 설치 필요 + 공유 시트 하단 노출이라 "2스텝 이하" 조건 불충족
- 영상 분석 → **캡션(게시글 텍스트)만 분석**: 영상 확보(특히 릴스) 어려움, 약관 리스크. 자막·STT·영상 다운로드 모두 불필요
- Spring + Lambda → Supabase: 텍스트 처리만 남아 Python 런타임 불필요

---

## 처리 흐름

### 저장 — Edge Function `analyze`
1. 영상 앱에서 공유 → Life Curation 아이콘
2. 앱이 공유 텍스트에서 URL 추출 (링크가 url 필드가 아닌 text에 섞여 오는 경우가 있음) → `analyze` 호출
3. URL로 플랫폼 판별(youtube / tiktok / instagram) → 캡션 수집
4. Claude API로 장소 정보 JSON 추출 (없는 값은 null)
5. 카카오맵 API로 검증 + 지도 링크 → DB 저장 (POC에선 로그 출력까지)

iOS는 공유 시 메인 앱이 열리는 방식 (Apple 공식 지원 방식은 아님).

### 큐레이션 — Edge Function `curate` (확장 단계)
프롬프트 수신 → DB에서 관련 장소 조회 → "아래 장소 데이터 기반으로만 답하라" + Claude 호출 → 스트리밍 응답

---

## 플랫폼별 캡션 수집
**게시글 텍스트만 사용한다 (제목·설명·해시태그). 자막과 영상 내용은 사용하지 않는다.**

| 플랫폼 | 방법 | 받는 정보 | 주의 |
|--------|------|-----------|------|
| YouTube | YouTube Data API `videos.list` (snippet) | 제목, 설명, 태그 | API 키 필요 |
| TikTok | oEmbed `https://www.tiktok.com/oembed?url=...` (인증 불필요) | `title` = 해시태그 포함 캡션 | 기존 Embed Videos 지원 종료 예정 공지 → 응답 형식 변경 가능 |
| Instagram 릴스 | 웹페이지 메타 태그 best-effort | 캡션 일부 | 공식 oEmbed는 메타데이터 추출·저장 용도 금지. 약관 회색지대, 실서비스 전 재판단 |

- 위치 태그는 공식 경로로 받기 어려움 → 장소는 캡션 본문·해시태그에서 추출
- 수집기는 플랫폼별로 분리(`_shared/collectors/`)해 교체를 쉽게 할 것

### Claude 추출 결과 형식
```json
{
  "place_name": "맛집명 또는 null",
  "address": "주소 또는 null",
  "category": "한식/카페/양식/데이트 등",
  "recommended_menu": ["메뉴1", "메뉴2"],
  "mood": "분위기 키워드"
}
```
프롬프트 지시: JSON만 응답, 캡션에 없는 정보는 지어내지 말고 null.

---

## 데이터 설계

```sql
-- 사용자는 Supabase Auth(auth.users) 사용
places (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id),
  source_url VARCHAR,          -- 원본 영상 링크
  source_platform VARCHAR,     -- youtube / tiktok / instagram
  caption TEXT,                -- 수집한 캡션 원문
  place_name VARCHAR,
  address VARCHAR,
  category VARCHAR,
  recommended_menu JSONB,
  mood VARCHAR,
  naver_map_url VARCHAR,
  kakao_map_url VARCHAR,
  thumbnail_url VARCHAR,
  is_public BOOLEAN DEFAULT false,
  embedding vector(1536),      -- pgvector, 추후 활성화
  created_at TIMESTAMP
)
```

### RAG 전략
- MVP: 저장된 장소를 텍스트로 통째로 LLM에 전달 (데이터 수백 건 이하면 충분)
- 데이터 증가 후: pgvector로 질문과 유사한 장소 ~20개만 선별 후 전달 (`ORDER BY embedding <-> $1 LIMIT 20`)
- Postgres 하나에 일반 데이터 + 벡터 → 별도 벡터 DB와의 dual write 없음

---

## 프로젝트 구조
```
lifecuration/
├── CLAUDE.md
├── app/                          ← Expo (React Native)
│   ├── app.json                  ← expo-sharing 플러그인, 공유 활성화 규칙(URL·텍스트)
│   └── src/app/                  ← Expo Router
│       ├── index.tsx             ← 홈
│       ├── handle-share.tsx      ← 공유 수신 → URL 추출 → analyze 호출
│       ├── my/index.tsx          ← My Page 목록
│       ├── my/[id].tsx           ← 장소 상세
│       ├── explore.tsx           ← Phase 2
│       └── chat.tsx              ← Phase 3
└── supabase/
    ├── migrations/               ← places 테이블
    └── functions/
        ├── analyze/index.ts      ← 플랫폼 판별 + 캡션 수집 + Claude 추출
        ├── curate/index.ts       ← 확장 단계
        └── _shared/
            ├── collectors/       ← youtube.ts, tiktok.ts, instagram.ts
            └── claude.ts         ← Claude API 호출, JSON 파싱
```

---

## 현재 단계: POC

### 목표
폰에서 영상을 공유 → `analyze`가 캡션 분석 → **Supabase 함수 로그로 결과를 직접 확인**.

### 구현 범위 (이것만)
- [ ] Expo 개발 빌드 + `expo-sharing`으로 iOS·Android 공유 수신
- [ ] 공유 텍스트에서 URL 추출 → `analyze` 호출
- [ ] `analyze`: 플랫폼 판별 → 캡션 수집 (YouTube Data API / TikTok oEmbed / Instagram 메타 태그)
- [ ] Claude API로 장소 정보 JSON 추출 → `console.log`로 출력 + JSON 응답
- [ ] 캡션 분석 실패 시 실패 사유만 로그로 남김 (처리 로직 없음)

### 제외 범위
DB 저장, 인증, 카카오맵 연동, My Page 등 화면, 캡션 분석 실패 영상 처리(별도 마일스톤), 큐레이션.

### 예상 로그
```
[analyze] platform=tiktok url=https://www.tiktok.com/@.../video/...
[analyze] caption="성수 숨은 파스타집 🍝 #성수맛집 #데이트코스 ..."
[analyze] result={"place_name":"...","address":"...","category":"양식","recommended_menu":["..."],"mood":"..."}
```

### 환경변수 (Supabase secrets)
```
ANTHROPIC_API_KEY=sk-ant-...
YOUTUBE_API_KEY=...
```

### 개발 시 주의
- 공유 수신은 네이티브 코드라 **Expo Go 불가** → `npx expo run:ios` / `run:android` 개발 빌드
- iOS 실기기에서 Share Extension(App Group)은 무료 개발자 계정으로 막힐 가능성 높음 → Apple 개발자 계정 필요
- Android는 에뮬레이터 또는 실기기

---

## 결정 로그
| 항목 | 재설계 전 | 현재 | 이유 |
|------|-----------|------|------|
| 앱 | Next.js (PWA 검토) | Expo | iOS PWA는 공유 시트 대상 불가 |
| 백엔드 | Kotlin/Spring + Python Lambda | Supabase Edge Functions | 서버 관리 0 |
| 분석 입력 | 영상 자막·STT | 게시글 캡션만 | 영상 확보 어려움, 약관 리스크 |
| 플랫폼 | YouTube 쇼츠 | YouTube, TikTok, Instagram | |
| LLM | Claude | Claude Haiku 5.5 (`claude-haiku-5-5`) | 텍스트 분석, 단가 약 1/30 |
| DB | PostgreSQL vs MySQL | Supabase Postgres + pgvector | 벡터까지 한곳에서 |
| 언어 | Kotlin + Python + TS | TypeScript | 최적 구조 우선 |
| 분석 실패 처리 | 사용자 직접 입력 | 별도 마일스톤 | POC 범위 축소 |

## 미결정 사항
- 캡션 분석 실패 영상 처리 방식 (별도 마일스톤)
- Instagram 캡션 수집 방식의 약관 검토
- 도메인: lifecuration.com / life-curation.com

## 세팅
사용자가 직접 해야 하는 계정·키·결제 단계와 한 번에 세팅하는 스크립트는 `docs/setup.md`, `scripts/setup-backend.sh` 참고.
