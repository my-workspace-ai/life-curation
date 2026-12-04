-- 친구에게 투표 보내기 확인 (plan_shares.sql 과 같은 방식). 실패하면 예외로 끝난다.
\set ON_ERROR_STOP on
create or replace function pg_temp.expect(p_sql text, p_want text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECT_FAIL: % 가 성공함 (기대 %)', p_sql, p_want;
exception when others then
  if sqlerrm like 'EXPECT_FAIL%' then raise; end if;
  if sqlerrm not like '%' || p_want || '%' then raise exception 'EXPECT_FAIL: % → % (기대 %)', p_sql, sqlerrm, p_want; end if;
end $$;
create or replace function pg_temp.ok(p boolean, p_name text) returns void language plpgsql as $$
begin if p is not true then raise exception 'EXPECT_FAIL: %', p_name; end if; end $$;
create or replace function pg_temp.login(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false); perform set_config('request.jwt.claims', '', false); end $$;


create function public.fn_uid(n int) returns uuid language sql immutable as $$ select ('96777777-00' || lpad(n::text, 2, '0') || '-4111-8111-111111111111')::uuid $$;
create function pg_temp.login(n int) returns void language sql as $$ select pg_temp.login(public.fn_uid(n)) $$;
-- 알림 시각을 바꾼다 (기본은 오늘 한국 시간 12시)
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $$ select coalesce(nullif(current_setting('t.now', true), '')::timestamptz, (public.drawer_today() + time '12:00') at time zone 'Asia/Seoul') $$;
create function pg_temp.at(p time) returns void language sql as $$ select set_config('t.now', ((public.drawer_today() + p) at time zone 'Asia/Seoul')::text, false); select null::void $$;
create function pg_temp.pair(a int, b int) returns uuid language sql as $$
  insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) values (least(public.fn_uid(a), public.fn_uid(b)), greatest(public.fn_uid(a), public.fn_uid(b)), now(), now()) returning id $$;
create function pg_temp.poll(n int, p_decide boolean default true) returns uuid language plpgsql as $$
declare v uuid; begin
  delete from public.analyze_rate_limits where key like 'poll-create%';
  v := (public.create_poll(public.fn_uid(n), gen_random_uuid(), '성수', public.drawer_today() + 5, 'meal', '[{"place_name":"파스타집","address":"서울 성동구 1","lat":37.5,"lng":127},{"place_name":"둘째집","lat":37.5,"lng":127}]') ->> 'id')::uuid;
  if p_decide then perform pg_temp.login(n); perform public.close_poll(v, 0::smallint); end if;
  return v;
end $$;
create function pg_temp.send(n int, p uuid, f uuid[]) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return public.plan_send(p, f); end $$;
-- 받은 사람에게 보이는 약속의 토큰 목록
create function pg_temp.got(n int) returns text language plpgsql as $$ begin perform pg_temp.login(n);
  return (select coalesce(string_agg(x ->> 'token', ',' order by x ->> 'token'), '') from jsonb_array_elements(public.plan_inbox() -> 'shares') x); end $$;
