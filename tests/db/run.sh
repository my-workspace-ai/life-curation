#!/usr/bin/env bash
# 빈 postgres:16에 전체 마이그레이션을 적용하고 서랍·투표 테스트를 실행한다. 이 스크립트가 만든 컨테이너만 지운다.
set -euo pipefail
cd "$(dirname "$0")/../.."
name="prompt-poll-db-$$"
docker run -d --name "$name" -e POSTGRES_PASSWORD=test postgres:16 >/dev/null
trap 'docker rm -f "$name" >/dev/null' EXIT
for _ in $(seq 1 60); do docker exec "$name" psql -h 127.0.0.1 -U postgres -c 'select 1' >/dev/null 2>&1 && break; sleep 0.5; done
run() { docker exec -i "$name" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q -t; }
run < tests/db/supabase_stub.sql
for f in supabase/migrations/*.sql; do run < "$f" >/dev/null || { echo "실패: $f"; exit 1; }; done
run < tests/db/drawer.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/polls.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/poll_course.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/plan_date.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/plan_shares.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/vote_shares.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/plan_lifecycle.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/plan_links.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/saved_mark_connect.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/feedback.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/parking_lots.sql | grep -v '^ *t\{0,1\} *$' | tail -3
