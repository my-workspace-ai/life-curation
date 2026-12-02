#!/usr/bin/env bash
# 로컬 확인 환경: postgres:16 + 전체 마이그레이션 + PostgREST + 투표 웹·polls 함수. 종료하면(Ctrl+C) 이 스크립트가 만든 컨테이너와 네트워크만 지운다.
set -euo pipefail
cd "$(dirname "$0")/../.."
id="prompt-poll-dev-$$"
docker network create "$id" >/dev/null
cleanup() { docker rm -f "$id-db" "$id-rest" >/dev/null 2>&1 || true; docker network rm "$id" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM
docker run -d --name "$id-db" --network "$id" -e POSTGRES_PASSWORD=test postgres:16 >/dev/null
for _ in $(seq 1 60); do docker exec "$id-db" psql -h 127.0.0.1 -U postgres -c 'select 1' >/dev/null 2>&1 && break; sleep 0.5; done
run() { docker exec -i "$id-db" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q; }
run < tests/db/supabase_stub.sql
for f in supabase/migrations/*.sql; do run < "$f" >/dev/null; done
run < tests/db/dev_seed.sql
docker run -d --name "$id-rest" --network "$id" -p 127.0.0.1:3999:3000 -e PGRST_DB_URI="postgres://postgres:test@$id-db:5432/postgres" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET=local-dev-secret-local-dev-secret-32 postgrest/postgrest >/dev/null
node --experimental-strip-types --no-warnings tests/db/dev-server.mjs
