#!/usr/bin/env bash
# Life Curation — 백엔드 한 번에 세팅 (POC)
#
# 하는 일
#   1. Supabase CLI 로그인 확인 → 내 Supabase 프로젝트에 연결
#   2. ANTHROPIC_API_KEY, YOUTUBE_API_KEY, HIKERAPI_KEY를 Supabase secrets에 저장 (입력값은 화면에 안 보임)
#   3. DB 마이그레이션 적용(캐시·호출 제한 테이블, 저장 테이블 posts·places·thumbnails 버킷) + analyze 함수 배포 (--no-verify-jwt)
#   4. 앱이 쓸 app/.env 작성 (Supabase URL + publishable/anon 키)
#
# 실행: 저장소 루트에서  bash scripts/setup-backend.sh
# 준비물은 docs/setup.md 참고.

set -euo pipefail

cd "$(dirname "$0")/.."

say() { printf "\n\033[1m%s\033[0m\n" "$1"; }
fail() { printf "\n\033[31m%s\033[0m\n" "$1" >&2; exit 1; }

say "1/4 Supabase CLI 확인"
command -v supabase >/dev/null 2>&1 || fail "Supabase CLI가 없습니다. macOS: brew install supabase/tap/supabase  (다른 OS는 docs/setup.md)"
supabase --version

if ! supabase projects list >/dev/null 2>&1; then
  say "Supabase 로그인이 필요합니다. 브라우저가 열립니다."
  supabase login
fi

say "2/4 내 Supabase 프로젝트에 연결"
echo "프로젝트 ref는 Supabase 대시보드 → Project Settings → General → Project ID 입니다."
echo "(대시보드 주소 https://supabase.com/dashboard/project/<여기> 의 값과 같습니다)"
supabase projects list || true
read -r -p "Project ref: " PROJECT_REF
[ -n "$PROJECT_REF" ] || fail "Project ref가 비어 있습니다."
supabase link --project-ref "$PROJECT_REF"

say "3/4 API 키를 Supabase secrets에 저장 (입력 내용은 화면에 표시되지 않습니다)"
read -r -s -p "ANTHROPIC_API_KEY (sk-ant-...): " ANTHROPIC_API_KEY; echo
read -r -s -p "YOUTUBE_API_KEY: " YOUTUBE_API_KEY; echo
read -r -s -p "HIKERAPI_KEY (Instagram 수집용, 없으면 Enter): " HIKERAPI_KEY; echo
[ -n "$ANTHROPIC_API_KEY" ] || fail "ANTHROPIC_API_KEY가 비어 있습니다."
[ -n "$YOUTUBE_API_KEY" ] || fail "YOUTUBE_API_KEY가 비어 있습니다."
SECRETS=(ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" YOUTUBE_API_KEY="$YOUTUBE_API_KEY")
if [ -n "$HIKERAPI_KEY" ]; then
  SECRETS+=(HIKERAPI_KEY="$HIKERAPI_KEY")
else
  printf "\033[33m%s\033[0m\n" "경고: HIKERAPI_KEY가 비어 있어 저장하지 않습니다. Instagram 분석만 CAPTION_FETCH_FAILED로 실패합니다."
fi
supabase secrets set --project-ref "$PROJECT_REF" "${SECRETS[@]}" >/dev/null
unset ANTHROPIC_API_KEY YOUTUBE_API_KEY HIKERAPI_KEY SECRETS
echo "저장 완료"

# 호출 제한용 IP 해시 키 (무작위 생성, 화면에 표시 안 함). 이미 있으면 그대로 둔다 (바꾸면 그날 카운터가 새로 시작)
if ! supabase secrets list --project-ref "$PROJECT_REF" 2>/dev/null | grep -q ANALYZE_IP_SALT; then
  supabase secrets set --project-ref "$PROJECT_REF" ANALYZE_IP_SALT="$(openssl rand -hex 32)" >/dev/null
  echo "ANALYZE_IP_SALT 생성·저장 완료"
fi

say "DB 마이그레이션 적용 (supabase/migrations/ — 캐시·호출 제한 테이블, 저장 테이블 posts·places·thumbnails 버킷)"
echo "DB 비밀번호를 물으면 프로젝트를 만들 때 정한 Database password를 입력하세요 (대시보드 → Project Settings → Database에서 재설정 가능)."
supabase db push

say "analyze 함수 배포"
supabase functions deploy analyze --project-ref "$PROJECT_REF" --no-verify-jwt

say "4/4 앱 환경 파일(app/.env) 작성"
SUPABASE_URL="https://${PROJECT_REF}.supabase.co"
echo "Publishable(또는 anon) 키는 대시보드 → Project Settings → API Keys 에 있습니다."
echo "앱에 들어가는 공개용 키입니다. service_role / secret 키는 절대 넣지 마세요."
read -r -p "Publishable 또는 anon 키: " PUBLIC_KEY
[ -n "$PUBLIC_KEY" ] || fail "키가 비어 있습니다."
case "$PUBLIC_KEY" in
  sb_secret_*) fail "secret 키입니다. publishable 키를 넣어주세요." ;;
esac
cat > app/.env <<EOF
EXPO_PUBLIC_SUPABASE_URL=${SUPABASE_URL}
EXPO_PUBLIC_SUPABASE_ANON_KEY=${PUBLIC_KEY}
EOF
echo "app/.env 작성 완료 (git에는 올라가지 않습니다)"

say "동작 확인"
curl -sS -X POST "${SUPABASE_URL}/functions/v1/analyze" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${PUBLIC_KEY}" \
  -H "apikey: ${PUBLIC_KEY}" \
  -d '{"url":"https://www.youtube.com/shorts/aaaaaaaaaaa"}' || true
echo
echo
echo "위에 JSON 응답(ok:true 또는 CAPTION_FETCH_FAILED 등)이 보이면 함수는 살아 있습니다."
echo "실시간 로그: Supabase 대시보드 → Edge Functions → analyze → Logs"
echo
echo "다음 단계: cd app && npm install && npx expo install --fix && npx expo prebuild && npx expo run:android (또는 run:ios)"
