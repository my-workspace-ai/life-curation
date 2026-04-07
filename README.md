# Life Curation

YouTube 영상 속 장소를 자동으로 추출하고 저장하는 서비스입니다.
YouTube URL을 입력하면 영상 자막을 분석하여 언급된 장소 정보를 추출합니다.

## 기술 스택

| 영역 | 기술 |
|------|------|
| Frontend | Next.js, TypeScript, Tailwind CSS |
| Backend | Spring Boot, Kotlin, Java 21 |
| AI 파싱 | Python, Claude API (Anthropic) |
| DB | H2 (개발) / PostgreSQL (운영) |
| 결제 | 포트원(PortOne) |
| 인증 | 카카오 로그인, JWT |

## 프로젝트 구조

```
life-curation/
├── frontend/              # 제품 앱 (Next.js, :3000)
├── admin/                 # 어드민 툴 (Next.js, :3001) - 내부 전용
├── application/           # 제품 Spring Boot 진입점 — 웹 레이어, 인증, 설정 (:8080)
├── application-admin/     # 어드민 전용 Spring Boot 진입점 (:8082) - 내부 전용
├── business/              # 핵심 비즈니스 로직 — 도메인, 포트, 서비스, 유즈케이스
├── infra/                 # DB, 외부 API 어댑터 (영속성)
├── poc.py                 # YouTube 자막 파싱 스크립트
└── requirements.txt       # Python 의존성
```

### 모듈 의존성

```
application       → business, infra   (제품 API, :8080)
application-admin → business, infra   (어드민 API, :8082)
infra             → business
business          (도메인, 포트, 유즈케이스)
```

`application`과 `application-admin`은 동일한 `business`/`infra` 모듈을 공유하며,
클라우드 환경에서 완전히 독립된 프로세스·인스턴스로 배포할 수 있습니다.

## 실행 방법

### 사전 요건

- Java 21+
- Python 3.9+
- Node.js 18+

### 빠른 시작 (로컬 개발 — 권장)

`dev.sh` 스크립트 하나로 백엔드 + 프론트엔드를 한 번에 실행할 수 있습니다.

```bash
pip install -r requirements.txt   # 최초 1회
./dev.sh                          # 제품 백엔드 + 프론트엔드
./dev.sh --admin                  # + 어드민 백엔드 + 어드민 프론트엔드
```

- `APP_DEV_MODE=true` 로 백엔드가 실행되어 **카카오 로그인·Anthropic API 키 없이** 개발 가능
- 프론트엔드에 **개발 로그인 버튼**이 표시되며 클릭 한 번으로 `ADMIN` 권한 계정으로 로그인
- Python 분석 스크립트 대신 **목(mock) 장소 데이터**가 반환됨
- `.env.local` 자동 생성, `npm install` 자동 실행 (최초 1회)

| 주소 | 설명 |
|------|------|
| http://localhost:8080 | 제품 Spring Boot API |
| http://localhost:3000 | 제품 프론트엔드 |
| http://localhost:8082 | 어드민 Spring Boot API (`--admin` 옵션 시) |
| http://localhost:3001 | 어드민 프론트엔드 (`--admin` 옵션 시) |

> Ctrl+C 로 종료하면 모든 서버가 함께 종료됩니다.

---

### 수동 실행 (개별 서버)

#### 1. 환경변수 설정

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

> `ANTHROPIC_API_KEY` 미설정 시 Spring Boot 시작이 실패합니다. (dev mode 제외)

#### 2. Python 환경

```bash
pip install -r requirements.txt
```

#### 3. Backend (Spring Boot)

```bash
./gradlew :application:bootRun
```

#### 4. Frontend (제품)

```bash
cd frontend
cp .env.local.example .env.local   # 최초 1회
npm install
npm run dev                         # http://localhost:3000
```

#### 5. Admin 툴 (내부 전용)

```bash
cd admin
cp .env.local.example .env.local   # 최초 1회
npm install
npm run dev                         # http://localhost:3001
```

### API 호출 테스트

```bash
curl -X POST http://localhost:8080/api/places/analyze \
  -H "Content-Type: application/json" \
  -d '{"youtubeUrl": "https://youtube.com/shorts/xxx"}'
```

## 환경변수

### Backend (`application/`)

| 변수명 | 설명 | 필수 |
|--------|------|------|
| `ANTHROPIC_API_KEY` | Anthropic Claude API 키 | ✅ |
| `KAKAO_CLIENT_ID` | 카카오 로그인 앱 키 | ✅ |
| `JWT_SECRET` | JWT 서명 시크릿 | ✅ |
| `PORTONE_API_SECRET` | 포트원 REST API 시크릿 | 결제 기능 사용 시 |
| `PORTONE_CHANNEL_KEY` | 포트원 채널 키 | 결제 기능 사용 시 |

### Frontend (`frontend/`)

| 변수명 | 설명 |
|--------|------|
| `NEXT_PUBLIC_API_BASE_URL` | Spring Boot API 주소 (기본: `http://localhost:8080`) |
| `NEXT_PUBLIC_KAKAO_CLIENT_ID` | 카카오 로그인 앱 키 |

### Admin (`admin/`)

| 변수명 | 설명 |
|--------|------|
| `NEXT_PUBLIC_API_BASE_URL` | Spring Boot API 주소 (기본: `http://localhost:8080`) |

## 플랜 정책

| 플랜 | 장소 저장 | 결제 | 만료일 |
|------|-----------|------|--------|
| `free` | 최대 30개 | 불필요 | 없음 |
| `premium` | 무제한 | 월 구독 (포트원) | 있음 |
| `admin` | 무제한 | 불필요 | 없음 |

- 신규 가입 유저는 `free` 플랜으로 시작
- `admin` 플랜은 Admin 툴에서 수동 부여

## 주의사항

- `poc.py`는 자막이 있는 YouTube 영상만 지원 (Whisper STT 미포함)
- Admin 툴(`localhost:3001`)은 외부에 노출되지 않는 내부 전용 툴
- `app.python-script-path`는 `application/` 기준 상대경로 (`../poc.py`)

## 개발 컨벤션

### 브랜치 전략

```
feature/{이슈번호}-{작업-설명}   # 새 기능
fix/{이슈번호}-{작업-설명}       # 버그 수정
chore/{이슈번호}-{작업-설명}     # 설정/도구 변경
```

1. GitHub 이슈 생성
2. Feature 브랜치 생성
3. 작업 진행 및 커밋
4. PR 생성 — body에 `Closes #N` 포함
5. Squash Merge

### 커밋 메시지

```
#{이슈번호} {type}: {설명}

예) #1 feat: 프론트엔드 초기 환경 설정
    #2 fix: API 연동 오류 수정
```

| type | 용도 |
|------|------|
| `feat` | 새 기능 |
| `fix` | 버그 수정 |
| `chore` | 설정, 도구, 의존성 변경 |
| `docs` | 문서 작업 |
| `refactor` | 기능 변경 없는 코드 정리 |
| `style` | 포맷, 린트 등 코드 스타일 |