create function pg_temp.sent(n int, p uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return (select x -> 'sent_pair_ids' from jsonb_array_elements(public.my_polls()) x where x ->> 'id' = p::text); end $$;
create function pg_temp.claim(n int, p uuid, f uuid[]) returns text language sql as $$
  select coalesce(string_agg(x ->> 'token', ',' order by x ->> 'token'), '') from jsonb_array_elements(public.plan_push_claim(public.fn_uid(n), p, f)) x $$;
create function pg_temp.token(n int, mark text default 'a') returns text language sql as $$ select 'ExponentPushToken[device' || n || mark || 'xxxxxxxxxx]' $$;
create function pg_temp.clear() returns void language sql as $$ delete from public.analyze_rate_limits where key like 'plan-%' $$;


-- 받은 사람에게 보이는 투표의 토큰 목록
create function pg_temp.votes(n int) returns text language plpgsql as $$ begin perform pg_temp.login(n);
  return (select coalesce(string_agg(x ->> 'token', ',' order by x ->> 'token'), '') from jsonb_array_elements(public.plan_inbox() -> 'votes') x); end $$;
create function pg_temp.voting(n int, p uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return (select x -> 'vote_pair_ids' from jsonb_array_elements(public.my_polls()) x where x ->> 'id' = p::text); end $$;
-- [투표, 약속]에 이 투표가 보이는지
create function pg_temp.shown(n int, p uuid) returns text language sql as $$
  select case when pg_temp.votes(n) ~ token then 'v' else '-' end || case when pg_temp.got(n) ~ token then 's' else '-' end from public.polls where id = p $$;
create function pg_temp.claimed(n int, p uuid, f uuid[]) returns text language sql as $$
  select coalesce(string_agg((x ->> 'token') || '=' || (x ->> 'voting'), ',' order by x ->> 'token'), '') from jsonb_array_elements(public.plan_push_claim(public.fn_uid(n), p, f)) x $$;
create function pg_temp.decide(n int, p uuid, o smallint) returns void language plpgsql as $$ begin perform pg_temp.login(n); perform public.close_poll(p, o); end $$;
create function pg_temp.used() returns bigint language sql as $$ select coalesce(sum(count), 0) from public.analyze_rate_limits where key like 'plan-send:user%' $$;
-- 새 투표를 만들고 보낸다. 앞의 투표는 지운다
create function pg_temp.fresh(f uuid[], p_decide boolean default false) returns uuid language plpgsql as $$ declare v uuid; begin
  delete from public.polls where user_id = public.fn_uid(1);
  perform pg_temp.clear(); v := pg_temp.poll(1, p_decide); perform pg_temp.send(1, v, f); return v; end $$;

insert into auth.users (id) select public.fn_uid(n) from generate_series(1, 14) n;
insert into auth.users (id, is_anonymous) values (public.fn_uid(90), true);
insert into public.friend_profiles (user_id, nickname) select public.fn_uid(n), '친구' || n from generate_series(1, 14) n;
select pg_temp.pair(1, 2) as ab \gset
select pg_temp.pair(1, 3) as ac \gset
select pg_temp.poll(1, false) as p \gset
select token as tok from public.polls where id = :'p' \gset

-- 1. 권한 -------------------------------------------------------------------------
set role anon;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_send(null,null)', 'plan_inbox()', 'plan_push_claim(null,null,null)', 'plan_vote_items(null)', 'poll_owner_json(null)']) f;
set role authenticated;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_push_claim(null,null,null)', 'plan_vote_items(null)', 'poll_owner_json(null)']) f;
select pg_temp.expect('select vote_seen_at from public.plan_shares', 'permission denied');
set role service_role;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_send(null,null)', 'plan_inbox()', 'plan_vote_items(null)']) f;
reset role;

-- 2. 보내기와 투표 항목 -------------------------------------------------------------------
select pg_temp.expect(format('select pg_temp.send(2, %L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_FOUND');
update public.polls set hidden_at = now() where id = :'p';
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'BAD_REQUEST');
update public.polls set hidden_at = null, poll_date = public.drawer_today() - 1 where id = :'p';
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'BAD_REQUEST');
update public.polls set poll_date = public.drawer_today() + 5, closes_at = now() where id = :'p';
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_DECIDED');
update public.polls set closes_at = now() + interval '5 days', closed_at = now() where id = :'p';
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_DECIDED');
update public.polls set closed_at = null, purge_at = now() where id = :'p';
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_FOUND');
update public.polls set purge_at = now() + interval '14 days' where id = :'p';
select pg_temp.ok(not exists (select 1 from public.plan_shares) and pg_temp.used() = 0, '거절하면 아무것도 남지 않음');
set role authenticated;
select pg_temp.login(1);
select pg_temp.ok(public.plan_send(:'p', array[:'ab', :'ab']::uuid[]) = jsonb_build_array(:'ab'), '보내기');
select pg_temp.login(2);
select public.plan_inbox() as i \gset
reset role;
select closes_at as closes from public.polls where id = :'p' \gset
select pg_temp.ok((:'i'::jsonb #> '{votes,0}') - 'share_id' = jsonb_build_object('pair_id', :'ab', 'nickname', '친구1', 'token', :'tok', 'region', '성수', 'kind', 'meal', 'date', public.drawer_today() + 5,
  'option_names', '["파스타집","둘째집"]'::jsonb, 'closes_at', :'closes'::timestamptz, 'closed', false, 'is_new', true), '받은 투표');
select pg_temp.ok(jsonb_array_length(:'i'::jsonb -> 'votes') = 1 and :'i'::jsonb -> 'shares' = '[]' and :'i'::jsonb -> 'plans' = '[]' and :'i'::jsonb -> 'summary' = '{"new_count":0,"next":null}', '약속과 요약에는 없음');
select pg_temp.ok(:'i' !~ '96777777' and :'i' !~ '"(votes|voters|my_votes)": *[0-9\[]*[0-9]', '회원 id와 득표 없음');
select pg_temp.ok(pg_temp.votes(3) = '' and pg_temp.votes(1) = '' and pg_temp.sent(1, :'p') = '[]' and pg_temp.voting(1, :'p') = jsonb_build_array(:'ab'), '고른 친구에게만, 보낸 사람은 vote_pair_ids 에만');
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.used() = 1, '다시 보내도 그대로');
-- 제목 재료는 공개 조회와 같다
select pg_temp.ok((select x -> 'region' = v -> 'region' and x -> 'kind' = v -> 'kind' and x -> 'date' = v -> 'date' and x -> 'closed' = v -> 'closed' and x -> 'closes_at' = v -> 'closes_at'
  from (select :'i'::jsonb #> '{votes,0}' as x, public.poll_public_view(:'tok', null) as v) t), '공개 조회와 같은 값');

-- 3. 본 것은 따로 기록한다 -----------------------------------------------------------------
select pg_temp.voting(1, :'p')::text as before \gset
select pg_temp.login(2);
select pg_temp.ok(public.plan_inbox(true) #>> '{votes,0,is_new}' = 'true' and public.plan_inbox() #>> '{votes,0,is_new}' = 'false', '본 투표');
select pg_temp.ok((select seen_at is null and vote_seen_at is not null from public.plan_shares) and pg_temp.voting(1, :'p')::text = :'before' and public.my_polls()::text !~ 'seen|dismiss', '본 것은 보낸 사람에게 없음');
-- 투표 초기화는 보낸 것을 바꾸지 않는다
select public.reset_poll_votes(:'p') is not null from pg_temp.login(1);
select pg_temp.ok(pg_temp.shown(2, :'p') = 'v-' and pg_temp.voting(1, :'p')::text = :'before', '초기화');

-- 4. 상태가 바뀔 때 ----------------------------------------------------------------------
select pg_temp.decide(1, :'p', 0::smallint);
select pg_temp.ok(pg_temp.shown(2, :'p') = '-s' and pg_temp.sent(1, :'p') = '[]' and pg_temp.voting(1, :'p') = jsonb_build_array(:'ab'), '정하면 약속으로 보이고 보낸 사람은 vote_pair_ids 그대로');
select pg_temp.login(2);
select pg_temp.ok(public.plan_inbox() #>> '{shares,0,is_new}' = 'true' and public.plan_inbox() #>> '{summary,new_count}' = '1', '투표를 봤어도 새 약속');
select pg_temp.decide(1, :'p', null);
select pg_temp.login(2);
select pg_temp.ok(pg_temp.shown(2, :'p') = 'v-' and public.plan_inbox() #>> '{votes,0,closed}' = 'true' and public.plan_inbox() #>> '{votes,0,is_new}' = 'false', '정한 곳 취소: 마감한 투표로 보임');
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ac'), 'NOT_DECIDED');
select pg_temp.decide(1, :'p', 1::smallint);
-- 정한 뒤 다시 보내면 약속으로 바뀌고 한도를 한 번 쓴다
select sent_at as s0 from public.plan_shares \gset
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.used() = 2, '약속으로 보내기');
select pg_temp.ok((select sent_at > :'s0' and not sent_voting from public.plan_shares), '보낸 시각');
select pg_temp.ok(pg_temp.sent(1, :'p') = jsonb_build_array(:'ab') and pg_temp.voting(1, :'p') = '[]' and pg_temp.shown(2, :'p') = '-s', '약속으로 바뀜');
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.used() = 2, '약속으로 다시 보내도 그대로');
select pg_temp.decide(1, :'p', null);
select pg_temp.ok(pg_temp.shown(2, :'p') = '--' and pg_temp.sent(1, :'p') = jsonb_build_array(:'ab') and pg_temp.voting(1, :'p') = '[]', '약속으로 보낸 뒤 정한 곳 취소: 사라짐');
-- 마감했지만 정하지 않음 (시간이 지남, 직접 마감, 후보가 하나 남음)
select pg_temp.fresh(array[:'ab']::uuid[]) as p \gset
update public.polls set closes_at = now() where id = :'p';
select pg_temp.login(2);
select pg_temp.ok(pg_temp.shown(2, :'p') = 'v-' and public.plan_inbox() #>> '{votes,0,closed}' = 'true' and public.plan_inbox() #>> '{votes,0,is_new}' = 'true', '마감한 투표');
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_DECIDED');
select pg_temp.decide(1, :'p', 0::smallint);
select pg_temp.ok(pg_temp.shown(2, :'p') = '-s', '마감한 뒤 정함');
-- 약속일 때 봤으면 취소한 뒤에도 새 투표가 아니다
select public.plan_inbox(true) is not null from pg_temp.login(2);
select pg_temp.decide(1, :'p', null);
select pg_temp.ok(public.plan_inbox() #>> '{votes,0,is_new}' = 'false', '약속일 때 본 것') from pg_temp.login(2);

-- 5. 사라지는 조건 -----------------------------------------------------------------------
select pg_temp.fresh(array[:'ab']::uuid[]) as p \gset
create function pg_temp.vanish(p uuid, p_do text, p_undo text, p_back text, p_name text) returns void language plpgsql as $$ begin
  if pg_temp.shown(2, p) <> 'v-' then raise exception 'EXPECT_FAIL: % 전', p_name; end if;
  execute p_do;
  if pg_temp.shown(2, p) <> '--' then raise exception 'EXPECT_FAIL: %', p_name; end if;
  execute p_undo;
  if pg_temp.shown(2, p) <> p_back then raise exception 'EXPECT_FAIL: % 되돌린 뒤', p_name; end if;
end $$;
select pg_temp.vanish(:'p', format('update public.polls set purge_at = now() where id = %L', :'p'), format('update public.polls set purge_at = now() + interval ''14 days'' where id = %L', :'p'), 'v-', '만료');
select pg_temp.vanish(:'p', 'update auth.users set banned_until = now() + interval ''1 day'' where id = public.fn_uid(1)', 'update auth.users set banned_until = null where id = public.fn_uid(1)', 'v-', '보낸 사람 정지');
select pg_temp.vanish(:'p', format('update public.polls set hidden_at = now() where id = %L', :'p'), format('select pg_temp.login(1), public.reopen_poll(%L)', :'p'), '--', '숨기고 다시 열기');
select pg_temp.ok(pg_temp.voting(1, :'p') = '[]' and pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.shown(2, :'p') = 'v-', '다시 열고 보내기');
select pg_temp.vanish(:'p', format('select pg_temp.login(1), public.plan_unsend(%L, array[%L]::uuid[])', :'p', :'ab'), 'select 1', '--', '취소');
select pg_temp.ok(pg_temp.voting(1, :'p') = '[]' and pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.shown(2, :'p') = 'v-', '취소하고 다시 보내기');
select pg_temp.vanish(:'p', format('select pg_temp.login(2), public.friend_disconnect(%L)', :'ab'), format('update public.friend_pairs set active = true, ended_at = null, connected_at = clock_timestamp() where id = %L', :'ab'), '--', '끊기');
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.shown(2, :'p') = 'v-', '다시 이은 뒤 보내기');
select pg_temp.vanish(:'p', format('select pg_temp.login(2), public.friend_block(%L, null)', :'ab'), format('update public.friend_pairs set active = true, ended_at = null where id = %L', :'ab'), '--', '차단');
delete from public.friend_blocks where user_id = public.fn_uid(2);
-- 취소한 투표는 정해도 나타나지 않고 정한 뒤 다시 보내면 약속이다
select pg_temp.fresh(array[:'ab']::uuid[]) as p \gset
select public.plan_unsend(:'p', array[:'ab']::uuid[]) from pg_temp.login(1);
select pg_temp.decide(1, :'p', 0::smallint);
select pg_temp.ok(pg_temp.shown(2, :'p') = '--', '취소한 뒤 정함');
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) is not null and pg_temp.sent(1, :'p') = jsonb_build_array(:'ab') and pg_temp.voting(1, :'p') = '[]', '정한 뒤 새로 보내기');

-- 6. 닫기와 누출 -------------------------------------------------------------------------
-- 닫음·봄·잠시 숨기기·알림 끔·기기 없음 어느 것이든 보낸 사람의 응답, 목록, 한도가 같다
create function pg_temp.owner_trace(p_pair uuid, p_do text) returns text language plpgsql as $$
declare v uuid := pg_temp.fresh(array[p_pair]); o text := ''; begin
  perform pg_temp.login(2);
  if p_do <> '' then execute p_do; end if;
  perform pg_temp.claimed(1, v, array[p_pair]);
  o := o || pg_temp.send(1, v, array[p_pair]) || pg_temp.voting(1, v) || pg_temp.sent(1, v) || pg_temp.used();
  perform pg_temp.decide(1, v, 0::smallint);
  o := o || pg_temp.voting(1, v) || pg_temp.sent(1, v) || pg_temp.send(1, v, array[p_pair]) || pg_temp.voting(1, v) || pg_temp.sent(1, v) || pg_temp.used();
  perform pg_temp.claimed(1, v, array[p_pair]);
  perform pg_temp.decide(1, v, null);
  o := o || pg_temp.voting(1, v) || pg_temp.sent(1, v) || pg_temp.used();
  perform public.plan_unsend(v, array[p_pair]);
  return o || pg_temp.voting(1, v) || pg_temp.sent(1, v) || (select string_agg(k, ',' order by k) from jsonb_object_keys(public.my_polls() -> 0) k);
end $$;
select pg_temp.owner_trace(:'ab', '') as plain \gset
select pg_temp.ok(pg_temp.owner_trace(:'ab', d) = :'plain', d) from unnest(array['select public.plan_inbox(true)', 'select public.plan_dismiss((public.plan_inbox() #>> ''{votes,0,share_id}'')::uuid)']) d;
update public.friend_profiles set paused = true where user_id = public.fn_uid(2);
select pg_temp.ok(pg_temp.owner_trace(:'ab', '') = :'plain', '잠시 숨기기');
update public.friend_profiles set paused = false where user_id = public.fn_uid(2);
select pg_temp.ok(pg_temp.owner_trace(:'ab', format('select public.friend_set_alert(%L, false)', :'ab')) = :'plain', '알림 끔');
select public.friend_set_alert(:'ab', true) from pg_temp.login(2);
-- 닫은 투표는 정하거나 다시 보내거나 다시 이어도 나타나지 않는다
select pg_temp.fresh(array[:'ab']::uuid[]) as p \gset
select public.plan_inbox() #>> '{votes,0,share_id}' as s from pg_temp.login(2) \gset
select pg_temp.login(3);
select pg_temp.expect(format('select public.plan_dismiss(%L)', :'s'), 'NOT_FOUND');
select pg_temp.login(1);
select pg_temp.expect(format('select public.plan_dismiss(%L)', :'s'), 'NOT_FOUND');
select public.plan_dismiss(:'s') from pg_temp.login(2);
select pg_temp.ok(pg_temp.shown(2, :'p') = '--', '닫음');
select pg_temp.decide(1, :'p', 0::smallint);
select pg_temp.ok(pg_temp.shown(2, :'p') = '--' and pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.shown(2, :'p') = '--', '닫은 뒤 정하고 다시 보냄');

-- 7. 상한 ------------------------------------------------------------------------------
select array_agg(pg_temp.pair(1, n)) as ten from generate_series(4, 12) n \gset
select pg_temp.fresh(:'ten'::uuid[] || :'ac'::uuid) as p \gset
select pg_temp.ok(jsonb_array_length(pg_temp.voting(1, :'p')) = 10, '10명');
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'LIMIT_EXCEEDED');
select pg_temp.decide(1, :'p', 0::smallint);
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ab'), 'LIMIT_EXCEEDED');
select pg_temp.ok(jsonb_array_length(pg_temp.send(1, :'p', :'ten'::uuid[])) = 9 and pg_temp.used() = 19 and jsonb_array_length(pg_temp.sent(1, :'p')) = 9 and pg_temp.voting(1, :'p') = jsonb_build_array(:'ac'), '바꿀 때도 사람마다 한 번');
insert into public.analyze_rate_limits (key, count, expires_at) values ('plan-send:user:' || public.fn_uid(1) || ':d:' || to_char(public.friend_now() at time zone 'Asia/Seoul', 'YYYY-MM-DD'), 30, now() + interval '1 day') on conflict (key) do update set count = 30;
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'p', :'ac'), 'LIMIT_EXCEEDED');
select pg_temp.ok(pg_temp.voting(1, :'p') = jsonb_build_array(:'ac') and pg_temp.shown(3, :'p') = '-s', '상한을 넘어도 이미 보이는 약속은 그대로');
-- 최근 100개
begin;
do $$ declare v uuid; begin
  for i in 1..105 loop
    insert into public.polls (user_id, region_label, kind, request_id) values (public.fn_uid(1), '성수' || i, 'meal', gen_random_uuid()) returning id into v;
    insert into public.plan_shares (poll_id, pair_id, recipient_id, sent_voting) select v, f.id, public.fn_uid(3), true from public.friend_pairs f where f.user_a = public.fn_uid(1) and f.user_b = public.fn_uid(3);
  end loop; end $$;
