# 배포 전략

## 기술 스택 구성

```
Frontend  : Next.js (SSR + CSR 혼용, App Router)
Backend   : Spring Boot (Kotlin)
Database  : H2 → PostgreSQL (RDS)
Container : Docker / Docker Compose
```

## 렌더링 전략

Next.js App Router 기반으로 컴포넌트 단위 SSR/CSR 분리:

- **Server Component (SSR)** — 장소 목록 조회 등 SEO 필요하거나 서버 fetch가 유리한 페이지
- **Client Component (CSR)** — YouTube URL 입력 폼 등 사용자 인터랙션이 필요한 UI

## 단계별 배포 전략

### Phase 0 — POC (현재)
> 로컬 개발 환경

```
localhost:3000  (Next.js dev server)
localhost:8080  (Spring Boot)
H2 in-memory DB
```

---

### Phase 1 — MVP
> EC2 단일 인스턴스 + Docker Compose

```
EC2 (t3.small 이상)
└── Docker Compose
    ├── next        :3000
    ├── spring      :8080
    └── postgres    :5432
Nginx (리버스 프록시, SSL termination)
```

**특징**
- 단일 서버에서 모든 서비스 운영
- 설정 단순, 비용 최소
- EC2 다운 시 전체 서비스 중단 (단일 장애점)
- **적합한 규모**: 초기 사용자 수백 명 이하

**인프라 작업**
- [ ] `frontend/Dockerfile` — Next.js standalone 빌드
- [ ] `api/Dockerfile` — Spring Boot 빌드
- [ ] `docker-compose.yml` — 전체 서비스 오케스트레이션
- [ ] `nginx/` — 리버스 프록시 설정
- [ ] GitHub Actions CI/CD — EC2 자동 배포

---

### Phase 2 — Scale-up
> Vercel + EC2/ECS 분리

```
Vercel              EC2 or ECS
┌──────────────┐    ┌──────────────────┐
│  Next.js     │───▶│  Spring Boot     │
│  (SSR/CSR)   │    │  (API)           │
└──────────────┘    └────────┬─────────┘
                             │
                        RDS (PostgreSQL)
```

**특징**
- 프론트/백 독립 배포 및 스케일링
- Vercel이 Next.js CDN, SSR 서버 관리 담당
- 백엔드만 EC2/ECS에서 운영
- **CORS 설정 필요** (Vercel 도메인 ↔ Spring Boot)
- **적합한 규모**: 수천 명 이상, 안정적인 서비스

**인프라 작업**
- [ ] Vercel 프로젝트 연결 및 환경변수 설정
- [ ] Spring Boot ECS Task Definition 작성
- [ ] ALB (Application Load Balancer) 설정
- [ ] RDS PostgreSQL 프로비저닝
- [ ] CORS 설정 (`allowedOrigins` Vercel 도메인 추가)
- [ ] GitHub Actions — Vercel/ECS 분리 배포 파이프라인

---

### Phase 3 — Full AWS (선택적)
> ECS + CloudFront + RDS + Lambda

```
Route 53
    ↓
CloudFront (CDN)
    ├── Next.js → ECS Fargate
    └── Spring Boot → ECS Fargate
                          ↓
                    RDS (PostgreSQL + pgvector)
                          ↓
                    Lambda (Python 분석)
```

**특징**
- 완전 관리형 인프라
- 오토스케일링, 고가용성
- 비용 증가, 운영 복잡도 높음
- **적합한 규모**: 프로덕션 서비스, 트래픽 예측 불가

---

## 의사결정 기준

| 상황 | 선택 |
|------|------|
| POC / 개인 프로젝트 | Phase 1 (EC2 Docker Compose) |
| 팀 서비스, 초기 론칭 | Phase 1 → Phase 2 순차 전환 |
| 프론트 인프라 관리 최소화 | Phase 2 (Vercel + EC2) |
| 엔터프라이즈 / 고가용성 필요 | Phase 3 (Full AWS) |

## 마이그레이션 경로

```
Phase 1 → Phase 2
1. Vercel에 frontend 연결 (docker-compose에서 분리)
2. Spring Boot EC2 → ECS 이전
3. H2 → RDS PostgreSQL 마이그레이션
4. CORS, 환경변수 업데이트

Phase 2 → Phase 3
1. ECS Fargate로 전환 (서버 관리 제거)
2. CloudFront 앞단에 추가
3. Lambda로 Python 분석 이전 (poc.py → AWS Lambda)
4. pgvector 추가 (RAG 기반 추천)
```
