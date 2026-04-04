# Life Curation POC

## 목적
YouTube URL → Spring API → Python 스크립트 → Claude API 파싱 → JSON 결과 로그 확인

## 실행 방법

### 사전 요건
- Java 21+
- Python 3.9+
- `ANTHROPIC_API_KEY` 환경변수 설정

### Python 환경
```bash
pip install -r requirements.txt
```

### Spring Boot 실행
```bash
cd api
./gradlew bootRun
```

### API 호출 테스트
```bash
curl -X POST http://localhost:8080/api/places/analyze \
  -H "Content-Type: application/json" \
  -d '{"youtubeUrl": "https://youtube.com/shorts/xxx"}'
```

## 구조
- `poc.py` — Python 파싱 스크립트 (Lambda 로컬 대체)
- `api/` — Spring Boot 프로젝트

## 주의사항
- `poc.py`는 자막이 있는 YouTube 영상만 지원 (Whisper STT 미포함)
- DB 저장 없음 (H2 스키마만 세팅)
- `app.python-script-path`는 `api/` 기준 상대경로 (`../poc.py`)
