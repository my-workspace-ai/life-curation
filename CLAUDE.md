# Life Curation POC

## 목적
YouTube URL → Spring API → Python 스크립트 → Claude API 파싱 → JSON 결과 로그 확인

## 실행 방법

### 사전 요건
- Java 21+
- Python 3.9+
- Node.js 18+

### 1. 환경변수 설정 (필수)
`.env.example`을 참고하여 아래 환경변수를 설정합니다.

```bash
export ANTHROPIC_API_KEY=sk-ant-...   # Anthropic Console에서 발급
```

> ⚠️ `ANTHROPIC_API_KEY` 미설정 시 Spring Boot 시작이 실패합니다.

### 2. Python 환경
```bash
pip install -r requirements.txt
```

### 3. Spring Boot 실행
```bash
./gradlew :application:bootRun
```

### 4. Next.js 실행
```bash
cd frontend
cp .env.local.example .env.local   # 최초 1회
npm install
npm run dev
```

### 5. Admin 툴 실행 (내부 전용, 로컬호스트만 접근 가능)
```bash
cd admin
cp .env.local.example .env.local   # 최초 1회
npm install
npm run dev   # http://localhost:3001
```

### API 호출 테스트
```bash
curl -X POST http://localhost:8080/api/places/analyze \
  -H "Content-Type: application/json" \
  -d '{"youtubeUrl": "https://youtube.com/shorts/xxx"}'
```

## 구조
- `poc.py` — Python 파싱 스크립트 (Lambda 로컬 대체)
- `application/` — Spring Boot 진입점 (웹 레이어, 인증, 설정)
- `business/` — 핵심 비즈니스 로직 (도메인, 포트, 서비스, 유즈케이스)
- `infra/` — 영속성, 외부 API 어댑터

## 주의사항
- `poc.py`는 자막이 있는 YouTube 영상만 지원 (Whisper STT 미포함)
- DB 저장 없음 (H2 스키마만 세팅)
- `app.python-script-path`는 `application/` 기준 상대경로 (`../poc.py`)

## 개발 컨벤션

### 브랜치 전략
모든 작업은 아래 순서를 따릅니다:

1. **GitHub 이슈 생성** — 작업 내용과 체크리스트 작성
2. **Feature 브랜치 생성** — `feature/{이슈번호}-{작업-설명}` 형식
   ```bash
   git checkout -b feature/1-frontend-env-setup
   ```
3. **작업 진행 및 커밋** — 작은 단위로 커밋
4. **PR 생성** — body에 `Closes #N` 반드시 포함 (merge 시 이슈 자동 close)
5. **Squash Merge** — main 브랜치에 병합, 이슈 자동 Done 처리

### 브랜치 네이밍
```
feature/{이슈번호}-{작업-설명}   # 새 기능
fix/{이슈번호}-{작업-설명}       # 버그 수정
chore/{이슈번호}-{작업-설명}     # 설정/도구 변경
```

### 커밋 메시지
티켓 번호를 prefix로 반드시 기입합니다.

```
#1 feat: 프론트엔드 초기 환경 설정
#2 fix: API 연동 오류 수정
#1 chore: ESLint 설정 추가
```

형식: `#{이슈번호} {type}: {설명}`

| type | 용도 |
|------|------|
| `feat` | 새 기능 |
| `fix` | 버그 수정 |
| `chore` | 설정, 도구, 의존성 변경 |
| `docs` | 문서 작업 |
| `refactor` | 기능 변경 없는 코드 정리 |
| `style` | 포맷, 린트 등 코드 스타일 |

### PR Merge 전략
**Squash and Merge** 를 사용합니다.

- 브랜치의 여러 커밋을 하나로 합쳐 main 브랜치 히스토리를 깔끔하게 유지
- Squash 커밋 메시지 형식: `#{이슈번호} {작업 요약} (#{PR번호})`
  ```
  #1 프론트엔드 개발 환경 초기 설정 (#2)
  ```

### 이슈 자동 close
PR body에 `Closes #N` 키워드를 포함하면 Squash Merge 시 연결된 이슈가 자동으로 **Done(closed)** 상태로 변경됩니다.

```markdown
Closes #5        # 단일 이슈
Closes #5, #6    # 복수 이슈
```

> GitHub 지원 키워드: `Closes`, `Fixes`, `Resolves` (대소문자 무관)
