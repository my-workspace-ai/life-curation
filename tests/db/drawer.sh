#!/usr/bin/env bash
# 빈 postgres:16에 전체 마이그레이션을 적용하고 서랍·투표 테스트를 실행한다. 이 스크립트가 만든 컨테이너만 지운다.
# 서랍 마이그레이션(210000)보다 투표 마이그레이션(200000)을 먼저 적용한다. 이 브랜치에 투표 파일이 없으면 POLLS_REF 의 커밋에서 읽는다 (복사하지 않는다).
#   tests/db/drawer.sh          투표 없는 적용 거절과 서랍·투표 테스트
#   tests/db/drawer.sh --load   교착 부하(20초)까지
set -euo pipefail
cd "$(dirname "$0")/../.."
POLLS_REF="${POLLS_REF:-claude/prompt-poll-207fa9}"
POLLS=supabase/migrations/20261202200000_prompt_polls.sql
DRAWER=supabase/migrations/20261202210000_bookmark_drawer.sql
src() { if [ -f "$1" ]; then cat "$1"; else git show "$POLLS_REF:$1"; fi; }
src "$POLLS" >/dev/null || { echo "투표 마이그레이션이 없다. POLLS_REF 를 투표 커밋으로 지정한다"; exit 1; }

name="${DB_NAME_PREFIX:-drawer-db}-$$"
docker run -d --name "$name" -e POSTGRES_PASSWORD=test postgres:16 >/dev/null
work="$(mktemp -d)"
trap 'docker rm -f "$name" >/dev/null; rm -r "$work"' EXIT
for _ in $(seq 1 60); do docker exec "$name" psql -h 127.0.0.1 -U postgres -c 'select 1' >/dev/null 2>&1 && break; sleep 0.5; done
run() { docker exec -i "$name" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q -t; }

src tests/db/supabase_stub.sql | run
for f in supabase/migrations/*.sql; do
  case "$f" in "$POLLS" | "$DRAWER") continue ;; esac
  [[ "$f" > "$DRAWER" ]] && continue
  run < "$f" >/dev/null || { echo "실패: $f"; exit 1; }
done
# 투표 없이 적용하면 실패하고 아무것도 남기지 않는다
if { echo 'begin;'; cat "$DRAWER"; echo 'commit;'; } | run >/dev/null 2>&1; then echo "실패: 투표 없이 서랍이 적용됨"; exit 1; fi
src "$POLLS" | run >/dev/null
run < "$DRAWER" >/dev/null
for f in supabase/migrations/*.sql; do
  [[ "$f" > "$DRAWER" ]] || continue
  run < "$f" >/dev/null || { echo "실패: $f"; exit 1; }
done

run < tests/db/drawer.sql 2>"$work/drawer.log" | grep 'drawer ok' || { grep -E 'ERROR|FAIL' "$work/drawer.log"; exit 1; }
src tests/db/polls.sql | run 2>"$work/polls.log" | grep 'polls.sql OK' || { grep -E 'ERROR|FAIL' "$work/polls.log"; exit 1; }
[ "${1:-}" = --load ] || exit 0

# 교착 부하: 같은 회원의 장소를 여러 연결이 동시에 바꾼다
run < tests/db/drawer_load.sql >/dev/null
docker exec "$name" psql -h 127.0.0.1 -U postgres -qc "alter system set deadlock_timeout = '100ms'" -c 'select pg_reload_conf()' >/dev/null
for p in $(docker exec "$name" psql -h 127.0.0.1 -U postgres -qtAc "select proname from pg_proc where proname like 'load\_%' order by 1"); do
  echo "call public.$p();" > "$work/$p.sql"
  docker cp -q "$work/$p.sql" "$name:/tmp/$p.sql"
  docker exec "$name" pgbench -h 127.0.0.1 -U postgres -n -c 2 -T 20 -f "/tmp/$p.sql" postgres >"$work/$p.out" 2>&1 &
done
wait
for f in "$work"/load_*.out; do echo "$(basename "$f" .out): $(grep 'actually processed' "$f" || tail -1 "$f")"; done
count() { docker logs "$name" 2>&1 | grep -c "$1" || true; }
docker logs "$name" 2>&1 | grep 'ERROR: ' | sed 's/.*ERROR: */오류 /' | grep -v '^오류 relation' | sort | uniq -c | tail -8
docker logs "$name" 2>&1 | grep -A14 -m2 'deadlock detected' || true
echo "교착 $(count 'ERROR:  deadlock detected')건"
[ "$(count 'ERROR:  deadlock detected')" = 0 ]
