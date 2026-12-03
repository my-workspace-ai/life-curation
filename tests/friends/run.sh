#!/usr/bin/env bash
# 친구 연결과 둘 다 찜한 곳을 빈 postgres:16에서 검사한다 (전체 마이그레이션 적용). 만든 컨테이너만 지운다.
#   tests/friends/run.sh              공격 시나리오
#   tests/friends/run.sh concurrency  동시 수락, 동시 확정, 확정과 차단 경합
#   tests/friends/run.sh estimate     합성 데이터로 같은 가게 판정 비율 추정
#   tests/friends/run.sh probe        120곳을 저장해 상대의 60곳을 알아내는 속도
set -euo pipefail
cd "$(dirname "$0")/../.."
mode="${1:-test}"
case "$mode" in test|concurrency|estimate|probe) ;; *) echo "사용법: $0 [test|concurrency|estimate|probe]" >&2; exit 2 ;; esac
cid=$(docker run -d --name "lc-friends-$$-$RANDOM" -e POSTGRES_PASSWORD=test postgres:16)
trap 'docker rm -f "$cid" >/dev/null' EXIT
for _ in $(seq 60); do docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres && break; sleep 1; done
sql() { docker exec -i -e PGPASSWORD=test "$cid" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
sql < tests/friends/stubs.sql
for f in supabase/migrations/*.sql; do { echo "set client_min_messages = warning;"; cat "$f"; } | sql --single-transaction || { echo "마이그레이션 실패: $f" >&2; exit 1; }; done
sql < tests/friends/helpers.sql
case "$mode" in
  test) { sql < tests/friends/attacks.sql && sql < tests/friends/direct.sql && sql < tests/friends/invite-places.sql && sql < tests/friends/alert-helpers.sql && sql < tests/friends/alerts.sql; } 2>&1 | sed 's/^.*NOTICE:  //' | grep -v '^ *$' ;;
  concurrency) . tests/friends/concurrency.sh ;;
  estimate) sql < tests/friends/estimate.sql ;;
  probe) { sql < tests/friends/alert-helpers.sql && sql < tests/friends/probe.sql; } 2>&1 | sed 's/^.*NOTICE:  //' | grep -v '^ *$' ;;
esac
