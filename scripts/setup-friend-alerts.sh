#!/usr/bin/env bash
# 저녁 알림 시크릿을 등록한다. Expo 토큰만 붙여 넣으면 되고 값은 출력하지 않는다.
# 다시 실행하면 함수 시크릿과 Vault의 값을 함께 새로 바꾼다.
set -euo pipefail
umask 077
REF=txxxapjwlakspgzydgtl
SB="${SUPABASE_BIN:-/opt/homebrew/bin/supabase}"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
trap 'exit 130' INT TERM

# CLI 로그에는 값이 들어갈 수 있어 오류 코드만 출력한다
fail() {
  echo "$1" >&2
  grep -oE '"code":"[A-Za-z]{1,60}"' "$WORK/log" | head -1 >&2 || true
  exit 1
}

printf 'Expo 액세스 토큰을 붙여 넣고 Enter (화면에 보이지 않아요): '
IFS= read -rs EXPO_TOKEN
printf '\n'
if ! [[ "$EXPO_TOKEN" =~ ^[A-Za-z0-9._-]{20,}$ ]]; then
  echo '토큰 형식이 아니에요. 등록하지 않았어요.' >&2
  exit 1
fi
SECRET=$(openssl rand -hex 32)

printf 'FRIEND_ALERT_SECRET=%s\nEXPO_ACCESS_TOKEN=%s\n' "$SECRET" "$EXPO_TOKEN" >"$WORK/secrets.env"
cat >"$WORK/vault.sql" <<SQL
do \$do\$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'friend_alert_secret';
  if v_id is null then
    perform vault.create_secret('$SECRET', 'friend_alert_secret');
  else
    perform vault.update_secret(v_id, '$SECRET');
  end if;
end
\$do\$;
SQL

# db query는 연결된 프로젝트에 실행하므로 임시 폴더를 운영 프로젝트에 연결한다
mkdir -p "$WORK/p/supabase/.temp"
printf '%s' "$REF" >"$WORK/p/supabase/.temp/project-ref"
cd "$WORK/p"
"$SB" secrets set --project-ref "$REF" --env-file "$WORK/secrets.env" --yes </dev/null >"$WORK/log" 2>&1 \
  || fail '함수 시크릿 등록에 실패했어요.'
"$SB" db query --linked --yes -f "$WORK/vault.sql" </dev/null >"$WORK/log" 2>&1 \
  || fail 'Vault 등록에 실패했어요. 이 스크립트를 다시 실행해 주세요.'
echo '등록을 마쳤어요.'
