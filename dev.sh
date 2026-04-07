#!/usr/bin/env bash
set -e

# ─────────────────────────────────────────────
# Life Curation 로컬 개발 서버 (dev mode)
#
# 사용법:
#   ./dev.sh             # 백엔드 + 프론트엔드
#   ./dev.sh --admin     # 백엔드 + 프론트엔드 + 어드민 앱 (Next.js + Spring)
# ─────────────────────────────────────────────

WITH_ADMIN=false
for arg in "$@"; do
  [[ "$arg" == "--admin" ]] && WITH_ADMIN=true
done

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── 프론트엔드 초기 설정 ──────────────────────
if [ ! -f "$ROOT_DIR/frontend/.env.local" ]; then
  cp "$ROOT_DIR/frontend/.env.local.example" "$ROOT_DIR/frontend/.env.local"
  echo "[setup] frontend/.env.local 생성됨"
fi
# NEXT_PUBLIC_DEV_MODE 활성화
if ! grep -q "NEXT_PUBLIC_DEV_MODE=true" "$ROOT_DIR/frontend/.env.local"; then
  echo "NEXT_PUBLIC_DEV_MODE=true" >> "$ROOT_DIR/frontend/.env.local"
  echo "[setup] NEXT_PUBLIC_DEV_MODE=true 추가됨"
fi
if [ ! -d "$ROOT_DIR/frontend/node_modules" ]; then
  echo "[setup] frontend npm install..."
  (cd "$ROOT_DIR/frontend" && npm install --silent)
fi

# ── 어드민 초기 설정 (--admin 옵션) ──────────
if $WITH_ADMIN; then
  if [ ! -f "$ROOT_DIR/admin/.env.local" ]; then
    cp "$ROOT_DIR/admin/.env.local.example" "$ROOT_DIR/admin/.env.local"
    echo "[setup] admin/.env.local 생성됨"
  fi
  if [ ! -d "$ROOT_DIR/admin/node_modules" ]; then
    echo "[setup] admin npm install..."
    (cd "$ROOT_DIR/admin" && npm install --silent)
  fi
fi

# ── 종료 시 모든 자식 프로세스 정리 ──────────
cleanup() {
  echo ""
  echo "[dev] 서버 종료 중..."
  kill $(jobs -p) 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# ── 서버 실행 ────────────────────────────────
echo ""
echo "🚀 Life Curation dev mode 시작"
echo "   Backend        → http://localhost:8080"
echo "   Frontend       → http://localhost:3000"
$WITH_ADMIN && echo "   Admin API      → http://localhost:8082"
$WITH_ADMIN && echo "   Admin Frontend → http://localhost:3001"
echo ""

# 제품 백엔드
APP_DEV_MODE=true "$ROOT_DIR/gradlew" -p "$ROOT_DIR" :application:bootRun &

# 프론트엔드
(cd "$ROOT_DIR/frontend" && npm run dev) &

# 어드민 (옵션)
if $WITH_ADMIN; then
  APP_DEV_MODE=true "$ROOT_DIR/gradlew" -p "$ROOT_DIR" :application-admin:bootRun &
  (cd "$ROOT_DIR/admin" && npm run dev) &
fi

wait
