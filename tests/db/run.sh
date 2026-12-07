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
run < tests/db/naver_list.sql | grep -v '^ *t\{0,1\} *$' | tail -3
run < tests/db/naver_list_guard.sql | grep -v '^ *t\{0,1\} *$' | tail -3

# 같은 리스트를 동시에 두 번 가져와도 행이 겹치지 않는다: 첫 가져오기가 끝나기 전에 두 번째를 시작한다
race_user='00000000-0000-0000-0000-0000000000c1'
race_share='cccccccccccccccccccccccccccccccc'
race_added="public.import_naver_list('$race_share', '리스트', 'https://map.naver.com/p/favorite/myPlace/folder/$race_share',
  (select jsonb_agg(jsonb_build_object('sid', (500 + i)::text, 'place_name', '동시' || i, 'lat', 37.0 + i * 0.002, 'lng', 127.0,
                                       'kakao_map_url', 'https://map.kakao.com/link/map/x') order by i) from generate_series(1, 50) i)) ->> 'added'"
race_login="select set_config('request.jwt.claim.sub', '$race_user', true); set local role authenticated;"
echo "insert into auth.users (id) values ('$race_user');" | run >/dev/null
echo "begin; $race_login select $race_added; select pg_sleep(1.5); commit;" | run >/dev/null &
first=$!
sleep 0.5
# 두 번째는 첫 번째가 끝날 때까지 기다렸다가 새로 넣을 곳이 없어야 한다
second=$(echo "begin; $race_login select 'added=' || ($race_added); commit;" | run | grep -o 'added=[0-9]*')
wait "$first"
counts=$(echo "select 'rows=' || (select count(*) from public.places where user_id = '$race_user') || '/' || (select count(*) from public.posts where user_id = '$race_user');
  delete from auth.users where id = '$race_user';" | run | grep -o 'rows=[0-9/]*')
if [ "$second" = "added=0" ] && [ "$counts" = "rows=50/1" ]; then echo " 동시 가져오기 통과"; else echo "동시 가져오기 실패: $second $counts"; exit 1; fi
