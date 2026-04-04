# Life Curation — Project Context

## 서비스 개요
유튜브 쇼츠에서 본 맛집/장소 링크를 저장하면 AI가 자동으로 분석해서 정보를 정리해주는 서비스.
데이터가 쌓이면 "특정 지역 맛집 추천", "여행 일정 큐레이션" 등 AI 추천 기능도 제공.

### 핵심 기능
1. 유튜브 쇼츠 링크 입력 → AI 분석 → 맛집/장소 정보 자동 저장
2. My Page에서 저장된 장소 목록 확인
3. 다른 유저가 저장한 공개 데이터 탐색
4. AI 채팅: "강남 분위기 좋은 맛집 3개 추천해줘" → 저장된 데이터 기반 RAG 추천
5. 여행 일정 큐레이션: "제주 2박3일 코스 짜줘" → 저장된 데이터 기반 일정 생성

---

## 기술 스택

### 프론트엔드
- Next.js (React)

### 백엔드
- Kotlin / Spring Boot
- 역할: 인증, CRUD, DB 저장, 비즈니스 로직, Lambda 호출

### AI 처리 (AWS Lambda — Python)
- Lambda 1: YouTube 분석 (파싱만, 저장 안 함)
- Lambda 2: 여행 큐레이션 (추천만, DB 조회는 Spring에서 해서 넘겨줌)
- LLM: Claude API (claude-sonnet-4-6)

### DB
- PostgreSQL (Supabase) — 실서비스
- H2 인메모리 — POC 전용

---

## 패키지 구조

### Spring
```
group: com.lifecuration
package: com.lifecuration.api

com.lifecuration.api
├── domain
│   ├── place         ← 장소 저장/조회
│   ├── user          ← 유저/인증
│   └── curation      ← 여행 큐레이션
├── infra
│   ├── lambda        ← Lambda 호출
│   ├── kakao         ← 카카오맵 API
│   └── db            ← DB 설정
└── common
    ├── config
    └── exception
```

### Lambda 함수명
- `lifecuration-youtube-analyzer`
- `lifecuration-travel-curator`

### Next.js
- `lifecuration-web`

---

## 아키텍처 설계 결정 사항

### Lambda 역할 분리 원칙
- Lambda는 AI 처리(파싱/추천)만 담당
- DB 저장(영속화)은 반드시 Spring에서 처리
- DB 조회도 Spring에서 하고 결과를 Lambda에 넘겨줌

### YouTube 분석 흐름
```
1. Spring이 Lambda 호출 (youtube_url 전달)
2. Lambda: yt-dlp로 메타데이터/자막 추출
3. Lambda: 자막 없으면 Whisper로 STT
4. Lambda: Claude API로 맛집 정보 JSON 파싱
5. Lambda: 파싱 결과만 Spring에 반환 (저장 안 함)
6. Spring: 카카오맵 API로 장소 검증
7. Spring: DB 저장
```

### 여행 큐레이션 흐름
```
1. Spring이 DB에서 장소 조회
2. Spring이 Lambda 호출 (places 데이터 + prompt 전달)
3. Lambda: Claude API로 일정 생성 (스트리밍)
4. Lambda: 결과 스트리밍 반환
5. Next.js: 타이핑 효과로 UI에 표시
```

### RAG 전략
- MVP 초기: 전체 데이터를 텍스트로 LLM에 전달 (데이터 적을 때 유효)
- 데이터 증가 후: pgvector로 유사 장소 20개 선별 후 LLM 전달
- 벡터 생성: OpenAI Embedding API 또는 Claude Embedding 사용

### Lambda 호출 방식
- MVP: Lambda Function URL (HTTP 호출, 간단)
- 추후: AWS SDK (IAM 권한 기반, 보안 강화)

---

## DB 스키마

