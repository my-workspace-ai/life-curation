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
  pid=$(q "select id from public.friend_pairs")
  for n in 1 2 1 2; do q "$(login $n) select public.friend_overlaps('$pid')::text" >/dev/null & done; wait
  q "$(login 1) select public.friend_overlaps('$pid')::text" >/dev/null
  [ "$(q "select count(*) from public.friend_matches")" = 10 ] || { echo "첫 공개 수가 다름"; exit 1; }
  # 3. 다음 주를 동시에 열어도 비교는 한 번
  sql -c "delete from public.friend_matches" -c "update public.friend_pairs set last_batch_week = last_batch_week - 7" -c "update public.friend_reveals set week = week - 7" >/dev/null
  pid=$(q "select id from public.friend_pairs")
  for n in 1 2 1 2 1 2; do q "$(login $n) select public.friend_overlaps('$pid')::text" >"$tmp/s$n" & done; wait
  [ "$(q "select count(*) from public.friend_matches")" = 2 ] || { echo "동시 조회로 상한을 넘음"; exit 1; }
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
# 4-1. 바로 연결: 동시 수락, 두 번 누르기, 빌드 8 수락과 섞인 수락, 서로 초대, 10명 상한, 차단·취소·탈퇴 경합
field() { echo "$1" | sed "s/.*\"$2\": \"\([^\"]*\)\".*/\1/"; }
direct() { q "$(login "$1") select (public.friend_create_direct_invite())::text"; }
# 오류의 종류(교착 등)가 남도록 마지막 줄만 자르지 않는다
qa() { sql -At -c "set client_min_messages = error" -c "$1" 2>&1 | grep -v '^CONTEXT' || true; }
join() { qa "$(login "$1") select public.friend_join_invite('$2', '나')::text"; }
clean() { if grep -q 'deadlock\|duplicate\|23503\|foreign key' "$tmp"/d* 2>/dev/null; then echo "바로 연결 교착 또는 키 오류"; cat "$tmp"/d*; exit 1; fi; }
fresh() { clean; sql -c "delete from public.friend_invites where true" -c "delete from public.friend_pairs where true" -c "delete from public.friend_blocks where true" >/dev/null; rm -f "$tmp/d1" "$tmp/d2" "$tmp/d3" "$tmp/d4" "$tmp/d5" "$tmp/d6"; }
for n in 1 2 3 4 5; do sql -c "select t.member($n)" -c "select t.login($n)" -c "select public.friend_set_profile('가', false)" >/dev/null; done
for round in 1 2 3 4 5; do
  fresh; code=$(field "$(direct 1)" code)
  for k in 1 2 3 4 5 6; do join $((2 + k % 3)) "$code" >"$tmp/d$k" & done; wait
  [ "$(q "select count(*) from public.friend_pairs where active and unseen_by = t.uid(1)")" = 1 ] || { echo "바로 연결: 동시 수락이 한 명이 아님"; cat "$tmp"/d*; exit 1; }
  # 먼저 온 한 명은 두 번 눌러도 두 응답 모두 연결, 나머지는 모두 NOT_FOUND
  [ "$(cat "$tmp"/d* | grep -c connected)" = 2 ] && [ "$(cat "$tmp"/d* | grep -c NOT_FOUND)" = 4 ] || { echo "바로 연결: 응답이 다름"; cat "$tmp"/d*; exit 1; }
  # 새 앱의 수락과 빌드 8의 수락이 같은 초대에 동시에 온다
  fresh; code=$(field "$(direct 1)" code)
  join 2 "$code" >"$tmp/d1" & qa "$(login 3) select public.friend_accept_invite('$code', '다')::text" >"$tmp/d2" & qa "$(login 2) select public.friend_accept_invite('$code', '다')::text" >"$tmp/d3" & wait
  [ "$(q "select (select count(*) from public.friend_pairs where active) + (select count(*) from public.friend_invites where status = 'accepted')")" = 1 ] || { echo "섞인 수락이 한 명이 아님"; cat "$tmp"/d*; exit 1; }
  if grep -q 'deadlock\|duplicate' "$tmp"/d*; then echo "바로 연결 교착"; cat "$tmp"/d*; exit 1; fi
  # 서로 초대하고 동시에 수락
  fresh; a=$(field "$(direct 1)" code); b=$(field "$(direct 2)" code)
  join 2 "$a" >"$tmp/d1" & join 1 "$b" >"$tmp/d2" & wait
  [ "$(cat "$tmp"/d1 "$tmp"/d2 | grep -c connected)" = 1 ] && grep -q ALREADY_FRIENDS "$tmp"/d1 "$tmp"/d2 || { echo "서로 초대"; cat "$tmp"/d*; exit 1; }
  # 초대한 사람이 9명일 때 세 초대를 동시에 수락
  fresh
  sql -c "insert into auth.users (id, created_at) select t.uid(n), now() from generate_series(20, 28) n on conflict do nothing" -c "insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(20, 28) n on conflict do nothing" \
    -c "insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) select t.uid(1), t.uid(n), now(), now() from generate_series(20, 28) n" >/dev/null
  a=$(field "$(direct 1)" code); b=$(field "$(direct 1)" code); c=$(field "$(direct 1)" code)
  join 2 "$a" >"$tmp/d1" & join 3 "$b" >"$tmp/d2" & join 4 "$c" >"$tmp/d3" & wait
  [ "$(q "select public.friend_count(t.uid(1))")" = 10 ] || { echo "동시 수락으로 10명을 넘음"; cat "$tmp"/d*; exit 1; }
  # 수락한 사람이 9명일 때 세 사람의 초대를 동시에 수락
  fresh
  sql -c "insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) select t.uid(5), t.uid(n), now(), now() from generate_series(20, 28) n" >/dev/null
  a=$(field "$(direct 1)" code); b=$(field "$(direct 2)" code); c=$(field "$(direct 3)" code)
  join 5 "$a" >"$tmp/d1" & join 5 "$b" >"$tmp/d2" & join 5 "$c" >"$tmp/d3" & wait
  [ "$(q "select public.friend_count(t.uid(5))")" = 10 ] || { echo "한 사람의 동시 수락으로 10명을 넘음"; cat "$tmp"/d*; exit 1; }
  # 지난 연결의 차단과 수락
  fresh; code=$(field "$(direct 1)" code); join 2 "$code" >/dev/null; pid=$(q "select id from public.friend_pairs"); q "$(login 1) select public.friend_disconnect('$pid')" >/dev/null
  code=$(field "$(direct 1)" code)
  join 2 "$code" >"$tmp/d1" & qa "$(login 1) select public.friend_block('$pid', null)" >"$tmp/d2" & qa "$(login 2) select public.friend_block('$pid', null)" >"$tmp/d3" & wait
  [ "$(q "select count(*) from public.friend_blocks")" = 2 ] && [ "$(q "select count(*) from public.friend_pairs where active or unseen_by is not null")" = 0 ] || { echo "차단했는데 바로 연결이 남음"; cat "$tmp"/d*; exit 1; }
  # 취소와 수락, 확인과 끊기
  fresh; inv=$(direct 1); code=$(field "$inv" code); id=$(field "$inv" id)
  join 2 "$code" >"$tmp/d1" & qa "$(login 1) select public.friend_cancel_invite('$id')" >"$tmp/d2" & wait
  [ "$(cat "$tmp"/d1 | grep -c connected)" = "$(q "select count(*) from public.friend_pairs where active")" ] || { echo "취소와 수락이 엇갈림"; cat "$tmp"/d*; exit 1; }
  pid=$(q "select coalesce((select id from public.friend_pairs limit 1), t.uid(0))")
  qa "$(login 1) select public.friend_ack_friends(array['$pid'::uuid])" >"$tmp/d3" & qa "$(login 2) select public.friend_disconnect('$pid')" >"$tmp/d4" & wait
  # 초대한 사람·수락한 사람의 탈퇴와 수락
  for who in 1 2; do
    fresh; code=$(field "$(direct 1)" code)
    join 2 "$code" >"$tmp/d1" & qa "delete from auth.users where id = t.uid($who)" >"$tmp/d2" & wait
    if grep -q 'deadlock\|23503\|foreign key' "$tmp"/d*; then echo "탈퇴와 수락 경합"; cat "$tmp"/d*; exit 1; fi
    [ "$(q "select count(*) from public.friend_pairs")" = 0 ] || { echo "탈퇴한 회원의 연결이 남음"; exit 1; }
    sql -c "select t.member($who)" -c "select t.login($who)" -c "select public.friend_set_profile('가', false)" >/dev/null
  done
done
clean
echo "ok 바로 연결 동시성 5회"
# 탈퇴 트랜잭션이 커밋되기 전에 기다리던 수락은 연결도 외래 키 오류도 남기지 않는다
for who in 1 2; do
  fresh; code=$(field "$(direct 1)" code)
  sql -At -c "begin" -c "delete from auth.users where id = t.uid($who)" -c "select pg_sleep(2)" -c "commit" >/dev/null 2>&1 &
  sleep 1; out=$(join 2 "$code"); wait
  case "$out" in *NOT_FOUND*|*'로그인 필요'*) ;; *) echo "탈퇴를 기다린 수락: $out"; exit 1 ;; esac
  sql -c "select t.member($who)" -c "select t.login($who)" -c "select public.friend_set_profile('가', false)" >/dev/null
