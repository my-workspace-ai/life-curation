#!/usr/bin/env bash
# run.sh concurrency가 sql 함수를 정의한 뒤 읽는다.
q() { sql -At -c "set client_min_messages = error" -c "$1" 2>&1 | tail -1; }
tmp=$(mktemp -d)
for n in 1 2 3 4; do sql -c "select t.member($n)" >/dev/null; done
for k in $(seq 1 10); do sql -c "select t.save(1, '가게$k', 37.5 + $k * 0.01, 127)" -c "select t.save(2, '가게$k', 37.5 + $k * 0.01, 127)" >/dev/null; done
login() { echo "select t.login($1);"; }
for round in 1 2 3 4 5; do
  sql -c "delete from public.friend_invites" -c "delete from public.friend_pairs" -c "delete from public.friend_blocks" -c "select t.login(1)" -c "select public.friend_set_profile('가', false)" >/dev/null
  inv=$(q "$(login 1) select (public.friend_create_invite())::text")
  id=$(echo "$inv" | sed 's/.*"id": "\([^"]*\)".*/\1/'); code=$(echo "$inv" | sed 's/.*"code": "\([^"]*\)".*/\1/')
  # 1. 같은 코드를 세 명이 동시에 수락하면 한 명만 된다
  for n in 2 3 4; do q "$(login $n) select public.friend_accept_invite('$code', '나')::text" >"$tmp/a$n" & done; wait
  [ "$(grep -l check_code "$tmp"/a* | wc -l | tr -d ' ')" = 1 ] || { echo "동시 수락이 한 명이 아님"; cat "$tmp"/a*; exit 1; }
  # 2. 동시 확정 네 번과 양쪽의 동시 조회: 연결 하나, 첫 공개 10곳
  sql -c "update public.friend_invites set acceptor_id = t.uid(2) where id = '$id'" -c "select t.login(2)" -c "select public.friend_set_profile('나', false)" >/dev/null
  check=$(q "select check_code from public.friend_invites where id = '$id'")
  for n in 1 2 3 4; do q "$(login 1) select public.friend_confirm_invite('$id', '$check')::text" >"$tmp/c$n" & q "$(login 2) select public.friend_state()::text" >/dev/null & done; wait
  [ "$(grep -l connected "$tmp"/c* | wc -l | tr -d ' ')" = 1 ] || { echo "동시 확정이 한 번이 아님"; cat "$tmp"/c*; exit 1; }
  [ "$(q "select count(*) from public.friend_matches")" = 10 ] || { echo "첫 공개 수가 다름"; exit 1; }
  # 3. 다음 주를 동시에 열어도 비교는 한 번
  sql -c "delete from public.friend_matches" -c "update public.friend_pairs set last_batch_week = last_batch_week - 7" >/dev/null
  pid=$(q "select id from public.friend_pairs")
  for n in 1 2 1 2 1 2; do q "$(login $n) select public.friend_overlaps('$pid')::text" >"$tmp/s$n" & done; wait
  [ "$(q "select count(*) from public.friend_matches")" = 5 ] || { echo "동시 조회로 상한을 넘음"; exit 1; }
  # 4. 확정과 차단이 엇갈려도 차단한 상대와 연결이 남지 않는다
  sql -c "delete from public.friend_invites" -c "delete from public.friend_pairs" >/dev/null
  inv=$(q "$(login 1) select (public.friend_create_invite())::text")
  id=$(echo "$inv" | sed 's/.*"id": "\([^"]*\)".*/\1/'); code=$(echo "$inv" | sed 's/.*"code": "\([^"]*\)".*/\1/')
  q "$(login 2) select public.friend_accept_invite('$code', '나')::text" >/dev/null
  check=$(q "select check_code from public.friend_invites where id = '$id'")
  q "$(login 1) select public.friend_confirm_invite('$id', '$check')::text" >"$tmp/x1" &
  q "$(login 2) select public.friend_block(null, '$id')::text" >"$tmp/x2" &
  wait
  if grep -q deadlock "$tmp"/*; then echo "교착"; exit 1; fi
  blocked=$(q "select count(*) from public.friend_blocks"); active=$(q "select count(*) from public.friend_pairs where active")
  [ "$blocked" = 0 ] || [ "$active" = 0 ] || { echo "차단했는데 연결이 남음"; exit 1; }
  echo "ok 동시성 ${round}회차 (차단 $blocked, 연결 $active)"
done
# 5. 비교 중 장소 삭제와 계정 삭제: 오류와 교착이 없다
sql >/dev/null <<'X'
delete from public.friend_invites; delete from public.friend_pairs; delete from public.friend_blocks;
insert into auth.users (id, created_at) select t.uid(n), now() - interval '90 days' from generate_series(50, 61) n on conflict do nothing;
insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(50, 61) n;
insert into public.posts (user_id, post_key, source_url, source_platform, caption, created_at)
select t.uid(n), 'youtube:b' || g, 'https://youtu.be/x', 'youtube', 'c', now() - interval '30 days' from generate_series(50, 61) n, generate_series(1, 1000) g;
insert into public.places (post_id, user_id, position, place_name, lat, lng, naver_map_url, kakao_map_url, created_at)
select p.id, p.user_id, 0, '밥집' || p.post_key, 37.5 + substr(p.post_key, 10)::integer * 0.0005, 127, 'n', 'k', p.created_at from public.posts p where p.post_key like 'youtube:b%';
insert into public.friend_place_evidence select distinct public.friend_evidence_hash(po.post_key, pl.place_name, pl.address, pl.lat, pl.lng) from public.places pl join public.posts po on po.id = pl.post_id where po.post_key like 'youtube:b%' on conflict do nothing;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) select t.uid(50), t.uid(n), now(), now() from generate_series(51, 60) n;
analyze;
X
for k in 1 2 3; do
  pid=$(q "select id from public.friend_pairs where user_b = t.uid($((50 + k)))")
  q "$(login 50) select public.friend_overlaps('$pid')::text" >"$tmp/r1" &
  q "delete from public.posts where id in (select id from public.posts where user_id = t.uid($((50 + k))) limit 300)" >"$tmp/r2" &
  q "$(login $((50 + k))) select public.friend_overlaps('$pid')::text" >"$tmp/r3" &
  q "delete from auth.users where id = t.uid($((50 + k)))" >"$tmp/r4" &
  wait
  if grep -q 'deadlock\|23503\|foreign key' "$tmp"/r*; then echo "비교 중 삭제 실패"; cat "$tmp"/r* | cut -c1-200; exit 1; fi
done
echo "ok 비교 중 장소·계정 삭제"
# 6. 성능: 회원마다 1,000곳, 양쪽이 1,000곳을 숨겨도 제한 시간(8초) 안
sql -c "insert into public.friend_hidden_places (user_id, key, lat, lng) select distinct pl.user_id, k, pl.lat, pl.lng from public.places pl cross join lateral unnest(public.friend_hide_keys(pl.place_name)) k where pl.user_id in (t.uid(50), t.uid(60)) and pl.position = 0 and right(pl.place_name, 1) <> '7'" >/dev/null
pid=$(q "select id from public.friend_pairs where user_b = t.uid(60)")
for what in "public.friend_overlaps('$pid')" "public.friend_overlaps('$pid')" "public.friend_state()" "public.friend_candidates()"; do
  t0=$(date +%s); out=$(sql -At -c "set statement_timeout = '8s'" -c "$(login 50)" -c "select length($what::text)" 2>&1 | tail -1); t1=$(date +%s)
  case "$out" in *ERROR*) echo "시간 초과: $what $out"; exit 1 ;; esac
  echo "ok $what $((t1 - t0))초 이하"
done
rm -r "$tmp"