select pg_temp.login(3);
select pg_temp.ok(jsonb_array_length(public.plan_inbox() -> 'votes') = 100 and public.plan_inbox() #>> '{votes,0,region}' = '성수105' and public.plan_inbox() #> '{votes,0,option_names}' = '[]', '최근 100개');
rollback;

-- 8. 알림 ------------------------------------------------------------------------------
insert into public.friend_push_tokens (token, user_id, device_hash, updated_at) select pg_temp.token(n), public.fn_uid(n), sha256(n::text::bytea), public.friend_now() from generate_series(2, 3) n;
select pg_temp.fresh(array[:'ab']::uuid[]) as p \gset
set role service_role;
select pg_temp.ok(pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = pg_temp.token(2) || '=true' and pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = '', '투표 알림 한 번');
reset role;
select public.plan_unsend(:'p', array[:'ab']::uuid[]), pg_temp.send(1, :'p', array[:'ab']::uuid[]) from pg_temp.login(1);
select pg_temp.ok(pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = '', '취소하고 다시 보내도 한 번');
select pg_temp.decide(1, :'p', 0::smallint);
select pg_temp.ok(pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = '', '정하기만 하면 알리지 않음');
select pg_temp.send(1, :'p', array[:'ab']::uuid[]) is not null;
select pg_temp.ok(pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = pg_temp.token(2) || '=false' and pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = '', '약속 알림 따로 한 번');
-- 한도는 함께 센다 (같은 친구 하루 2번)
select pg_temp.ok((select count(*) = 1 from public.analyze_rate_limits where key like 'plan-push:pair%' and count = 2), '합산');
delete from public.polls where user_id = public.fn_uid(1);
select pg_temp.poll(1, false) as p \gset
select pg_temp.send(1, :'p', array[:'ab']::uuid[]) is not null;
select pg_temp.ok(pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = '', '세 번째는 알리지 않음');
-- 보낸 뒤 가져가기 전에 정하면 투표 알림을 보내지 않고, 다시 보낼 때의 약속 알림은 남는다
select pg_temp.fresh(array[:'ab']::uuid[]) as p \gset
select pg_temp.decide(1, :'p', 0::smallint);
select pg_temp.ok(pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = '', '정한 뒤의 투표 알림');
select pg_temp.send(1, :'p', array[:'ab']::uuid[]) is not null;
select pg_temp.ok(pg_temp.claimed(1, :'p', array[:'ab']::uuid[]) = pg_temp.token(2) || '=false', '약속 알림은 남음');
-- 봄, 닫음, 알림 끔, 잠시 숨기기, 밤
create function pg_temp.quiet(p_pair uuid, p_do text, p_undo text, p_name text) returns void language plpgsql as $$ declare v uuid := pg_temp.fresh(array[p_pair]); begin
  perform pg_temp.login(2); execute p_do;
  if pg_temp.claimed(1, v, array[p_pair]) <> '' then raise exception 'EXPECT_FAIL: %', p_name; end if;
  perform pg_temp.login(2); execute p_undo;
  if pg_temp.claimed(1, v, array[p_pair]) <> '' then raise exception 'EXPECT_FAIL: % 나중', p_name; end if;
end $$;
select pg_temp.quiet(:'ab', 'select public.plan_inbox(true)', 'select 1', '봄');
select pg_temp.quiet(:'ab', 'select public.plan_dismiss((public.plan_inbox() #>> ''{votes,0,share_id}'')::uuid)', 'select 1', '닫음');
select pg_temp.quiet(:'ab', format('select public.friend_set_alert(%L, false)', :'ab'), format('select public.friend_set_alert(%L, true)', :'ab'), '알림 끔');
select pg_temp.quiet(:'ab', 'update public.friend_profiles set paused = true where user_id = public.fn_uid(2)', 'update public.friend_profiles set paused = false where user_id = public.fn_uid(2)', '잠시 숨기기');
select pg_temp.quiet(:'ab', 'select pg_temp.at(''22:00'')', 'select pg_temp.at(''12:00'')', '밤');

-- 9. 삭제 ------------------------------------------------------------------------------
select pg_temp.fresh(array[:'ab', :'ac']::uuid[]) as p \gset
delete from auth.users where id = public.fn_uid(2);
select pg_temp.ok((select count(*) = 1 from public.plan_shares) and pg_temp.voting(1, :'p') = jsonb_build_array(:'ac'), '받은 사람 탈퇴');
select public.delete_poll(:'p') from pg_temp.login(1);
select pg_temp.ok(not exists (select 1 from public.plan_shares), '투표를 지움');
delete from auth.users where id::text like '96777777-%';
select pg_temp.clear();

create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $$ select now() $$;
drop function public.fn_uid(int);
select 'vote_shares.sql OK' as result;