done
echo "ok 탈퇴를 기다린 수락은 연결하지 않음"
fresh
# 4-2. 수락하면서 저장: 두 번 누르기, 서로 초대, 초대한 사람의 장소 삭제·수정·숨기기·탈퇴, 수락한 사람의 게시물 삭제와 경합
withp() { q "$(login "$1") select (public.friend_create_direct_invite(array(select (e ->> 'place_id')::uuid from jsonb_array_elements(public.friend_invite_candidates()) e limit 5)))::text"; }
joinp() { qa "$(login "$1") select public.friend_join_invite('$2', '나', array[0,1,2,3,4])::text"; }
ready() {
  fresh; sql -c "delete from auth.users where id in (t.uid(31), t.uid(32))" >/dev/null
  for n in 31 32; do sql -c "select t.member($n)" -c "select t.login($n)" -c "select public.friend_set_profile('가', false)" >/dev/null; done
  for k in 1 2 3 4 5; do sql -c "select t.save(31, '초대$k호집', 36.5 + $k * 0.01, 127)" -c "select t.save(32, '맞초대$k호집', 36.8 + $k * 0.01, 127)" >/dev/null; done
}
for round in 1 2 3 4 5; do
  ready; code=$(field "$(withp 31)" code)
  for k in 1 2 3 4; do joinp 32 "$code" >"$tmp/d$k" & done; wait
  [ "$(grep -l connected "$tmp"/d* | wc -l | tr -d ' ')" = 4 ] && [ "$(q "select count(*) || ' ' || count(distinct post_id) from public.places where user_id = t.uid(32) and place_name like '초대%'")" = "5 1" ] \
    && [ "$(q "select count(*) from public.friend_matches")" = 5 ] || { echo "저장하는 수락을 여러 번 누름"; cat "$tmp"/d*; exit 1; }
  ready; a=$(field "$(withp 31)" code); b=$(field "$(withp 32)" code)
  joinp 32 "$a" >"$tmp/d1" & joinp 31 "$b" >"$tmp/d2" & wait
  [ "$(cat "$tmp"/d1 "$tmp"/d2 | grep -c connected)" = 1 ] && [ "$(q "select count(*) from public.places p join public.posts o on o.id = p.post_id where o.source_platform = 'friend'")" = 5 ] || { echo "서로 초대하고 저장"; cat "$tmp"/d*; exit 1; }
  ready; code=$(field "$(withp 31)" code)
  joinp 32 "$code" >"$tmp/d1" &
  qa "delete from public.posts where user_id = t.uid(31) and id in (select post_id from public.places where place_name in ('초대1호집', '초대2호집'))" >"$tmp/d2" &
  qa "update public.places set place_name = '고친집', origin = 'user' where user_id = t.uid(31) and place_name = '초대3호집'" >"$tmp/d3" &
  qa "$(login 31) select public.friend_set_place_excluded((select id from public.places where user_id = t.uid(31) and place_name = '초대4호집'), true)" >"$tmp/d4" &
  qa "$(login 32) delete from public.posts where user_id = t.uid(32)" >"$tmp/d5" & wait
  grep -q connected "$tmp/d1" || { echo "삭제와 저장하는 수락"; cat "$tmp"/d*; exit 1; }
  pid=$(q "select id from public.friend_pairs")
  [ "$(q "select count(*) from public.friend_visible_matches('$pid') v join public.places p on p.id in (v.place_a, v.place_b) and p.user_id = t.uid(31) and p.place_name <> '초대5호집'")" = 0 ] || { echo "지우거나 고치거나 숨긴 곳이 보임"; exit 1; }
  for who in 31 32; do
    ready; code=$(field "$(withp 31)" code)
    joinp 32 "$code" >"$tmp/d1" & qa "delete from auth.users where id = t.uid($who)" >"$tmp/d2" & q "select public.friend_public_invite('$code')::text" >/dev/null & wait; clean
    [ "$(q "select count(*) from public.friend_pairs")" = 0 ] && [ "$(q "select count(*) from public.places where user_id = t.uid($who)")" = 0 ] || { echo "탈퇴와 저장하는 수락"; cat "$tmp"/d*; exit 1; }
  done
done
# 초대한 사람의 장소가 잠겨 있으면 기다리지 않고 나머지를 저장한다
ready; code=$(field "$(withp 31)" code)
sql -At -c "begin" -c "delete from public.places where user_id = t.uid(31) and place_name = '초대1호집'" -c "select pg_sleep(3)" -c "rollback" >/dev/null 2>&1 &
sleep 1; t0=$(date +%s); joinp 32 "$code" >"$tmp/d1"; t1=$(date +%s)
[ $((t1 - t0)) -lt 2 ] && grep -q connected "$tmp/d1" && [ "$(q "select count(*) from public.places where user_id = t.uid(32) and place_name like '초대%'")" = 4 ] || { echo "잠긴 장소를 기다림"; cat "$tmp/d1"; exit 1; }
wait
fresh; sql -c "delete from auth.users where id in (t.uid(31), t.uid(32))" >/dev/null
echo "ok 수락하면서 저장 동시성 5회"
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
# 6. 성능: 회원마다 1,000곳, 양쪽이 1,000곳을 숨겨도 제한 시간(8초) 안.
# 기계의 부하에 흔들리지 않게 같은 판정 1,000번에 걸린 시간을 기준(한가할 때 0.4초)과 비교해 제한을 늘린다
now_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
budget() {
  local t0 t1; t0=$(now_ms)
  q "select count(*) from generate_series(1, 1000) g where public.friend_same_place('온량집', '서울 왕십리로 83', 37.5, 127, '온량집', '서울 왕십리로 83', 37.5 + g * 1e-9, 127)" >/dev/null; t1=$(now_ms)
  python3 -c "print(int($1 * max(1, ($t1 - $t0) / 400)))"
}
sql -c "insert into public.friend_hidden_places (user_id, key, lat, lng) select distinct pl.user_id, k, pl.lat, pl.lng from public.places pl cross join lateral unnest(public.friend_hide_keys(pl.place_name)) k where pl.user_id in (t.uid(50), t.uid(60)) and pl.position = 0 and right(pl.place_name, 1) <> '7'" >/dev/null
pid=$(q "select id from public.friend_pairs where user_b = t.uid(60)")
for what in "public.friend_overlaps('$pid')" "public.friend_overlaps('$pid')" "public.friend_state()" "public.friend_candidates()"; do
  ms=$(budget 8000); t0=$(date +%s); out=$(sql -At -c "set statement_timeout = $ms" -c "$(login 50)" -c "select length($what::text)" 2>&1 | tail -1); t1=$(date +%s)
  case "$out" in *ERROR*) echo "시간 초과: $what $out"; exit 1 ;; esac
  echo "ok $what $((t1 - t0))초 이하"
done
rm -r "$tmp"
# 7. 저장 비교: 같은 회원의 동시 호출, 친구끼리 엇갈린 동시 호출에서 하루 상한 3곳을 넘지 않고 교착이 없다
tmp=$(mktemp -d)
sql >/dev/null <<'X2'
delete from auth.users;
insert into auth.users (id, created_at) select t.uid(n), now() - interval '90 days' from generate_series(70, 74) n;
insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(70, 74) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at, last_batch_week)
select t.uid(a), t.uid(b), now(), now(), now() - interval '1 day', public.friend_week() from generate_series(70, 74) a, generate_series(70, 74) b where a < b;
X2
for n in 70 71 72 73 74; do for k in 1 2 3 4 5 6; do sql -c "select t.save($n, '동네집$k', 37.5 + $k * 0.01, 127, '1 hour')" >/dev/null; done; done
for round in 1 2 3; do
  for n in 70 71 72 73 74 74 73 72 71 70; do q "$(login $n) select public.friend_saved_overlaps(null)::text" >"$tmp/o$RANDOM$n" & done; wait