```sql
-- 유저
users (
  id UUID PRIMARY KEY,
  email VARCHAR,
  nickname VARCHAR,
  created_at TIMESTAMP
)

-- 저장된 장소
places (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users(id),
  youtube_url VARCHAR,
  place_name VARCHAR,
  address VARCHAR,
  category VARCHAR,          -- 한식/카페/데이트 등
  recommended_menu JSONB,    -- ["메뉴1", "메뉴2"]
  mood VARCHAR,              -- 분위기 키워드
  naver_map_url VARCHAR,
  kakao_map_url VARCHAR,
  thumbnail_url VARCHAR,
  is_public BOOLEAN DEFAULT false,
  embedding vector(1536),    -- pgvector (나중에 활성화)
  created_at TIMESTAMP
)
```

---

## Next.js 화면 구성
```
/              → 홈 (링크 입력창 + 최근 저장 피드)
/my            → My Page (내가 저장한 장소 목록)
/my/:id        → 장소 상세 (지도 미리보기 + 메뉴)
/explore       → 다른 유저 공개 데이터 탐색
/chat          → AI 맛집 추천 채팅 (Phase 3)
```

---

## 현재 진행 단계: POC

### POC 목표
```
YouTube URL → Spring API 호출 → Python 스크립트로 파싱 → log로 결과 확인
```

### POC 범위
- [ ] Spring Boot 앱 기동 (포트 8080)
- [ ] POST `/api/places/analyze` 엔드포인트
  - Request Body: `{ "youtubeUrl": "https://youtube.com/shorts/xxx" }`
  - 내부적으로 `poc.py` subprocess 실행 (Lambda 로컬 대체)
  - 파싱 결과를 log로 출력
  - Response: 파싱된 장소 정보 JSON
- [ ] `poc.py`: YouTube 메타데이터/자막 추출 → Claude API 파싱 → JSON stdout 출력
  - **자막이 있는 영상만 지원 (Whisper STT 제외)**
- [ ] H2 인메모리 DB 세팅 (실제 저장은 하지 않음, 구조만)

### POC 제외 범위
- DB 실제 저장 (다음 단계)
- 인증/유저
- 카카오맵 API 연동
- Next.js
- Whisper STT
- 실제 AWS Lambda 배포

### POC 디렉토리 구조
```
lifecuration-poc/
├── CLAUDE.md
├── poc.py                        ← Python 파싱 스크립트
├── requirements.txt              ← yt-dlp, anthropic
└── api/                          ← Spring Boot 프로젝트
    ├── build.gradle.kts
    ├── settings.gradle.kts
    ├── src/main/kotlin/com/lifecuration/api/
    │   ├── LifeCurationApplication.kt
    │   ├── domain/place/
    │   │   ├── PlaceController.kt
    │   │   ├── PlaceService.kt
    │   │   └── PlaceDto.kt
    │   └── infra/python/
    │       └── PythonScriptRunner.kt
    └── src/main/resources/
        └── application.yml
```

### 환경변수
```
ANTHROPIC_API_KEY=sk-ant-...
```

### 파싱 결과 형식 (poc.py stdout 출력 형식)
```json
{
  "place_name": "맛집명",
  "address": "주소",
  "category": "카테고리",
  "recommended_menu": ["메뉴1", "메뉴2"],
  "mood": "분위기 키워드",
  "thumbnail_url": "썸네일 URL"
}
```

---

## 주요 결정 사항 및 배경

| 항목 | 결정 | 이유 |
|------|------|------|
| 백엔드 언어 | Kotlin/Spring | 개발자가 가장 익숙한 스택 |
| AI 처리 | Python Lambda | yt-dlp, Whisper 등 AI 라이브러리 생태계 |
| DB | PostgreSQL | pgvector 지원 (벡터 검색) |
| POC DB | H2 인메모리 | 빠른 검증, 설정 최소화 |
| LLM | Claude API (claude-sonnet-4-6) | 이 프로젝트에서 검토 후 선택 |
| Lambda 영속화 분리 | Spring에서만 저장 | 역할 분리, 유지보수 용이 |
| MVP RAG | 텍스트 전달 방식 | 초기엔 pgvector 없이도 충분 |
| Lambda 호출 | Function URL | MVP 단순화, 추후 SDK로 전환 |
| POC Lambda 대체 | subprocess | 로컬 검증 목적, 실서비스와 구조 동일 |
| POC STT | 자막 있는 영상만 지원 | Whisper 제외로 POC 범위 최소화 |
