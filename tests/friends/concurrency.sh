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
# 하루 상한은 저장한 쪽만 센다 (받는 쪽 수가 응답에 드러나지 않게 바꿨다)
over=$(q "select count(*) from (select r.saver, count(distinct r.saver_place) n from public.friend_reveals r where r.kind = 'save' group by r.saver) x where n > 3")
made=$(q "select count(*) from public.friend_reveals where kind = 'save'")
[ "$over" = 0 ] && [ "$made" -gt 0 ] || { echo "하루 상한 초과 회원 $over, 열린 수 $made"; exit 1; }
echo "ok 동시 저장 비교 (열린 기록 $made, 상한 초과 0)"
# 8. 발송: 동시에 네 번 가져가도 기기마다 한 번. 비교 작업과 앱 조회가 엇갈려도 교착이 없다
sql >/dev/null <<'X3'
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $f$ select (((now() at time zone 'Asia/Seoul')::date + time '19:00:30' + case when extract(isodow from (now() at time zone 'Asia/Seoul')) = 4 then interval '1 hour' else interval '0' end) at time zone 'Asia/Seoul') $f$;
update public.friend_matches set shared_at = public.friend_evening_at(public.friend_today());
X3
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
t0=$(python3 -c 'import time;print(time.time())'); out=$(sql -At -c "set statement_timeout = '8s'" -c "$(login 80)" -c "select length(public.friend_saved_overlaps(null)::text)" 2>&1 | tail -1); t1=$(python3 -c 'import time;print(time.time())')
case "$out" in *ERROR*|*WARNING*) echo "저장 비교 시간 초과: $out"; exit 1 ;; esac
[ "$(q "select sum(compared) from public.friend_save_usage where user_id = t.uid(80)")" = 100 ] || { echo "비교 수가 다름"; exit 1; }
echo "ok 저장 비교 친구 10명 × 1,000곳 $(python3 -c "print(round($t1 - $t0, 1))")초"
rm -r "$tmp"
# 10. 느린 비교 공격: 친구 10명이 같은 곳에 이름이 긴 1,000곳씩. 저장한 회원이 반복해서 비교해도 친구의 숨기기·끊기·차단이 막히지 않고, 다른 회원의 저녁 알림이 빠지지 않는다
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
select t.heap(n, 1000, repeat('가나다라마', 18), '40 days') from generate_series(101, 110) n;
select t.heap(100, 1000, repeat('가나다라마', 18), '40 days');
select t.heap(100, 15, repeat('가나다라마', 18) || '새', '1 hour');
-- 절반의 친구는 이름 키가 같은 곳을 상한만큼 저장해 판정까지 가게 한다
select t.heap(n, 15, repeat('가나다라마', 18) || '새', '40 days') from generate_series(101, 110) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) select t.uid(100), t.uid(n), now(), now(), now() - interval '1 day' from generate_series(101, 109) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) select t.uid(a), t.uid(a + 1), now(), now(), now() - interval '1 day' from unnest(array[111, 113, 115, 131]) a;
select t.heap(a, 1, '온량', '1 hour'), t.heap(a + 1, 1, '온량', '40 days') from unnest(array[111, 113, 115, 131]) a;
insert into public.friend_push_tokens (token, user_id, device_hash) select 'ExponentPushToken[victim' || n || 'xx]', t.uid(n), sha256(n::text::bytea) from unnest(array[112, 114, 116, 132]) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at, connected_at) values (t.uid(100), t.uid(120), now(), now(), now() - interval '1 day');
analyze;
X5
now_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
pid=$(q "select id from public.friend_pairs where user_b = t.uid(120)")
for k in 1 2 3; do sql -At -c "set statement_timeout = '8s'" -c "$(login 100)" $(for _ in 1 2 3; do printf -- '-c select(public.friend_saved_overlaps(null)); '; done) >"$tmp/a$k" 2>&1 & done
sleep 0.2
for what in "public.friend_set_profile('가', true)" "public.friend_disconnect('$pid')" "public.friend_block('$pid', null)"; do
  t0=$(now_ms); out=$(sql -At -c "set statement_timeout = '8s'" -c "$(login 120)" -c "select $what" 2>&1 | tail -1); t1=$(now_ms)
  case "$out" in *ERROR*) echo "공격 중 실패: $what $out"; exit 1 ;; esac
  [ $((t1 - t0)) -lt 2000 ] || { echo "공격 중 지연: $what $((t1 - t0))ms"; exit 1; }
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
  n=0; while :; do
    u=$(sql -At -c "$evening" -c "select public.friend_alert_prepare()" | tail -1); [ -n "$u" ] || break; n=$((n + 1))
    [ "$n" != 1 ] || [ "$u" = "$(q "select t.uid(100)")" ] || { echo "느린 회원이 첫 번째가 아님"; exit 1; }
    t0=$(now_ms); out=$(sql -At -c "$evening" -c "set statement_timeout = '$limit'" -c "select public.friend_alert_compare('$u')" 2>&1 | tail -1); t1=$(now_ms)
    case "$out" in *ERROR*) echo "저녁 비교 오류 $out"; exit 1 ;; esac
    [ $((t1 - t0)) -lt 4000 ] || { echo "저녁 비교가 느림 $((t1 - t0))ms"; exit 1; }
    [ "$n" != 1 ] || slow=$((t1 - t0))
  done
  sent=$(sql -At -c "$evening" -c "select public.friend_alert_claim(100)::text" | tail -1 | grep -o 'victim[0-9]*' | sort -u | wc -l | tr -d ' ')
  [ "$sent" = 4 ] || { echo "느린 회원 때문에 알림이 빠짐: $sent"; exit 1; }
  echo "ok 저녁 $limit 제한: 회원 $n명, 느린 회원 ${slow}ms, 알림 4명"
done
rm -r "$tmp"
# 11. 오류를 삼키는 함수 안에서도 교착·시간 초과·중복 키가 없었다 (서버 로그로 확인)
if docker logs "$cid" 2>&1 | grep -E 'deadlock detected|friend_compare_saves:|friend_alert_compare:'; then echo "삼킨 오류가 있음"; exit 1; fi
echo "ok 삼킨 오류 없음"