done
if grep -q 'ERROR\|deadlock' "$tmp"/*; then echo "저장 비교 오류"; cat "$tmp"/* | grep ERROR | head; exit 1; fi
# 하루 상한은 저장한 쪽만 센다 (받는 쪽 수가 응답에 드러나지 않게)
over=$(q "select count(*) from (select r.saver, count(distinct r.saver_place) n from public.friend_reveals r where r.kind = 'save' group by r.saver) x where n > 3")
made=$(q "select count(*) from public.friend_reveals where kind = 'save'")
[ "$over" = 0 ] && [ "$made" -gt 0 ] || { echo "하루 상한 초과 회원 $over, 열린 수 $made"; exit 1; }
echo "ok 동시 저장 비교 (열린 기록 $made, 상한 초과 0)"
# 8. 발송: 동시에 네 번 가져가도 기기마다 한 번. 비교 작업과 앱 조회가 엇갈려도 교착이 없다
sql >/dev/null <<'X3'
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $f$ select (((now() at time zone 'Asia/Seoul')::date + time '19:00:30' + case when extract(isodow from (now() at time zone 'Asia/Seoul')) = 4 then interval '1 hour' else interval '0' end) at time zone 'Asia/Seoul') $f$;
update public.friend_matches set shared_at = public.friend_evening_at(public.friend_today());
X3
sql -c "update public.friend_alert_health set prepared_at = public.friend_now()" >/dev/null
for n in 70 71 72 73 74; do q "$(login $n) select public.friend_register_push('ExponentPushToken[device${n}xxxxxxxx]', encode(sha256('$n'::bytea), 'hex'))" >/dev/null; done
for k in 1 2 3 4; do
  q "do \$\$ declare u uuid; begin loop u := public.friend_alert_prepare(); exit when u is null; perform public.friend_alert_compare(u); end loop; end \$\$" >"$tmp/p$k" &
  q "select public.friend_alert_claim(100)::text" >"$tmp/k$k" &
  q "$(login $((70 + k))) select public.friend_saved_overlaps(null)::text" >"$tmp/l$k" &
done; wait
# 비교가 모두 끝난 뒤의 동시 발송
for k in 5 6 7 8; do q "select public.friend_alert_claim(100)::text" >"$tmp/k$k" & done; wait
if grep -q 'ERROR\|deadlock' "$tmp"/p* "$tmp"/k* "$tmp"/l*; then echo "발송 동시 실행 오류"; cat "$tmp"/[pkl]* | grep ERROR | head; exit 1; fi
sent=$(cat "$tmp"/k* | grep -o 'ExponentPushToken\[[a-z0-9]*\]' | sort | uniq -c | awk '$1 > 1' | wc -l | tr -d ' ')
total=$(cat "$tmp"/k* | grep -o 'ExponentPushToken' | wc -l | tr -d ' ')
[ "$sent" = 0 ] && [ "$total" -gt 0 ] || { echo "중복 발송 $sent, 전체 $total"; exit 1; }
echo "ok 동시 발송 (기기 $total, 중복 0)"
# 9. 저장 비교 성능: 회원마다 1,000곳, 친구 10명, 새로 저장한 10곳
sql >/dev/null <<'X4'
insert into auth.users (id, created_at) select t.uid(n), now() from generate_series(80, 90) n;
insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(80, 90) n;
insert into public.posts (user_id, post_key, source_url, source_platform, caption, created_at)
select t.uid(n), 'youtube:b' || g, 'https://youtu.be/x', 'youtube', 'c', now() - case when n = 80 and g <= 10 then interval '1 hour' else interval '30 days' end from generate_series(80, 90) n, generate_series(1, 1000) g;
insert into public.places (post_id, user_id, position, place_name, lat, lng, naver_map_url, kakao_map_url, created_at)
select p.id, p.user_id, 0, '밥집' || p.post_key, 37.5 + substr(p.post_key, 10)::integer * 0.0005, 127, 'n', 'k', p.created_at from public.posts p where p.post_key ~ '^youtube:b[0-9]+$' and p.user_id between t.uid(80) and t.uid(90);
insert into public.friend_place_evidence select distinct public.friend_evidence_hash(po.post_key, pl.place_name, pl.address, pl.lat, pl.lng) from public.places pl join public.posts po on po.id = pl.post_id where pl.user_id between t.uid(80) and t.uid(90) on conflict do nothing;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) select t.uid(80), t.uid(n), now(), now(), now() - interval '1 day' from generate_series(81, 90) n;
analyze;
X4
t0=$(python3 -c 'import time;print(time.time())'); out=$(sql -At -c "set statement_timeout = $(budget 8000)" -c "$(login 80)" -c "select length(public.friend_saved_overlaps(null)::text)" 2>&1 | tail -1); t1=$(python3 -c 'import time;print(time.time())')
case "$out" in *ERROR*|*WARNING*) echo "저장 비교 시간 초과: $out"; exit 1 ;; esac
[ "$(q "select sum(compared) from public.friend_save_usage where user_id = t.uid(80)")" = 100 ] || { echo "비교 수가 다름"; exit 1; }
echo "ok 저장 비교 친구 10명 × 1,000곳 $(python3 -c "print(round($t1 - $t0, 1))")초"
rm -r "$tmp"
# 10. 느린 비교 공격: 친구 10명이 같은 곳에 이름이 긴 1,000곳씩. 저장한 회원이 반복해서 비교해도 친구의 숨기기·끊기·차단이 막히지 않고 다른 회원의 저녁 알림이 빠지지 않는다
tmp=$(mktemp -d)
sql >/dev/null <<'X5'
delete from auth.users;
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $f$ select coalesce(nullif(current_setting('t.now', true), '')::timestamptz, now()) $f$;
insert into auth.users (id, created_at) select t.uid(n), now() from generate_series(100, 132) n;
insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(100, 132) n;
create function t.heap(n integer, cnt integer, nm text, age interval) returns void language sql as $f$
  insert into public.posts (user_id, post_key, source_url, source_platform, caption) select t.uid(n), 'youtube:h' || nm || n || ':' || g, 'https://youtu.be/x', 'youtube', 'c' from generate_series(1, cnt) g;
  insert into public.places (post_id, user_id, position, place_name, address, lat, lng, naver_map_url, kakao_map_url, created_at)
  select p.id, p.user_id, 0, nm || split_part(p.post_key, ':', 3), '서울 성동구 왕십리로 83 ' || repeat('가', 100), 37.5 + split_part(p.post_key, ':', 3)::integer * 1e-7, 127, 'n', 'k', now() - age from public.posts p where p.user_id = t.uid(n) and p.post_key like 'youtube:h' || nm || n || ':%';
  insert into public.friend_place_evidence select distinct public.friend_evidence_hash(po.post_key, pl.place_name, pl.address, pl.lat, pl.lng) from public.places pl join public.posts po on po.id = pl.post_id where pl.user_id = t.uid(n) on conflict do nothing;
$f$;
select t.heap(n, 1000, repeat('가나다라마', 11), '40 days') from generate_series(101, 110) n;
select t.heap(100, 1000, repeat('가나다라마', 11), '40 days');
select t.heap(100, 15, repeat('가나다라마', 11) || '새', '1 hour');
-- 절반의 친구는 이름 키가 같은 곳을 상한만큼 저장해 판정까지 가게 한다
select t.heap(n, 15, repeat('가나다라마', 11) || '새', '40 days') from generate_series(101, 110) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) select t.uid(100), t.uid(n), now(), now(), now() - interval '1 day' from generate_series(101, 109) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) select t.uid(a), t.uid(a + 1), now(), now(), now() - interval '1 day' from unnest(array[111, 113, 115, 131]) a;
select t.heap(a, 1, '온량', '1 hour'), t.heap(a + 1, 1, '온량', '40 days') from unnest(array[111, 113, 115, 131]) a;
insert into public.friend_push_tokens (token, user_id, device_hash) select 'ExponentPushToken[victim' || n || 'xx]', t.uid(n), sha256(n::text::bytea) from unnest(array[112, 114, 116, 132]) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) values (t.uid(100), t.uid(120), now(), now(), now() - interval '1 day');
analyze;
X5
pid=$(q "select id from public.friend_pairs where user_b = t.uid(120)")
for k in 1 2 3; do sql -At -c "set statement_timeout = $(budget 8000)" -c "$(login 100)" $(for _ in 1 2 3; do printf -- '-c select(public.friend_saved_overlaps(null)); '; done) >"$tmp/a$k" 2>&1 & done
sleep 0.2
for what in "public.friend_set_profile('가', true)" "public.friend_disconnect('$pid')" "public.friend_block('$pid', null)"; do
  # 걸린 시간이 아니라 잠금을 기다린 시간으로 판정한다 (기계가 바빠도 같다)
  t0=$(now_ms); out=$(sql -At -c "set lock_timeout = '1s'" -c "$(login 120)" -c "select $what" 2>&1 | tail -1); t1=$(now_ms)
  case "$out" in *ERROR*) echo "공격 중 실패: $what $out"; exit 1 ;; esac
  echo "ok 공격 중 ${what%%(*} $((t1 - t0))ms"
done
wait
if grep -q ERROR "$tmp"/a*; then echo "공격자의 비교가 오류로 끝남"; cat "$tmp"/a* | grep ERROR | head -3; exit 1; fi
echo "ok 시도한 수 $(q "select attempts from public.friend_compare_attempts where user_id = t.uid(100)"), 비교한 수 $(q "select sum(compared) from public.friend_save_usage where user_id = t.uid(100)")"
# 중간에 시간 제한에 걸려도 시도한 수가 남는다
sql -c "delete from public.friend_compared" -c "delete from public.friend_save_usage" -c "delete from public.friend_compare_attempts" >/dev/null
out=$(sql -At -c "set statement_timeout = '60ms'" -c "$(login 100)" -c "select public.friend_saved_overlaps(null)" 2>&1 | tail -1)
tries=$(q "select coalesce(sum(attempts), 0) from public.friend_compare_attempts")
[ "$tries" -ge 10 ] || { echo "시간 제한에 걸린 시도가 남지 않음: $tries ($out)"; exit 1; }
echo "ok 시간 제한에 걸려도 시도한 수가 남는다 ($tries)"
# 저녁: 8초 제한에서 느린 회원이 먼저 나와도 다른 회원 네 명에게 모두 보낸다
sql -c "delete from public.friend_compared" -c "delete from public.friend_save_usage" >/dev/null
evening="select set_config('t.now', to_char((now() at time zone 'Asia/Seoul')::date + time '19:05' + case when extract(isodow from (now() at time zone 'Asia/Seoul')) = 4 then interval '1 hour' else interval '0' end, 'YYYY-MM-DD HH24:MI:SS') || '+09', false)"
sql -c "update public.places set created_at = ((now() at time zone 'Asia/Seoul')::date + time '12:00') at time zone 'Asia/Seoul' where created_at > now() - interval '2 hours'" >/dev/null
sql -c "update public.friend_pairs set connected_at = now() - interval '2 days'" >/dev/null
for limit in 8s 10s; do
  sql -c "delete from public.friend_alert_runs" -c "delete from public.friend_compared" -c "delete from public.friend_save_usage" -c "delete from public.friend_reveals" -c "delete from public.friend_matches" -c "delete from public.friend_alerts" >/dev/null
  # 느린 회원을 첫 번째로 만든다
  sql -At -c "$evening" -c "select public.friend_alert_prepare()" -c "update public.friend_alert_runs set state = 'pending', attempts = case when user_id = t.uid(100) then 0 else 1 end, started_at = null" >/dev/null
  n=0; for now in "$evening" "${evening/19:05/19:25}"; do while :; do   # 느린 회원은 실패로 끝나 20분 뒤 한 번 더 시도한다
    u=$(sql -At -c "$now" -c "select public.friend_alert_prepare()" | tail -1); [ -n "$u" ] || break; n=$((n + 1))
    [ "$n" != 1 ] || [ "$u" = "$(q "select t.uid(100)")" ] || { echo "느린 회원이 첫 번째가 아님"; exit 1; }
    t0=$(now_ms); out=$(sql -At -c "$now" -c "set statement_timeout = '$limit'" -c "select public.friend_alert_compare('$u')" 2>&1 | tail -1); t1=$(now_ms)
    case "$out" in *ERROR*) echo "저녁 비교 오류 $out"; exit 1 ;; esac
    [ "$n" != 1 ] || slow=$((t1 - t0))
  done; done
  sent=$(sql -At -c "${evening/19:05/19:25}" -c "select public.friend_alert_claim(100)::text" | tail -1 | { grep -o 'victim[0-9]*' || true; } | sort -u | wc -l | tr -d ' ')
  [ "$sent" = 4 ] || { echo "느린 회원 때문에 알림이 빠짐: $sent"; exit 1; }
  echo "ok 저녁 $limit 제한: 회원 $n명, 느린 회원 ${slow}ms, 알림 4명"
done
rm -r "$tmp"
# 10-1. 주 1회 비교 공격: 이미 비교한 100곳과 같은 가게를 900번, 이름이 길거나 NFKC로 늘어나는 이름, 같은 이름 키 1,000 대 1,000
tmp=$(mktemp -d)
batch_setup() { # 공격자 1 ↔ 피해자 2, 피해자 2 ↔ 친구 3 (먼저 연결)
  sql -o /dev/null <<'X6'
set client_min_messages = warning;
select t.reset();
drop function if exists t.heap(integer, integer, text, interval);
create or replace function t.heap2(n integer, cnt integer, nm text, step double precision, age interval, pre text) returns void language sql as $f$
  insert into public.posts (user_id, post_key, source_url, source_platform, caption) select t.uid(n), 'youtube:' || pre || n || ':' || g, 'https://youtu.be/x', 'youtube', 'c' from generate_series(1, cnt) g;
  insert into public.places (post_id, user_id, position, place_name, address, lat, lng, naver_map_url, kakao_map_url, created_at)
  select p.id, p.user_id, 0, replace(nm, '#', split_part(p.post_key, ':', 3)), '서울 성동구 왕십리로 83 ' || repeat('가', 100), 37.5 + split_part(p.post_key, ':', 3)::integer * step, 127, 'n', 'k', now() - age + split_part(p.post_key, ':', 3)::integer * interval '1 second' from public.posts p where p.user_id = t.uid(n) and p.post_key like 'youtube:' || pre || n || ':%';
  insert into public.friend_place_evidence select distinct public.friend_evidence_hash(po.post_key, pl.place_name, pl.address, pl.lat, pl.lng) from public.places pl join public.posts po on po.id = pl.post_id where pl.user_id = t.uid(n) on conflict do nothing;
$f$;
insert into auth.users (id, created_at) select t.uid(n), now() from generate_series(1, 4) n;
insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(1, 4) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at, last_batch_week)
select t.uid(a), t.uid(a + 1), now() - interval '30 days', now() - interval '30 days', now() - interval '30 days', public.friend_week() - 7 from unnest(array[1, 2]) a;
update public.friend_pairs set last_batch_week = public.friend_week() where user_b = t.uid(3);
X6
  case "$1" in
    C) body="select t.heap2(1, 100, repeat('가나다라마', 11) || '#', 1e-7, '45 days', 'a')"; more="select t.heap2(1, 900, repeat('가나다라마', 11) || '100', 1e-9, '40 days', 'b')" ;;
    N) body="select t.heap2(1, 100, repeat('㌀', 14) || '#', 1e-7, '45 days', 'a')"; more="select t.heap2(1, 900, repeat('㌀', 14) || '100', 1e-9, '40 days', 'b')" ;;
    S) body="select t.heap2(1, 1000, repeat('가나다라마', 11), 1e-9, '45 days', 'a'), t.heap2(2, 1000, repeat('가나다라마', 11), 1e-9, '45 days', 'a')"; more="select 1" ;;
    D) body="select t.heap2(1, 1000, repeat('가나다라마', 11) || '#', 1e-7, '45 days', 'a'), t.heap2(2, 1000, repeat('가나다라마', 11) || '나#', 1e-7, '45 days', 'a')"; more="select 1" ;;
  esac
  sql -o /dev/null -c "$body" -c "insert into public.friend_compared (pair_id, place_id, user_id) select f.id, p.id, p.user_id from public.friend_pairs f, public.places p where f.user_a = t.uid(1) and p.user_id in (f.user_a, f.user_b) and '$1' <> 'D'" -c "$more" \
    -c "select t.heap2(2, 1, '온량집', 0, '1 hour', 's'), t.heap2(3, 1, '온량집', 0, '40 days', 's')" \
    -c "insert into public.friend_push_tokens (token, user_id, device_hash) values ('ExponentPushToken[friend3xxxxxx]', t.uid(3), sha256('3'))" -c "analyze"
  pid=$(q "select id from public.friend_pairs where user_a = t.uid(1)")
}
for kind in C N S D; do
  batch_setup $kind
  [ $kind != D ] || sql -c "update public.friend_pairs set last_batch_week = null, requested_at = now() where user_a = t.uid(1)" >/dev/null
  # 시도 수는 기록되고 세 번 안에 이번 주가 끝난다. 잠금은 계산 동안 없다
  for k in 1 2 3; do
    t0=$(now_ms); out=$(sql -At -c "set statement_timeout = $(budget 8000)" -c "$(login 2)" -c "select jsonb_array_length(public.friend_overlaps('$pid') -> 'places')" 2>&1 | tail -1); t1=$(now_ms)
    case "$out" in *ERROR*) echo "주 1회 비교 $kind 실패: $out"; exit 1 ;; esac
    [ $k != 1 ] || first=$((t1 - t0))
  done
  [ "$(q "select last_batch_week = public.friend_week() from public.friend_pairs where id = '$pid'")" = t ] || { echo "주 1회 비교 $kind 가 같은 주에 계속 반복됨"; exit 1; }
  t0=$(now_ms); sql -At -c "$(login 2)" -c "select public.friend_overlaps('$pid')" >/dev/null; t1=$(now_ms)
  echo "ok 주 1회 비교 $kind: 처음 ${first}ms, 끝난 뒤 $((t1 - t0))ms, 시도 $(q "select batch_tries from public.friend_pairs where id = '$pid'")"
done
# 계산을 일부러 느리게 해도(숨김 확인마다 0.1초) 2초 남짓에 멈추고 끝난 곳까지 남긴다. 첫 비교는 처음부터 판정한 곳을 열고 1분 안에는 다시 계산하지 않는다
now_at() { printf "select set_config('t.now', '%s+09', false)" "$1"; }
look() { sql -At -c "set client_min_messages = error" -c "$(now_at "$1")" -c "$(login 1)" -c "select public.friend_overlaps('$pid')" 2>&1 | tail -1; }
progress() { q "select coalesce(last_batch_week::text, '-') || ' ' || batch_tries || ' ' || (select count(*) from public.friend_compared c where c.pair_id = f.id) || ' ' || (select count(*) from public.friend_matches m where m.pair_id = f.id) from public.friend_pairs f where f.id = '$pid'"; }
first_setup() {
  batch_setup D
  sql -o /dev/null -c "$(now_at '2026-12-02 10:00')" -c "delete from public.posts where user_id in (t.uid(1), t.uid(2))" -c "update public.friend_pairs set last_batch_week = null, requested_at = now() where user_a = t.uid(1)" \
    -c "select t.heap2(n, 100, '가게나라#호', 3e-3, '45 days', 'a') from unnest(array[1, 2]) n"
}
first_setup
hidden=$(sql -At -c "select pg_get_functiondef('public.friend_is_hidden(public.places)'::regprocedure)")
slow_hidden="create or replace function public.friend_is_hidden(p public.places) returns boolean language plpgsql stable security definer set search_path = '' as 'begin perform pg_sleep(0.1); return false; end'"
sql -c "$slow_hidden" >/dev/null
look '2026-12-02 10:00' >"$tmp/slow" & slow=$!
sleep 1
out=$(sql -At -c "set lock_timeout = '300ms'" -c "$(login 2)" -c "select public.friend_set_alert('$pid', true)" 2>&1 | tail -1)
case "$out" in *ERROR*) echo "계산하는 동안 연결이 잠김: $out"; exit 1 ;; esac
wait $slow
if grep -q ERROR "$tmp/slow"; then echo "느린 주 1회 비교 오류"; cat "$tmp/slow"; exit 1; fi
set -- $(progress); n=$3
[ "$1 $2" = "- 1" ] && [ "$n" -ge 4 ] && [ "$4" -ge 1 ] || { echo "느린 첫 비교의 진행이 남지 않음: $*"; exit 1; }
look '2026-12-02 10:00:40' >/dev/null; set -- $(progress); [ "$2 $3" = "1 $n" ] || { echo "1분 안에 다시 계산함: $*"; exit 1; }
look '2026-12-02 10:01' >/dev/null; look '2026-12-02 10:02' >/dev/null; look '2026-12-02 10:03' >/dev/null; set -- $(progress)
[ "$1 $2" = "- 4" ] && [ "$3" -gt "$n" ] || { echo "첫 비교의 진행이 쌓이지 않음: $*"; exit 1; }
sql -c "$hidden" >/dev/null
look '2026-12-02 14:00' >/dev/null; set -- $(progress)
[ "$3 $4" = "200 10" ] && [ "$1" = 2026-11-30 ] || { echo "회복한 뒤의 첫 비교가 다름: $*"; exit 1; }
look '2026-12-08 10:00' >/dev/null; set -- $(progress); [ "$4" = 12 ] || { echo "다음 주 공개가 다름: $*"; exit 1; }
echo "ok 느린 첫 비교는 진행을 남기고 회복하면 100곳, 10곳 공개"
# 회복하지 않아도 진행이 쌓여 첫 비교가 끝난다
first_setup; sql -c "$slow_hidden" >/dev/null
for k in $(seq 1 45); do look "2026-12-$(printf %02d $((2 + k / 12))) $(printf %02d $((k % 12 * 2))):00" >/dev/null; set -- $(progress); [ "$1" = - ] || break; done
sql -c "$hidden" >/dev/null
[ "$1" != - ] && [ "$3 $4" = "200 10" ] || { echo "느린 첫 비교가 끝나지 않음: $*"; exit 1; }
echo "ok 계속 느려도 첫 비교가 끝난다 (시도 $k)"
# 첫 비교를 끝내지 못하게 하고 여러 주에 나눠 열어도 10곳은 한 주뿐이고 첫 공개는 10곳까지다
first_setup
sql -o /dev/null -c "$slow_hidden" -c "update public.friend_pairs set connected_at = '2026-12-02 10:00+09' where id = '$pid'"
for d in 02 07 14 21; do
  look "2026-12-$d 10:00" >/dev/null
  sql -o /dev/null -c "$(now_at "2026-12-$d 10:01")" -c "insert into public.friend_reveals (pair_id, kind, day, week, place_a, place_b, keys, lat, lng) select '$pid', 'save', public.friend_today(), public.friend_week(), t.uid(900), t.uid(901), '{}', 0, 0 from generate_series(1, public.friend_week_room('$pid'))"
  look "2026-12-$d 12:00" >/dev/null
done
sql -c "$hidden" >/dev/null
weeks=$(q "select string_agg(n::text, ' ' order by week) from (select week, count(*) n from public.friend_reveals group by 1) x"); firsts=$(q "select count(*) from public.friend_reveals where kind = 'first'")
[ "$weeks" = "10 5 5 5" ] && [ "$firsts" -le 10 ] || { echo "끝내지 못한 첫 비교의 주 상한이 다름: $weeks (첫 공개 $firsts)"; exit 1; }
echo "ok 끝내지 못한 첫 비교도 10곳은 한 주뿐 ($weeks)"
# 끝내지 못하는 첫 비교는 서른 번 시도했고 두 주가 지나면 끝난다. 장애 동안 서른 번을 시도해도 끝나지 않는다
first_setup
sql -o /dev/null -c "$slow_hidden" -c "update public.friend_pairs set batch_tries = 40, batch_try_week = '2026-11-30' where id = '$pid'"
look '2026-12-08 10:00' >/dev/null; set -- $(progress); [ "$1" = - ] || { echo "첫 비교가 너무 일찍 끝남: $*"; exit 1; }
look '2026-12-15 10:00' >/dev/null; set -- $(progress); [ "$1" = 2026-12-14 ] || { echo "첫 비교가 끝나지 않음: $*"; exit 1; }
sql -c "$hidden" >/dev/null
echo "ok 끝내지 못하는 첫 비교의 끝"
# 다 비교하기 전에는 나머지 저장과도 맞는 애매한 곳을 열지 않는다. 확실한 곳은 첫 시도에 연다
first_setup
sql -o /dev/null -c "delete from public.posts" -c "select t.heap2(1, 1, '온량집 성수점', 0, '50 days', 'p'), t.heap2(2, 1, '온량집', 0, '50 days', 'p')" -c "select t.heap2(n, 1, '난포', 1e-2, '49 days', 'o') from unnest(array[1, 2]) n" \
  -c "select t.heap2(1, 60, '딴가게#호', 3e-3, '45 days', 'q'), t.heap2(2, 60, '또가게#호', 3e-3, '45 days', 'q')" -c "select t.heap2(1, 1, '온량집 서울숲점', 0, '40 days', 'r')" -c "$slow_hidden"
for m in 00 11 32 59; do look "2026-12-02 10:$m" >/dev/null; done; mid=$(q "select string_agg(distinct p.place_name, ',') from public.friend_matches m join public.places p on p.id in (m.place_a, m.place_b)")
sql -c "$hidden" >/dev/null
look '2026-12-02 15:00' >/dev/null; set -- $(progress)
[ "$mid" = 난포 ] && [ "$1 $4" = "2026-11-30 1" ] || { echo "애매한 곳을 먼저 열었거나 확실한 곳을 열지 않음: $mid / $*"; exit 1; }
echo "ok 다 비교하기 전에는 애매한 곳을 열지 않는다"
# 이미 비교한 곳이 많은 연결: 판정이 느려도(한 쌍에 5ms, 1,000쌍) 판정한 쌍을 다시 판정하지 않아 열린다
first_setup
sql -o /dev/null -c "update public.friend_pairs set last_batch_week = '2026-11-23' where id = '$pid'" -c "delete from public.posts where user_id in (t.uid(1), t.uid(2))" \
  -c "select t.heap2(n, 1000, '가게나라#호', 3e-3, '45 days', 'c') from unnest(array[1, 2]) n" \
  -c "insert into public.friend_compared (pair_id, place_id, user_id) select '$pid', id, user_id from public.places where user_id in (t.uid(1), t.uid(2))"
same=$(sql -At -c "select pg_get_functiondef(oid) from pg_proc where proname = 'friend_same_place'")
sql -c "alter function public.friend_same_place rename to friend_same_place_fast" -c "create function public.friend_same_place(p_name1 text, p_addr1 text, p_lat1 double precision, p_lng1 double precision, p_name2 text, p_addr2 text, p_lat2 double precision, p_lng2 double precision) returns boolean language plpgsql volatile set search_path = '' as 'begin perform pg_sleep(0.005); return public.friend_same_place_fast(\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8); end'" >/dev/null
for d in 02 08 15 22 29; do for h in 10 11 13; do look "2026-12-$d $h:00" >/dev/null; done; done; set -- $(progress)
sql -c "drop function public.friend_same_place" -c "alter function public.friend_same_place_fast rename to friend_same_place" >/dev/null
[ "$4" -ge 4 ] || { echo "비교한 곳이 많은 느린 연결이 열리지 않음: $*"; exit 1; }
echo "ok 비교한 곳이 많은 느린 연결도 열린다 ($4곳)"
# 동시에 같은 연결의 비교를 여러 번 불러도 계산은 하나뿐이고, 계산하는 동안 피해자의 요청이 잠금을 기다리지 않는다
attack() { # 공격자의 반복 조회. 같은 주에 계속 계산하도록 시도 수를 되돌린다 (실제 공격보다 강하다)
  touch "$tmp/go"
  for k in 1 2 3 4 5 6; do ( while [ -e "$tmp/go" ]; do sql -At -c "$(login 1)" -c "select public.friend_overlaps('$pid')" >>"$tmp/attack" 2>&1 || true; done ) & done
  ( while [ -e "$tmp/go" ]; do sql -c "update public.friend_pairs set last_batch_week = public.friend_week() - 7, batch_tries = 0, batch_tried_at = null where id = '$pid'" >/dev/null 2>&1 || true; sleep 0.2; done ) &
  sleep 1
}
stop() { rm -f "$tmp/go"; wait; }
for what in "length(public.friend_state()::text)" "public.friend_set_profile('가', false)" "public.friend_set_alert('PID', false)" "public.friend_saved_overlaps(null)" "public.friend_disconnect('PID')" "public.friend_block('PID', null)" delete; do
  batch_setup C; attack; stmt="select ${what//PID/$pid}"; [ "$what" != delete ] || stmt="delete from auth.users where id = t.uid(2)"
  t0=$(now_ms); out=$(sql -At -c "set lock_timeout = '1s'" -c "$(login 2)" -c "$stmt" 2>&1 | tail -1); t1=$(now_ms); sleep 0.5
  used=$(q "select coalesce(sum(compared), 0) from public.friend_save_usage")
  stop
  case "$out" in *ERROR*) echo "주 1회 비교 공격 중 실패: $what $out"; exit 1 ;; esac
  # 잠긴 연결이 있어도 다른 친구와의 비교는 남는다
  [[ "$what" != *saved* ]] || [ "$used" -ge 1 ] || { echo "공격 중 저장 비교 기록이 없음"; exit 1; }
  echo "ok 주 1회 비교 공격 중 ${what%%(*} $((t1 - t0))ms"
done
if grep -q deadlock "$tmp/attack"; then echo "교착"; exit 1; fi
# 10-2. 한 연결을 다른 요청이 오래 잠가도 나머지 친구의 결과를 기록하고 다음 시도에서 이어서 한다
batch_setup C
sql -o /dev/null -c "insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) values (t.uid(2), t.uid(4), now(), now(), now() - interval '30 days')" -c "select t.heap2(4, 1, '온량집', 0, '40 days', 's')"
sql -c "begin" -c "select 1 from public.friend_pairs where user_a = t.uid(2) and user_b = t.uid(3) for update" -c "select pg_sleep(4)" -c "commit" >/dev/null & hold=$!
sleep 1
out=$(sql -At -c "$(login 2)" -c "select jsonb_array_length(public.friend_saved_overlaps(null) -> 'notices')" 2>&1 | tail -1)
[ "$out" = 1 ] || { echo "잠긴 연결 때문에 다른 친구의 안내가 없음: $out"; exit 1; }
wait $hold
out=$(sql -At -c "$(login 2)" -c "select jsonb_array_length(public.friend_saved_overlaps(null) -> 'notices')" 2>&1 | tail -1)
[ "$out" = 2 ] || { echo "잠겼던 연결을 다음 시도에서 비교하지 않음: $out"; exit 1; }
echo "ok 잠긴 연결은 다음 시도에서 비교"
# 10-3. 확정은 비교하지 않으므로 확정을 반복해도 프로필을 오래 잠그지 않는다
batch_setup C
sql -o /dev/null -c "delete from public.friend_pairs" -c "insert into public.friend_invites (inviter_id, code_hash, status, acceptor_id, check_code, expires_at) values (t.uid(1), 'x', 'accepted', t.uid(2), '1234', now() + interval '1 day'), (t.uid(2), 'y', 'accepted', t.uid(3), '1234', now() + interval '1 day')"
inv=$(q "select id from public.friend_invites where inviter_id = t.uid(1)"); inv2=$(q "select id from public.friend_invites where inviter_id = t.uid(2)")
for k in 1 2 3 4; do q "$(login 1) select public.friend_confirm_invite('$inv', '1234')" >/dev/null & done
for what in "length(public.friend_state()::text)" "public.friend_set_profile('가', false)" "public.friend_confirm_invite('$inv2', '1234')"; do
  out=$(sql -At -c "set lock_timeout = '1s'" -c "$(login 2)" -c "select $what" 2>&1 | tail -1)
  case "$out" in *ERROR*) echo "확정 반복 중 실패: $what $out"; exit 1 ;; esac
done; wait
[ "$(q "select count(*) from public.friend_compared")" = 0 ] || { echo "확정이 비교를 실행함"; exit 1; }
echo "ok 확정 반복 중 피해자의 요청"
# 10-4. 같은 회원이 장소를 지우면서 연결을 끊어도 교착이 없다 (감춘 기록과 겹친 곳을 함께 바꾼다)
for k in 1 2 3 4 5; do
  batch_setup C; pid=$(q "select id from public.friend_pairs where user_b = t.uid(3)")
  q "$(login 2) select public.friend_saved_overlaps(null)" >/dev/null
  q "delete from public.posts where user_id = t.uid(2)" >"$tmp/d1" & q "$(login 2) select public.friend_disconnect('$pid')" >"$tmp/d2" & wait
  if grep -q 'ERROR\|deadlock' "$tmp/d1" "$tmp/d2"; then echo "삭제와 끊기 교착"; cat "$tmp/d1" "$tmp/d2"; exit 1; fi
  [ "$(q "select bool_and(evaded) from public.friend_reveals where instant")" = t ] || { echo "감춘 기록이 없음"; exit 1; }
done
echo "ok 장소 삭제와 연결 끊기 동시 실행"
# 10-5. 두 회원의 장소 삭제와 탈퇴: 교착이 없고 지운 장소의 기록과 탈퇴한 회원의 기록이 남지 않는다
sql -o /dev/null -c "alter system set deadlock_timeout = '100ms'" -c "select pg_reload_conf()"
sql -o /dev/null <<'X7'
create function t.both(cnt integer) returns void language plpgsql as $f$
declare f uuid;
begin
  perform t.reset();
  insert into auth.users (id, created_at) select t.uid(n), now() from generate_series(1, 2) n;
  insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(1, 2) n;
  insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) values (t.uid(1), t.uid(2), now(), now(), now() - interval '1 day') returning id into f;
  perform t.heap2(n, cnt, '가게나라#호', 3e-3, '45 days', 'a') from generate_series(1, 2) n;
  insert into public.friend_compared (pair_id, place_id, user_id) select f, id, user_id from public.places;
  insert into public.friend_matches (pair_id, place_a, place_b, week, source, saver, shared_at)
  select f, a.id, b.id, public.friend_week(), 'save', t.uid(1 + (random() < 0.5)::integer), now() + interval '1 day' from public.places a join public.places b on b.place_name = a.place_name and b.user_id = t.uid(2) where a.user_id = t.uid(1);
  insert into public.friend_reveals (pair_id, kind, day, week, place_a, place_b, saver, saver_place, instant, shared_at, keys, lat, lng)
  select f, 'save', current_date, m.week, m.place_a, m.place_b, m.saver, case when m.saver = t.uid(1) then m.place_a else m.place_b end, true, m.shared_at, '{}', 0, 0 from public.friend_matches m;
end $f$;
X7
left() { q "select (select count(*) from public.friend_compared c where not exists (select 1 from public.places p where p.id = c.place_id)) + (select count(*) from public.friend_matches m where not exists (select 1 from public.places p where p.id = m.place_a) or not exists (select 1 from public.places p where p.id = m.place_b)) + (select count(*) from public.friend_reveals r where not exists (select 1 from public.friend_pairs p where p.id = r.pair_id)) + (select count(*) from public.friend_profiles f where not exists (select 1 from auth.users u where u.id = f.user_id))"; }
# 오류를 빠짐없이 본다 (q는 마지막 줄만 남긴다)
all_lines() { sql -At -c "set client_min_messages = error" -c "$1" 2>&1 || true; }
race() { # 이름, 두 문장
  local bad=0 k
  for k in $(seq 1 25); do
    sql -o /dev/null -c "select t.both(200)"
    pid=$(q "select id from public.friend_pairs")
    all_lines "$(login 1) ${2//PID/$pid}" >"$tmp/w1" & all_lines "$(login 2) ${3//PID/$pid}" >"$tmp/w2" & wait
    if grep -q 'ERROR\|deadlock' "$tmp/w1" "$tmp/w2"; then bad=$((bad + 1)); cat "$tmp/w1" "$tmp/w2" | grep ERROR | head -1; fi
    [ "$(left)" = 0 ] || { echo "$1: 지운 장소나 회원의 기록이 남음 $(left)"; exit 1; }
  done
  [ "$bad" = 0 ] || { echo "$1: 교착 $bad/25"; exit 1; }
  echo "ok $1 25회 교착 0"
}
mine1="delete from public.posts where user_id = t.uid(1)"; mine2="delete from public.posts where user_id = t.uid(2)"
race "한 트랜잭션에서 여러 회원을 지우는 탈퇴" "begin; delete from auth.users where id = t.uid(1); select pg_sleep(0.05); delete from auth.users where id = t.uid(2); commit" "begin; delete from auth.users where id = t.uid(2); select pg_sleep(0.05); delete from auth.users where id = t.uid(1); commit"
race "전체 삭제 + 탈퇴" "$mine1" "delete from auth.users where id = t.uid(2)"
race "서로 전체 삭제" "$mine1" "$mine2"
race "서로 반대 순서로 삭제" "do \$\$ declare x uuid; begin for x in select id from public.places where user_id = t.uid(1) order by created_at loop delete from public.places where id = x; end loop; end \$\$" "do \$\$ declare x uuid; begin for x in select id from public.places where user_id = t.uid(2) order by created_at desc loop delete from public.places where id = x; end loop; end \$\$"
race "서로 탈퇴" "delete from auth.users where id = t.uid(1)" "delete from auth.users where id = t.uid(2)"
race "전체 삭제 + 끊기" "$mine1" "select public.friend_disconnect('PID')"
race "전체 삭제 + 차단" "$mine1" "select public.friend_block('PID', null)"
race "비교 + 전체 삭제" "select public.friend_overlaps('PID')" "$mine2"
race "비교 + 탈퇴" "do \$\$ begin perform public.friend_overlaps('PID'); exception when sqlstate 'P0002' then null; end \$\$" "delete from auth.users where id = t.uid(2)"
# 숨기기와 같은 회원의 탈퇴 (숨긴 행을 먼저 잠그면 교착한다)
for k in 1 2 3 4 5 6 7 8 9 10; do
  sql -o /dev/null -c "select t.both(30)" -c "insert into public.friend_hidden_places (user_id, key, lat, lng) select distinct user_id, k, lat, lng from public.places, unnest(public.friend_hide_keys(place_name)) k where user_id = t.uid(1)"
  all_lines "$(login 1) do \$\$ declare x uuid; begin for x in select id from public.places where user_id = t.uid(1) loop perform public.friend_set_place_excluded(x, true); end loop; exception when foreign_key_violation or sqlstate 'P0002' or insufficient_privilege then null; end \$\$" >"$tmp/w1" & all_lines "delete from auth.users where id = t.uid(1)" >"$tmp/w2" & wait
  if grep -q deadlock "$tmp/w1" "$tmp/w2"; then echo "숨기기와 탈퇴 교착"; cat "$tmp/w1" "$tmp/w2"; exit 1; fi
done
echo "ok 숨기기와 탈퇴 동시 실행"
rm -r "$tmp"
# 10-6. pg_dump로 복원하면 제약 트리거의 이름 순서가 달라진다. 복원한 DB의 동시 탈퇴도 교착이 없다 (회원 소유자가 다른 역할)
tmp=$(mktemp -d)
sql -o /dev/null <<'X8'
create function t.withdraw() returns void language plpgsql as $f$
begin
  perform t.reset();
  insert into auth.users (id, created_at) select t.uid(n), now() from generate_series(1, 8) n;
  insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(1, 8) n;
  insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) select t.uid(a), t.uid(b), now(), now() from generate_series(1, 8) a, generate_series(1, 8) b where a < b;
  insert into public.friend_blocks (user_id, blocked_user_id, nickname) select t.uid(a), t.uid(b), 'x' from generate_series(1, 8) a, generate_series(1, 8) b where a <> b;
  perform t.heap2(n, 60, '가게#호', 3e-3, '45 days', 'a') from generate_series(1, 8) n;
  insert into public.friend_compared (pair_id, place_id, user_id) select f.id, p.id, p.user_id from public.friend_pairs f join public.places p on p.user_id in (f.user_a, f.user_b);
end $f$;
create role supabase_auth_admin noinherit login password 'test';
grant usage on schema auth to supabase_auth_admin;
alter table auth.users owner to supabase_auth_admin;
X8
docker exec "$cid" sh -c "createdb -h 127.0.0.1 -U postgres restored && pg_dump -h 127.0.0.1 -U postgres postgres | psql -h 127.0.0.1 -U postgres -q -X -d restored" >/dev/null 2>"$tmp/restore" || { cat "$tmp/restore"; exit 1; }
if grep -q ERROR "$tmp/restore"; then cat "$tmp/restore"; exit 1; fi
rsql() { docker exec -i -e PGPASSWORD=test "$cid" psql -h 127.0.0.1 -d restored -v ON_ERROR_STOP=1 -q -X "$@"; }
bad=0
for k in $(seq 1 20); do
  rsql -U postgres -o /dev/null -c "select t.withdraw()"
  for n in 1 2 3 4 5 6 7 8; do rsql -U supabase_auth_admin -c "delete from auth.users where id = '00000000-0000-4000-8000-00000000000$n'" >"$tmp/o$n" 2>&1 & done; wait
  bad=$((bad + $(cat "$tmp"/o[1-8] | grep -c ERROR || true)))
done
[ "$bad" = 0 ] && [ "$(rsql -U postgres -At -c "select (select count(*) from auth.users) + (select count(*) from public.friend_pairs)")" = 0 ] || { echo "복원한 DB의 동시 탈퇴 오류 $bad"; cat "$tmp"/o[1-8] | head -3; exit 1; }
# 탈퇴 잠금을 다른 요청이 오래 잡고 있어도 5초 뒤 탈퇴한다
rsql -U postgres -o /dev/null -c "select t.withdraw()"
rsql -U postgres -o /dev/null -c "select pg_advisory_lock(hashtextextended('friend_withdraw', 0)), pg_sleep(9)" & hold=$!
sleep 1; t0=$(now_ms); out=$(rsql -U supabase_auth_admin -c "delete from auth.users where id = '00000000-0000-4000-8000-000000000001'" 2>&1); t1=$(now_ms)
[ "$(rsql -U postgres -At -c "select count(*) from auth.users")" = 7 ] && [ $((t1 - t0)) -lt 8000 ] || { echo "탈퇴 잠금 때문에 탈퇴가 막힘: $out $((t1 - t0))ms"; exit 1; }
wait $hold
echo "ok 복원한 DB의 동시 탈퇴 20회 오류 0, 잠금이 길어도 $((t1 - t0))ms"
rm -r "$tmp"
# 10-7. 저녁 대상 고르기, 결과 기록, 탈퇴가 엇갈려도 교착과 외래 키 오류가 없고 실행 기록이 남는다.
#     탈퇴는 회원 행을 먼저 잠그고 2초 뒤 연쇄 삭제한다
tmp=$(mktemp -d)
sql >/dev/null <<'X11'
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $f$ select (((now() at time zone 'Asia/Seoul')::date + time '19:00:30' + case when extract(isodow from (now() at time zone 'Asia/Seoul')) = 4 then interval '1 hour' else interval '0' end) at time zone 'Asia/Seoul') $f$;
X11
for end in commit rollback; do
  sql >/dev/null <<'X12'
delete from auth.users;
delete from public.friend_alert_runs;
insert into auth.users (id, created_at) select t.uid(n), now() - interval '90 days' from generate_series(120, 121) n;
insert into public.friend_profiles (user_id, nickname) select t.uid(n), '가' from generate_series(120, 121) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) values (t.uid(120), t.uid(121), now(), now(), now() - interval '1 day');
select t.save(n, '밥집', 37.5, 127, '1 hour') from generate_series(120, 121) n;
insert into public.friend_alerts (user_id, day) values (t.uid(120), public.friend_today());
insert into public.friend_push_tokens (token, user_id, device_hash, updated_at) values ('ExponentPushToken[device120xxxxxx]', t.uid(120), 'a', public.friend_now() - interval '1 hour');
insert into public.friend_alert_sends (id, user_id, day, token) values (t.uid(9120), t.uid(120), public.friend_today(), 'ExponentPushToken[device120xxxxxx]');
update public.friend_alert_health set prepared_at = null, rejected_at = null;
X12
  # 저장을 저녁 시각 전으로 바꾼다
  sql -c "update public.places set created_at = public.friend_evening_at(public.friend_today()) - interval '1 hour' where user_id in (t.uid(120), t.uid(121))" >/dev/null
  sql -At -c "begin" -c "set deadlock_timeout = '200ms'" -c "select 1 from auth.users where id = t.uid(120) for update" -c "select pg_sleep(2)" -c "delete from auth.users where id = t.uid(120)" -c "$end" >"$tmp/del" 2>&1 &
  sleep 0.5
  sql -At -c "select public.friend_alert_prepare()" >"$tmp/prep" 2>&1 &
  sleep 0.5
  sql -At -c "select public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', t.uid(9120), 'status', 'failed', 'reason', 'credentials')))" >"$tmp/res" 2>&1 &
  wait
  if grep -q 'ERROR\|deadlock' "$tmp/del" "$tmp/prep" "$tmp/res"; then echo "대상·결과·탈퇴 경합 실패 ($end)"; cat "$tmp/del" "$tmp/prep" "$tmp/res" | grep ERROR; exit 1; fi
  q "select public.friend_alert_ran(true)" >/dev/null
  got=$(q "select (select count(*) from public.friend_alert_runs where user_id = t.uid(120)) || ' ' || (select count(*) from public.friend_alert_runs where user_id = t.uid(121)) || ' ' || (select prepared_at is not null from public.friend_alert_health)")
  [ "$got" = "0 1 true" ] || { echo "탈퇴 중인 회원의 대상 기록이 다름 ($end): $got"; exit 1; }
done
rm -r "$tmp"
echo "ok 저녁 대상·결과·탈퇴 경합 (교착 0, 외래 키 오류 0)"
# 10-8. 약속 취소·삭제·바로 약속이 담기, 끊기, 탈퇴, 장소 삭제, 날짜 변경과 동시에 실행되어도 교착이 없고 취소 표시가 한 사람에 하나다
tmp=$(mktemp -d)
sql >/dev/null <<'X13'
create function t.plan_setup(out pid uuid, out tok text, out cid uuid, out plc uuid, out pair uuid) language plpgsql as $f$
begin
  delete from auth.users; delete from public.plan_cancels; delete from public.plan_shares; delete from public.analyze_rate_limits;
  perform t.member(1); perform t.member(2);
  insert into public.friend_profiles (user_id, nickname) values (t.uid(1), '가'), (t.uid(2), '나');
  insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) values (t.uid(1), t.uid(2), now(), now(), now() - interval '1 day') returning id into pair;
  plc := t.save(1, '파스타집', 37.5, 127, '1 day'); perform t.save(2, '파스타집', 37.5, 127, '1 day');
  perform t.login(1);
  cid := public.save_course('코스', null, public.drawer_today() + 5, 'walk', null, jsonb_build_array(jsonb_build_object('slot', 'lunch', 'source', 'saved', 'place_id', plc, 'place_name', '파스타집', 'lat', 37.5, 'lng', 127, 'naver_map_url', 'https://map.naver.com/x', 'kakao_map_url', 'https://map.kakao.com/x')));
  pid := (public.create_plan(gen_random_uuid(), null, cid, null, '18:30') ->> 'id')::uuid;
  select token into tok from public.polls where id = pid;
  perform public.plan_send(pid, array[pair]);
end $f$;
X13
plan_race() { # 이름, 회원과 문장, 회원과 문장
  local k ids
  for k in $(seq 1 20); do
    ids=$(q "select pid || ' ' || tok || ' ' || cid || ' ' || plc || ' ' || pair from t.plan_setup()")
    read -r pid tok crs plc pair <<<"$ids"
    fill() { local x="${1//POLL/$pid}"; x="${x//TOKEN/$tok}"; x="${x//COURSE/$crs}"; x="${x//PLACE/$plc}"; echo "${x//PAIR/$pair}"; }
    [ $((k % 2)) = 0 ] || all_lines "$(login 2) select public.save_received_course('$tok')" >/dev/null
    all_lines "set deadlock_timeout = '100ms'; $(login "$2") $(fill "$3")" >"$tmp/w1" & all_lines "set deadlock_timeout = '100ms'; $(login "$4") $(fill "$5")" >"$tmp/w2" & wait
    if grep -E 'deadlock|duplicate key|foreign key|check constraint|tuple' "$tmp/w1" "$tmp/w2"; then echo "$1: 실패"; exit 1; fi
    got=$(q "select (select count(*) from public.plan_cancels) <= 1 and not exists (select 1 from public.polls where cancelled_at is not null and decided_position is not null)")
    [ "$got" = t ] || { echo "$1: 취소 표시가 다름 $got"; cat "$tmp/w1" "$tmp/w2"; exit 1; }
    # 장소를 지우거나 고쳤으면 이름이 바로 보이지 않고 정리한 뒤에는 저장되어 있지 않다
    got=$(q "select not exists (select 1 from public.plan_cancel_items(t.uid(2)) i where i.item ->> 'place_name' = '파스타집') or exists (select 1 from public.places where id = '$plc' and place_name = '파스타집')")
    q "select public.plan_share_sweep()" >/dev/null
    got="$got$(q "select not exists (select 1 from public.plan_cancels where place_name = '파스타집') or exists (select 1 from public.places where id = '$plc' and place_name = '파스타집')")"
    [ "$got" = tt ] || { echo "$1: 지운 장소의 이름이 남음 $got"; exit 1; }
  done
  echo "ok $1 20회"
}
cancel="do \$\$ begin perform public.cancel_plan('POLL'); exception when sqlstate 'P0002' or sqlstate '22023' or insufficient_privilege then null; end \$\$"
drop="do \$\$ begin perform public.delete_poll('POLL'); exception when sqlstate 'P0002' then null; end \$\$"
plan_race "취소 + 취소" 1 "$cancel" 1 "$cancel"
plan_race "취소 + 삭제" 1 "$cancel" 1 "$drop"
for what in "취소:$cancel" "삭제:$drop"; do
  n=${what%%:*}; w=${what#*:}
  plan_race "$n + 담기" 1 "$w" 2 "select public.save_received_course('TOKEN', true)"
  plan_race "$n + 받은 목록" 1 "$w" 2 "select public.plan_inbox(true); select public.plan_inbox(true)"
  plan_race "$n + 끊기" 1 "$w" 2 "select public.friend_disconnect('PAIR')"
  plan_race "$n + 차단" 1 "$w" 2 "select public.friend_block('PAIR', null)"
  plan_race "$n + 받은 회원 탈퇴" 1 "$w" 2 "delete from auth.users where id = t.uid(2)"
  plan_race "$n + 만든 회원 탈퇴" 1 "$w" 2 "delete from auth.users where id = t.uid(1)"
  plan_race "$n + 장소 삭제" 1 "$w" 1 "delete from public.places where id = 'PLACE'"
  plan_race "$n + 게시물 전체 삭제" 1 "$w" 1 "delete from public.posts where user_id = t.uid(1)"
  plan_race "$n + 날짜와 시간" 1 "$w" 1 "select public.set_poll_when('POLL', public.drawer_today() + 9, '10:00'); select public.set_course_date('COURSE', public.drawer_today() + 10)"
  plan_race "$n + 코스 삭제" 1 "$w" 1 "delete from public.courses where id = 'COURSE'"
  plan_race "$n + 보내기 취소와 다시 보내기" 1 "$w" 1 "select public.plan_unsend('POLL', array['PAIR']::uuid[]); select public.plan_send('POLL', array['PAIR']::uuid[])"
done
edit="update public.places set place_name = '고친 이름' where id = 'PLACE'"
for what in "취소:$cancel" "삭제:$drop"; do
  n=${what%%:*}; w=${what#*:}
  plan_race "$n + 장소 이름 고침" 1 "$w" 1 "$edit"
  # 코스 첫 칸이 후보가 아니면 장소를 지우거나 고칠 때 투표 행을 잠그지 않는다
  apart="update public.poll_options set place_id = null, place_name = '후보' where poll_id = 'POLL';"
  plan_race "$n + 후보가 아닌 첫 칸 고침" 1 "$apart $w" 1 "$apart $edit"
  plan_race "$n + 후보가 아닌 첫 칸 삭제" 1 "$apart $w" 1 "$apart delete from public.places where id = 'PLACE'"
done
plan_race "장소 삭제 + 목록에서 빼기" 1 "$cancel; delete from public.places where id = 'PLACE'" 2 "select public.plan_inbox(true); select public.plan_dismiss((x ->> 'cancel_id')::uuid) from jsonb_array_elements(public.plan_inbox() -> 'cancelled') x"
plan_race "장소 고침 + 끊기" 1 "$cancel; $edit" 2 "select public.friend_disconnect('PAIR')"
plan_race "장소 고침 + 정리" 1 "$cancel; $edit" 2 "reset role; select public.plan_share_sweep()"
plan_race "장소 고침 + 두 회원 탈퇴" 1 "$cancel; $edit" 2 "delete from auth.users where id = t.uid(1); delete from auth.users where id = t.uid(2)"
plan_race "받은 목록 + 받은 회원 탈퇴" 2 "select public.plan_inbox(true)" 1 "select public.cancel_plan('POLL'); delete from auth.users where id = t.uid(2)"
plan_race "바로 약속 + 장소 삭제" 1 "select public.create_plan(gen_random_uuid(), 'PLACE', null, null, null)" 1 "delete from public.places where id = 'PLACE'"
plan_race "바로 약속 + 탈퇴" 1 "select public.create_plan(gen_random_uuid(), 'PLACE', null, null, null)" 1 "delete from auth.users where id = t.uid(1)"
plan_race "취소한 뒤 바로 약속 + 코스 삭제" 1 "select public.cancel_plan('POLL'); select public.create_plan(gen_random_uuid(), null, 'COURSE', null, null)" 1 "delete from public.courses where id = 'COURSE'"
# 같은 요청과 같은 코스를 동시에 보내도 하나만 만든다
for k in 1 2 3 4 5; do
  read -r pid tok crs plc pair <<<"$(q "select pid || ' ' || tok || ' ' || cid || ' ' || plc || ' ' || pair from t.plan_setup()")"
  for n in 1 2 3 4; do all_lines "$(login 1) select public.create_plan('99999999-0000-4000-8000-00000000000$k', '$plc', null, null, null); select public.create_plan(gen_random_uuid(), null, '$crs', null, null)" >"$tmp/c$n" & done; wait
  [ "$(q "select count(*) from public.polls")" = 2 ] || { echo "바로 약속 중복"; cat "$tmp"/c*; exit 1; }
done
echo "ok 바로 약속의 중복 요청"
rm -r "$tmp"
# 11. 오류를 삼키는 함수 안에서도 교착·시간 초과·중복 키가 없었다 (서버 로그로 확인)
if docker logs "$cid" 2>&1 | grep -E 'deadlock detected|friend_compare_saves:|friend_run_batch:|friend_place_changed:|friend_alert_compare:'; then echo "삼킨 오류가 있음"; exit 1; fi
echo "ok 삼킨 오류 없음"
