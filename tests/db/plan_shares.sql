-- 친구에게 약속 보내기 확인 (빈 DB + 전체 마이그레이션 뒤 실행. 앞의 테스트가 자기 데이터를 지운 뒤라 같은 DB를 쓴다). 실패하면 예외로 끝난다.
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


create function public.fn_uid(n int) returns uuid language sql immutable as $$ select ('97777777-00' || lpad(n::text, 2, '0') || '-4111-8111-111111111111')::uuid $$;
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
-- 받은 사람에게 보이는 투표의 토큰 목록
create function pg_temp.got(n int) returns text language plpgsql as $$ begin perform pg_temp.login(n);
  return (select coalesce(string_agg(x ->> 'token', ',' order by x ->> 'token'), '') from jsonb_array_elements(public.plan_inbox() -> 'shares') x); end $$;
create function pg_temp.sent(n int, p uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return (select x -> 'sent_pair_ids' from jsonb_array_elements(public.my_polls()) x where x ->> 'id' = p::text); end $$;
create function pg_temp.claim(n int, p uuid, f uuid[]) returns text language sql as $$
  select coalesce(string_agg(x ->> 'token', ',' order by x ->> 'token'), '') from jsonb_array_elements(public.plan_push_claim(public.fn_uid(n), p, f)) x $$;
create function pg_temp.token(n int, mark text default 'a') returns text language sql as $$ select 'ExponentPushToken[device' || n || mark || 'xxxxxxxxxx]' $$;
create function pg_temp.clear() returns void language sql as $$ delete from public.analyze_rate_limits where key like 'plan-%' $$;

insert into auth.users (id) select public.fn_uid(n) from generate_series(1, 14) n;
insert into auth.users (id, is_anonymous) values (public.fn_uid(90), true);
insert into public.friend_profiles (user_id, nickname) select public.fn_uid(n), '친구' || n from generate_series(1, 14) n;
select pg_temp.pair(1, 2) as ab \gset
select pg_temp.pair(1, 3) as ac \gset
select pg_temp.pair(2, 3) as bc \gset
select pg_temp.poll(1) as p \gset
select token as tok from public.polls where id = :'p' \gset

-- 1. 권한 -------------------------------------------------------------------------
set role anon;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_send(null,null)', 'plan_unsend(null,null)', 'plan_inbox()', 'plan_dismiss(null)', 'plan_push_claim(null,null,null)', 'plan_push_gone(null,null)']) f;
set role authenticated;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_push_claim(null,null,null)', 'plan_push_gone(null,null)', 'plan_share_sweep()', 'plan_share_items(null)', 'plan_share_live(null,null,null)', 'poll_owner_json(null)']) f;
select pg_temp.expect(q, 'permission denied') from unnest(array['select 1 from public.plan_shares', 'insert into public.plan_shares default values', 'update public.plan_shares set seen_at = null where true', 'delete from public.plan_shares where true']) q;
set role service_role;
select pg_temp.expect('select 1 from public.plan_shares', 'permission denied');
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_send(null,null)', 'plan_inbox()', 'plan_dismiss(null)', 'plan_share_sweep()']) f;
set role authenticated;
select pg_temp.login(null::int);
select pg_temp.expect('select public.' || f, 'AUTH_REQUIRED') from unnest(array[format('plan_send(%L, array[%L]::uuid[])', :'p', :'ab'), format('plan_unsend(%L, array[%L]::uuid[])', :'p', :'ab'), 'plan_dismiss(null)']) f;
select pg_temp.expect('select public.plan_inbox()', '로그인 필요');
select pg_temp.login(90);
select pg_temp.expect('select public.' || f, 'AUTH_REQUIRED') from unnest(array[format('plan_send(%L, array[%L]::uuid[])', :'p', :'ab'), format('plan_unsend(%L, array[%L]::uuid[])', :'p', :'ab'), 'plan_inbox()', 'plan_dismiss(null)']) f;

-- 2. 보내기 조건 --------------------------------------------------------------------
select pg_temp.login(2);
select pg_temp.expect(format('select public.plan_send(%L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_FOUND');
select pg_temp.expect(format('select public.plan_unsend(%L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_FOUND');
select pg_temp.login(1);
select pg_temp.expect(format('select public.plan_send(%L, %L)', :'p', f), 'BAD_REQUEST') from unnest(array['{}', '{null}']) f;
select pg_temp.expect(format('select public.plan_send(%L, null)', :'p'), 'BAD_REQUEST');
select pg_temp.expect(format('select public.plan_send(%L, array(select gen_random_uuid() from generate_series(1, 11)))', :'p'), 'BAD_REQUEST');
reset role;
select pg_temp.poll(1, false) as q \gset
select pg_temp.login(1);
select public.close_poll(:'q', null) is not null;   -- 열려 있는 투표는 보낼 수 있다(vote_shares.sql). 마감했지만 정하지 않은 투표는 보낼 수 없다
select pg_temp.expect(format('select public.plan_send(%L, array[%L]::uuid[])', :'q', :'ab'), 'NOT_DECIDED');
update public.polls set hidden_at = now() where id = :'p';
select pg_temp.expect(format('select public.plan_send(%L, array[%L]::uuid[])', :'p', :'ab'), 'BAD_REQUEST');
update public.polls set hidden_at = null, plan_date = public.drawer_today() - 1, plan_date_set = true where id = :'p';
select pg_temp.expect(format('select public.plan_send(%L, array[%L]::uuid[])', :'p', :'ab'), 'BAD_REQUEST');
update public.polls set plan_date = null, plan_date_set = false where id = :'p';
-- 남의 연결과 없는 연결은 빠진다
select pg_temp.ok(pg_temp.send(1, :'p', array[:'bc', gen_random_uuid()]::uuid[]) = '[]' and not exists (select 1 from public.plan_shares), '본인 연결만');

-- 3. 보내면 바로 보인다 ---------------------------------------------------------------
set role authenticated;
select pg_temp.ok(public.plan_send(:'p', array[:'ab', :'bc']::uuid[]) = jsonb_build_array(:'ab'), '보내기');
select pg_temp.login(2);
select public.plan_inbox() as i \gset
reset role;
select pg_temp.ok((:'i'::jsonb #> '{shares,0}') - array['share_id', 'time', 'saved_date', 'saved_time', 'saved_notice'] = jsonb_build_object('pair_id', :'ab', 'nickname', '친구1', 'token', :'tok', 'title', '성수 약속', 'date', public.drawer_today() + 5, 'place_name', '파스타집', 'stop_count', 1, 'course_id', null, 'is_new', true, 'changed', false), '받은 약속');
select pg_temp.ok(:'i'::jsonb -> 'plans' = '[]' and :'i'::jsonb #>> '{summary,new_count}' = '1' and :'i'::jsonb #> '{summary,next}' = :'i'::jsonb #> '{shares,0}', '홈 요약');
select pg_temp.ok(:'i' !~ '97777777', '회원 id 없음');
select pg_temp.ok(pg_temp.got(3) = '' and pg_temp.got(1) = '' and pg_temp.got(2) = :'tok', '고른 친구에게만');
select pg_temp.ok(pg_temp.sent(1, :'p') = jsonb_build_array(:'ab') and pg_temp.sent(1, :'q') = '[]', '보낸 사람의 목록');
-- 멱등
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab', :'ab']::uuid[]) = jsonb_build_array(:'ab') and (select count(*) = 1 from public.plan_shares) and (select sum(count) = 1 from public.analyze_rate_limits where key like 'plan-send:user%'), '다시 보내도 그대로');
-- 본 것과 바뀜
select (public.plan_inbox(true) #>> '{shares,0,is_new}') = 'true' as t from pg_temp.login(2) \gset
select pg_temp.ok(:'t' and (public.plan_inbox() #>> '{shares,0,is_new}') = 'false' and (public.plan_inbox() #>> '{summary,new_count}') = '0' and public.plan_inbox() #> '{summary,next}' = 'null', '본 약속');
select pg_temp.ok(pg_temp.sent(1, :'p') = jsonb_build_array(:'ab') and public.my_polls()::text !~ 'seen', '본 것은 보낸 사람에게 없음');
select public.set_poll_date(:'p', public.drawer_today() + 8) is not null;
select pg_temp.login(2);
select pg_temp.ok((public.plan_inbox(true) #>> '{shares,0,changed}') = 'true' and (public.plan_inbox() #>> '{shares,0,changed}') = 'false', '담지 않은 약속이 바뀜');
-- 담기
select public.save_received_course(:'tok') ->> 'course_id' as c \gset
select pg_temp.ok((public.plan_inbox() #>> '{shares,0,course_id}') = :'c' and (public.plan_inbox() #>> '{plans,0,course_id}') = :'c' and (public.plan_inbox() #>> '{shares,0,changed}') = 'false', '담은 약속');
select pg_temp.login(1);
select public.set_poll_date(:'p', public.drawer_today() + 9) is not null;
select pg_temp.login(2);
select pg_temp.ok((public.plan_inbox() #>> '{shares,0,changed}') = 'true' and (public.plan_inbox() #>> '{plans,0,changed}') = 'true', '담은 약속이 바뀜');
select pg_temp.ok(pg_temp.sent(1, :'p') = jsonb_build_array(:'ab'), '담은 것은 보낸 사람에게 없음');
-- 홈 요약은 지난 약속을 빼고 가까운 날짜부터
select pg_temp.poll(3) as r1 \gset
select pg_temp.poll(3) as r2 \gset
select public.set_poll_date(:'r1', public.drawer_today() + 30) is not null;
select public.set_poll_date(:'r2', public.drawer_today() + 2) is not null;
select public.plan_send(x, array[:'bc']::uuid[]) is not null from unnest(array[:'r1', :'r2']::uuid[]) x;
select pg_temp.login(2);
select pg_temp.ok(public.plan_inbox() #>> '{summary,new_count}' = '2' and public.plan_inbox() #>> '{summary,next,date}' = (public.drawer_today() + 2)::text, '가장 가까운 새 약속');
update public.polls set plan_date = public.drawer_today() - 1 where id = :'r2';
select pg_temp.ok(public.plan_inbox() #>> '{summary,new_count}' = '1' and jsonb_array_length(public.plan_inbox() -> 'shares') = 3, '지난 약속');

-- 보이지 않는 약속을 거른 뒤 최근 100개까지 센다
begin;
create function pg_temp.copy(p uuid, p_pair uuid, n int, p_valid boolean, p_ago interval) returns void language plpgsql as $$
declare v uuid; begin
  for i in 1..n loop
    insert into public.polls (user_id, region_label, poll_date, kind, closed_at, decided_position, request_id, purge_at)
    select user_id, region_label, poll_date, kind, closed_at, case when p_valid then decided_position end, gen_random_uuid(), purge_at from public.polls where id = p returning id into v;
    insert into public.poll_options (poll_id, position, place_name, address, lat, lng) select v, position, place_name, address, lat, lng from public.poll_options where poll_id = p;
    insert into public.plan_shares (poll_id, pair_id, recipient_id, sent_at) values (v, p_pair, public.fn_uid(2), clock_timestamp() - p_ago);
  end loop;
end $$;
update public.friend_pairs set connected_at = now() - interval '2 days' where id = :'bc';
update public.plan_shares set sent_at = now() - interval '1 day' where poll_id = :'r1';
select pg_temp.copy(:'r1', :'bc', 120, false, '1 hour');
select pg_temp.login(2);
select pg_temp.ok(pg_temp.got(2) ~ (select token from public.polls where id = :'r1'), '보이지 않는 약속이 100개를 넘어도 유효한 약속은 보임');
select pg_temp.copy(:'r1', :'bc', 100, true, '2 hours');
select pg_temp.ok(jsonb_array_length(public.plan_inbox() -> 'shares') = 100 and pg_temp.got(2) !~ (select token from public.polls where id = :'r1'), '유효한 약속은 최근 100개');
rollback;

-- 4. 사라지는 조건 -------------------------------------------------------------------
create function pg_temp.vanish(p_do text, p_undo text, p_name text, p_back boolean) returns void language plpgsql as $$
declare t text; begin
  select token into t from public.polls where user_id = public.fn_uid(1) and decided_position is not null;
  if pg_temp.got(2) !~ t then raise exception 'EXPECT_FAIL: % 전', p_name; end if;
  execute p_do;
  if pg_temp.got(2) ~ t then raise exception 'EXPECT_FAIL: %', p_name; end if;
  execute p_undo;
  if (pg_temp.got(2) ~ t) is distinct from p_back then raise exception 'EXPECT_FAIL: % 되돌린 뒤', p_name; end if;
end $$;
select pg_temp.vanish(format('update public.polls set purge_at = now() where id = %L', :'p'), format('update public.polls set purge_at = now() + interval ''20 days'' where id = %L', :'p'), '만료', true);
select pg_temp.vanish(format('select pg_temp.login(1), public.close_poll(%L, null)', :'p'), format('select pg_temp.login(1), public.close_poll(%L, 0::smallint)', :'p'), '정한 곳 취소', true);
select pg_temp.vanish('update auth.users set banned_until = now() + interval ''1 day'' where id = public.fn_uid(1)', 'update auth.users set banned_until = null where id = public.fn_uid(1)', '보낸 사람 정지', true);
-- 숨김 뒤 다시 열기, 취소, 끊었다 다시 잇기는 다시 보내야 보인다
select pg_temp.vanish(format('update public.polls set hidden_at = now() where id = %L', :'p'), format('select pg_temp.login(1), public.reopen_poll(%L)', :'p'), '다시 열기', false);
select pg_temp.ok(pg_temp.sent(1, :'p') = '[]' and pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.got(2) ~ :'tok', '다시 열고 다시 보내기');
select pg_temp.vanish(format('select pg_temp.login(1), public.plan_unsend(%L, array[%L]::uuid[])', :'p', :'ab'), 'select 1', '취소', false);
select pg_temp.ok(pg_temp.sent(1, :'p') = '[]' and (select count(*) = 1 from public.courses where id = :'c'), '취소해도 담은 코스는 남음');
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.got(2) ~ :'tok', '취소하고 다시 보내기');
select pg_temp.ok((public.plan_inbox() #>> '{shares,0,is_new}') = 'false', '다시 보내도 새 약속이 아님') from pg_temp.login(2);
select pg_temp.vanish(format('select pg_temp.login(2), public.friend_disconnect(%L)', :'ab'), format('update public.friend_pairs set active = true, ended_at = null, connected_at = now() where id = %L', :'ab'), '끊기', false);
select pg_temp.ok(pg_temp.sent(1, :'p') = '[]', '다시 이은 뒤');
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.got(2) ~ :'tok', '다시 이은 뒤 보내기');
select pg_temp.vanish(format('select pg_temp.login(2), public.friend_block(%L, null)', :'ab'), format('update public.friend_pairs set active = true, ended_at = null where id = %L', :'ab'), '차단', false);
select pg_temp.ok((select count(*) = 1 from public.courses where id = :'c'), '차단해도 담은 코스는 남음');
delete from public.friend_blocks where user_id = public.fn_uid(2);
-- 끊은 연결과 정지된 친구는 sent 에 없다 (friend_state 와 같다)
update public.friend_pairs set active = false where id = :'ab';
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = '[]', '끊은 연결');
update public.friend_pairs set active = true, connected_at = now() where id = :'ab';
update auth.users set banned_until = now() + interval '1 day' where id = public.fn_uid(2);
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = '[]', '정지된 친구');
select pg_temp.login(2);
select pg_temp.expect('select public.plan_inbox()', 'AUTH_REQUIRED');
update auth.users set banned_until = null where id = public.fn_uid(2);

-- 5. 닫기 ------------------------------------------------------------------------
select pg_temp.clear();
select pg_temp.send(1, :'p', array[:'ab']::uuid[]) is not null;
select pg_temp.login(2);
select x ->> 'share_id' as s from jsonb_array_elements(public.plan_inbox() -> 'shares') x where x ->> 'token' = :'tok' \gset
select pg_temp.login(3);
select pg_temp.expect(format('select public.plan_dismiss(%L)', :'s'), 'NOT_FOUND');
select pg_temp.login(1);
select pg_temp.expect(format('select public.plan_dismiss(%L)', :'s'), 'NOT_FOUND');
select pg_temp.sent(1, :'p')::text as before \gset
select sum(count) as used from public.analyze_rate_limits where key like 'plan-send:user%' \gset
select pg_temp.login(2);
select public.plan_dismiss(:'s'), public.plan_dismiss(:'s');
select pg_temp.ok(pg_temp.got(2) !~ :'tok' and pg_temp.sent(1, :'p')::text = :'before', '닫기는 보낸 사람에게 드러나지 않음');
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and (select sum(count) = :used from public.analyze_rate_limits where key like 'plan-send:user%') and pg_temp.got(2) !~ :'tok', '닫은 뒤 다시 보내기');
select pg_temp.login(1);
select public.plan_unsend(:'p', array[:'ab']::uuid[]);
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.sent(1, :'p') = jsonb_build_array(:'ab') and pg_temp.got(2) !~ :'tok', '취소하고 다시 보내도 나타나지 않음');
update public.friend_pairs set connected_at = clock_timestamp() where id = :'ab';
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.got(2) !~ :'tok', '다시 이어도 나타나지 않음');
-- 링크로는 여전히 담을 수 있다
select pg_temp.login(2);
select pg_temp.ok((public.save_received_course(:'tok') ->> 'course_id') = :'c', '링크 담기');

-- 6. 상한 ------------------------------------------------------------------------
select pg_temp.clear();
select pg_temp.poll(1) as l \gset
select array_agg(pg_temp.pair(1, n)) as ten from generate_series(4, 12) n \gset
select pg_temp.ok(jsonb_array_length(pg_temp.send(1, :'l', :'ten'::uuid[] || :'ac'::uuid)) = 10, '10명');
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'l', :'ab'), 'LIMIT_EXCEEDED');
select pg_temp.login(1);
select public.plan_unsend(:'l', array[:'ac']::uuid[]);
select pg_temp.ok(jsonb_array_length(pg_temp.send(1, :'l', array[:'ab']::uuid[])) = 1, '취소하면 자리가 남음');
-- 같은 친구에게 하루 5번 (취소하고 다시 보낸 것도)
select pg_temp.clear();
select public.plan_unsend(:'l', array[:'ab']::uuid[]) is not null, pg_temp.send(1, :'l', array[:'ab']::uuid[]) is not null from generate_series(1, 5);
select public.plan_unsend(:'l', array[:'ab']::uuid[]);
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'l', :'ab'), 'LIMIT_EXCEEDED');
select pg_temp.ok(pg_temp.sent(1, :'l')::text !~ :'ab', '상한을 넘으면 보내지 않음');
select pg_temp.clear();
insert into public.analyze_rate_limits (key, count, expires_at) values ('plan-send:user:' || public.fn_uid(1) || ':d:' || to_char(public.friend_now() at time zone 'Asia/Seoul', 'YYYY-MM-DD'), 30, now() + interval '1 day');
select pg_temp.expect(format('select pg_temp.send(1, %L, array[%L]::uuid[])', :'l', :'ab'), 'LIMIT_EXCEEDED');
select pg_temp.ok(jsonb_array_length(pg_temp.send(1, :'l', :'ten'::uuid[])) = 9, '이미 보낸 친구는 상한과 관계없음');
select pg_temp.clear();

-- 7. 알림 ------------------------------------------------------------------------
insert into public.friend_push_tokens (token, user_id, device_hash, updated_at) select pg_temp.token(n, m), public.fn_uid(n), sha256((n || m)::bytea), public.friend_now() from generate_series(2, 5) n, unnest(array['a', 'b']) m;
delete from public.friend_push_tokens where token in (pg_temp.token(2, 'b'), pg_temp.token(4, 'a'), pg_temp.token(4, 'b'), pg_temp.token(5, 'b'));
select id as ad from public.friend_pairs where user_a = public.fn_uid(1) and user_b = public.fn_uid(4) \gset
select id as ae from public.friend_pairs where user_a = public.fn_uid(1) and user_b = public.fn_uid(5) \gset
create function pg_temp.fresh(f uuid[]) returns uuid language plpgsql as $$ declare v uuid; begin
  delete from public.polls where user_id = public.fn_uid(1) and id not in (select poll_id from public.plan_shares where dismissed_at is not null);
  perform pg_temp.clear(); v := pg_temp.poll(1); perform pg_temp.send(1, v, f); return v; end $$;
select pg_temp.fresh(array[:'ab', :'ac', :'ad']::uuid[]) as x \gset
set role service_role;
select pg_temp.ok(pg_temp.claim(2, :'x', array[:'ab']::uuid[]) = '', '보낸 사람이 아니면 없음');
select pg_temp.ok(pg_temp.claim(1, :'x', array[:'ab', :'ac', :'ad']::uuid[]) = concat_ws(',', pg_temp.token(2), pg_temp.token(3), pg_temp.token(3, 'b')), '등록한 기기만');
select pg_temp.ok(pg_temp.claim(1, :'x', array[:'ab', :'ac']::uuid[]) = '', '한 번만');
reset role;
select pg_temp.login(1);
select public.plan_unsend(:'x', array[:'ab']::uuid[]), pg_temp.send(1, :'x', array[:'ab']::uuid[]);
select pg_temp.ok(pg_temp.claim(1, :'x', array[:'ab']::uuid[]) = '', '취소하고 다시 보내도 한 번만');
-- 밤
select pg_temp.fresh(array[:'ab']::uuid[]) as x \gset
select pg_temp.at('22:00');
select pg_temp.ok(pg_temp.claim(1, :'x', array[:'ab']::uuid[]) = '' and pg_temp.got(2) ~ (select token from public.polls where id = :'x'), '22시에는 앱에서만');
select pg_temp.at('12:00');
select pg_temp.ok(pg_temp.claim(1, :'x', array[:'ab']::uuid[]) = '', '밤에 보낸 것은 나중에도 알리지 않음');
select pg_temp.fresh(array[:'ab']::uuid[]) as x \gset
select pg_temp.at('07:59');
select pg_temp.ok(pg_temp.claim(1, :'x', array[:'ab']::uuid[]) = '', '8시 전');
select pg_temp.at('21:50');
select pg_temp.fresh(array[:'ab']::uuid[]) as x \gset
select pg_temp.ok((select x ->> 'ttl' = '600' from jsonb_array_elements(public.plan_push_claim(public.fn_uid(1), :'x', array[:'ab']::uuid[])) x), '22시 전에 도착할 때만');
select pg_temp.at('08:00');
select pg_temp.fresh(array[:'ab']::uuid[]) as x \gset
select pg_temp.ok((select x ->> 'ttl' = '10800' from jsonb_array_elements(public.plan_push_claim(public.fn_uid(1), :'x', array[:'ab']::uuid[])) x), '8시부터');
select pg_temp.at('12:00');
-- 알림 끔, 잠시 숨기기, 다시 켠 뒤의 숨김, 본 것, 닫음, 담음, 오래된 토큰. 응답과 목록은 같다
create function pg_temp.quiet(p_do text, p_undo text, p_name text) returns void language plpgsql as $$
declare f uuid[] := array(select id from public.friend_pairs where user_a = public.fn_uid(1) and user_b = public.fn_uid(5)); v uuid; s text; begin
  v := pg_temp.fresh(f);
  if pg_temp.sent(1, v) <> to_jsonb(f) then raise exception 'EXPECT_FAIL: % 보낸 목록', p_name; end if;
  perform pg_temp.login(5);
  execute p_do;
  if pg_temp.claim(1, v, f) <> '' then raise exception 'EXPECT_FAIL: %', p_name; end if;
  if pg_temp.sent(1, v) <> to_jsonb(f) or pg_temp.send(1, v, f) <> to_jsonb(f) then raise exception 'EXPECT_FAIL: % 응답', p_name; end if;
  execute p_undo;
  v := pg_temp.fresh(f);
  if pg_temp.claim(1, v, f) <> pg_temp.token(5) then raise exception 'EXPECT_FAIL: % 되돌린 뒤', p_name; end if;
end $$;
select pg_temp.quiet(format('select public.friend_set_alert(%L, false)', :'ae'), format('select pg_temp.login(5), public.friend_set_alert(%L, true)', :'ae'), '알림 끔');
select pg_temp.quiet('update public.friend_profiles set paused = true where user_id = public.fn_uid(5)', 'update public.friend_profiles set paused = false where user_id = public.fn_uid(5)', '잠시 숨기기');
select pg_temp.quiet('update public.friend_profiles set hidden_until = now() + interval ''1 day'' where user_id = public.fn_uid(5)', 'update public.friend_profiles set hidden_until = null where user_id = public.fn_uid(5)', '다시 켠 뒤');
select pg_temp.quiet('select public.plan_inbox(true)', 'select 1', '이미 봄');
select pg_temp.quiet('select public.plan_dismiss((public.plan_inbox() #>> ''{shares,0,share_id}'')::uuid)', 'select 1', '닫음');
select pg_temp.quiet('select public.save_received_course(public.plan_inbox() #>> ''{shares,0,token}'')', 'select 1', '담음');
select pg_temp.quiet('update public.friend_push_tokens set updated_at = public.friend_now() - interval ''61 days'' where user_id = public.fn_uid(5)', 'update public.friend_push_tokens set updated_at = public.friend_now() where user_id = public.fn_uid(5)', '오래된 토큰');
select pg_temp.ok(pg_temp.claim(1, :'x', null) = '' , '빈 목록');
-- 잠시 숨기는 중에도 보내고 받은 목록은 보인다 (장소 비교만 숨긴다)
update public.friend_profiles set paused = true where user_id in (public.fn_uid(1), public.fn_uid(5));
select pg_temp.fresh(array[:'ae']::uuid[]) as x \gset
select pg_temp.ok(pg_temp.got(5) = (select token from public.polls where id = :'x'), '잠시 숨기는 중');
update public.friend_profiles set paused = false where true;
-- 하루 상한: 같은 친구 2번, 받는 회원 5번
select pg_temp.clear();
create function pg_temp.push(n int, f uuid) returns text language plpgsql as $$ declare v uuid := pg_temp.poll(n); begin
  delete from public.analyze_rate_limits where key like 'plan-send%'; perform pg_temp.send(n, v, array[f]); return pg_temp.claim(n, v, array[f]); end $$;
select pg_temp.ok(array_agg(pg_temp.push(1, :'ae')) = array[pg_temp.token(5), pg_temp.token(5), ''], '같은 친구 하루 2번') from generate_series(1, 3);
select pg_temp.ok(array_agg(pg_temp.push(n, pg_temp.pair(n, 5)) order by n) = array[pg_temp.token(5), pg_temp.token(5), pg_temp.token(5), ''], '받는 회원 하루 5번') from generate_series(6, 9) n;
-- 못 쓰는 토큰: 가져간 뒤 다시 등록한 것은 남긴다
update public.friend_push_tokens set updated_at = public.friend_now() + interval '1 minute' where token = pg_temp.token(3);
select public.friend_now() as t0 \gset
set role service_role;
select public.plan_push_gone(array[pg_temp.token(2), pg_temp.token(3)], :'t0');
reset role;
select pg_temp.ok((select string_agg(token, ',' order by token) from public.friend_push_tokens) = concat_ws(',', pg_temp.token(3), pg_temp.token(3, 'b'), pg_temp.token(5)), '토큰 정리');

-- 8. 삭제 ------------------------------------------------------------------------
select pg_temp.fresh(array[:'ab', :'ac', :'ae']::uuid[]) as x \gset
select public.delete_poll(:'x');
select pg_temp.ok(not exists (select 1 from public.plan_shares where poll_id = :'x'), '투표를 지우면 지움');
select pg_temp.fresh(array[:'ab', :'ac', :'ae']::uuid[]) as x \gset
update public.polls set purge_at = now() where id = :'x';
select public.purge_expired_polls();
select pg_temp.ok(not exists (select 1 from public.plan_shares where poll_id = :'x'), '만료되면 지움');
select pg_temp.fresh(array[:'ab', :'ac', :'ae']::uuid[]) as x \gset
delete from auth.users where id = public.fn_uid(2);
select pg_temp.ok((select count(*) = 2 from public.plan_shares where poll_id = :'x') and not exists (select 1 from public.plan_shares where recipient_id = public.fn_uid(2)), '받은 사람 탈퇴');
insert into public.plan_shares (poll_id, pair_id, recipient_id) values (gen_random_uuid(), :'ac', public.fn_uid(3)), (:'x', gen_random_uuid(), public.fn_uid(3));
select public.plan_share_sweep();
select pg_temp.ok((select count(*) = 2 from public.plan_shares where poll_id = :'x') and (select count(*) = 0 from public.plan_shares s where not exists (select 1 from public.polls p where p.id = s.poll_id)), '남은 행 정리');
delete from auth.users where id = public.fn_uid(1);
select pg_temp.ok(not exists (select 1 from public.plan_shares where poll_id = :'x'), '보낸 사람 탈퇴');
delete from auth.users where id::text like '97777777-%';
select pg_temp.ok(not exists (select 1 from public.plan_shares) and not exists (select 1 from public.friend_pairs), '모두 탈퇴');
select pg_temp.clear();
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $$ select now() $$;
drop function public.fn_uid(int);
select 'plan_shares.sql OK' as result;
