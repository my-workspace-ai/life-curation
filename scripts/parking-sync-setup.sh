#!/usr/bin/env bash
# 주차장 요금 표 준비 (docs/setup.md 6-7 의 3·5번을 한 번에 실행한다).
# 공공데이터 Decoding 키는 화면에 보이지 않게 입력받고, 들여오기 전용 시크릿은 새로 만든다.
# 시크릿은 다음 달 다시 들여올 때 쓰도록 ~/.config/life-curation/parking_sync_secret 에 남긴다(권한 600).
set -euo pipefail

REF=txxxapjwlakspgzydgtl
URL="https://${REF}.supabase.co/functions/v1/parking-sync"
CONF="$HOME/.config/life-curation"
SECRET_FILE="$CONF/parking_sync_secret"

mkdir -p "$CONF" && chmod 700 "$CONF"

if [ "${1:-}" != "--import-only" ]; then
  printf '공공데이터 Decoding 키를 붙여 넣고 Enter (화면에 보이지 않아요): '
  read -rs KEY; echo
  [ -n "$KEY" ] || { echo '키가 비어 있어요.'; exit 1; }
  SECRET=$(openssl rand -hex 32)
  ENV_FILE=$(mktemp); chmod 600 "$ENV_FILE"
  trap 'rm -f "$ENV_FILE"' EXIT
  printf 'DATA_GO_KR_KEY=%s\nPARKING_SYNC_SECRET=%s\n' "$KEY" "$SECRET" > "$ENV_FILE"
  supabase secrets set --project-ref "$REF" --env-file "$ENV_FILE" --yes </dev/null
  rm -f "$ENV_FILE"; unset KEY
  ( umask 077; printf '%s' "$SECRET" > "$SECRET_FILE" )
  echo '시크릿을 등록했어요. 반영까지 잠시 기다린 뒤 들여오기를 시작해요.'
  sleep 15
fi

SECRET=$(cat "$SECRET_FILE")
page=1; started=""
while [ "$page" != "null" ]; do
  body=$(jq -nc --argjson p "$page" --arg s "$started" '{page: $p} + (if $s == "" then {} else {started_at: $s} end)')
  res=$(curl -sS -X POST "$URL" -H "content-type: application/json" -H "x-parking-sync-secret: $SECRET" -d "$body" -w '\n%{http_code}')
  code=$(echo "$res" | tail -1); json=$(echo "$res" | sed '$d')
  echo "[$code] $json"
  if [ "$code" != "200" ] || [ "$(echo "$json" | jq -r '.ok')" != "true" ]; then
    echo '들여오기가 멈췄어요. 키가 아직 동작하지 않으면 1~2시간 뒤 "--import-only" 로 다시 실행하세요.'
    exit 1
  fi
  [ -n "$started" ] || started=$(echo "$json" | jq -r '.started_at // empty')
  page=$(echo "$json" | jq -r '.next_page')
done
echo '들여오기를 마쳤어요.'
