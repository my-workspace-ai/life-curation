-- 담았어요 표시와 연결 요청 확인 (plan_shares.sql 과 같은 방식). 실패하면 예외로 끝난다.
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


create function public.fn_uid(n int) returns uuid language sql immutable as $$ select ('95777777-00' || lpad(n::text, 2, '0') || '-4111-8111-111111111111')::uuid $$;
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



create function pg_temp.save(n int, t text, p_notify boolean, p_replace boolean default false) returns uuid language plpgsql as $$ begin perform pg_temp.login(n); return (public.save_received_notified(t, p_replace, p_notify) ->> 'course_id')::uuid; end $$;
create function pg_temp.saved(n int, p uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return (select x -> 'saved_pair_ids' from jsonb_array_elements(public.my_polls()) x where x ->> 'id' = p::text); end $$;
create function pg_temp.ask(n int, t text, p_name text default null) returns void language plpgsql as $$ begin perform pg_temp.login(n); perform public.plan_connect_request(t, coalesce(p_name, '친구' || n)); end $$;
create function pg_temp.reqs(n int) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return public.plan_connect_list(); end $$;
create function pg_temp.answer(n int, r uuid, a boolean, nick text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return public.plan_connect_answer(r, a, nick); end $$;
create function pg_temp.req(a int, b int) returns uuid language sql as $$ select id from public.plan_connects where owner_id = public.fn_uid(a) and requester_id = public.fn_uid(b) order by created_at desc limit 1 $$;
create function pg_temp.drop_course(n int, t text) returns void language sql as $$ delete from public.courses where user_id = public.fn_uid(n) and received_token = t $$;

insert into auth.users (id) select public.fn_uid(n) from generate_series(1, 50) n;
insert into auth.users (id, is_anonymous) values (public.fn_uid(90), true);
insert into public.friend_profiles (user_id, nickname) select public.fn_uid(n), '친구' || n from generate_series(1, 14) n;
select pg_temp.pair(1, 2) as ab \gset
select pg_temp.pair(1, 3) as ac \gset
select pg_temp.poll(1) as p \gset
select token as tok from public.polls where id = :'p' \gset

-- 1. 권한 -------------------------------------------------------------------------
set role anon;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['save_received_notified(null,null,null)', 'plan_inbox()', 'plan_connect_request(null,null)', 'plan_connect_list()', 'plan_connect_answer(null,null,null)',
  'plan_connect_open(null)', 'plan_connect_met(null)', 'plan_connect_live(null,null)', 'plan_connect_name(null,null)', 'poll_owner_json(null)', 'plan_share_sweep()']) f;
set role authenticated;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_connect_open(null)', 'plan_connect_met(null)', 'plan_connect_live(null,null)', 'plan_connect_name(null,null)', 'poll_owner_json(null)', 'plan_share_sweep()']) f;
select pg_temp.expect(q, 'permission denied') from unnest(array['select 1 from public.plan_connects', 'insert into public.plan_connects default values', 'update public.plan_connects set nickname = ''x'' where true', 'delete from public.plan_connects where true', 'select saved_course_id from public.plan_shares']) q;
set role service_role;
select pg_temp.expect('select 1 from public.plan_connects', 'permission denied');
select pg_temp.expect('select public.plan_connect_list()', 'permission denied');
reset role;
select pg_temp.ok((select relrowsecurity from pg_class where oid = 'public.plan_connects'::regclass) and not exists (select 1 from pg_policies where tablename = 'plan_connects'), 'RLS');
select pg_temp.ok((select count(*) = 14 and bool_and(p.proconfig @> array['search_path=""'] and p.prosecdef) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
  'plan_shares_saved_reset', 'courses_forget_saved_mark', 'save_received_notified', 'poll_owner_json', 'plan_inbox', 'plan_share_sweep', 'plan_connects_forget',
  'plan_connect_open', 'plan_connect_met', 'plan_connect_live', 'plan_connect_name', 'plan_connect_request', 'plan_connect_list', 'plan_connect_answer'])), 'search_path 와 security definer');
select pg_temp.login(90);
select pg_temp.expect(q, 'AUTH_REQUIRED') from unnest(array['select public.plan_connect_request(''x'', ''가'')', 'select public.plan_connect_list()', 'select public.plan_connect_answer(gen_random_uuid(), true)']) q;

-- 2. 담았어요 표시 ------------------------------------------------------------------
select pg_temp.login(2);
select pg_temp.ok(public.plan_inbox() -> 'saved_notice' = 'true', 'saved_notice');
select pg_temp.send(1, :'p', array[:'ab', :'ac']::uuid[]) is not null;
select pg_temp.ok(pg_temp.saved(1, :'p') = '[]', '담기 전');
select pg_temp.ok(pg_temp.save(2, :'tok', null) is not null and pg_temp.saved(1, :'p') = '[]', '동의하지 않고 담음');
select pg_temp.ok(pg_temp.save(2, :'tok', true) is not null and pg_temp.saved(1, :'p') = jsonb_build_array(:'ab'), '다시 담으며 동의');
select pg_temp.login(1);
select pg_temp.ok(public.my_polls()::text !~ '95777777|saved_at|saved_course', '회원 id와 시각 없음');
select pg_temp.ok(pg_temp.save(2, :'tok', null, true) is not null and pg_temp.saved(1, :'p') = jsonb_build_array(:'ab'), '생략은 그대로');
select pg_temp.ok(pg_temp.save(2, :'tok', false) is not null and pg_temp.saved(1, :'p') = '[]', '철회');
select pg_temp.save(3, :'tok', true), pg_temp.save(2, :'tok', true);
select pg_temp.ok(pg_temp.saved(1, :'p') = pg_temp.sent(1, :'p') and jsonb_array_length(pg_temp.saved(1, :'p')) = 2, '순서는 보낸 순서');
-- 링크로만 담음, 다른 약속
select pg_temp.ok(pg_temp.save(4, :'tok', true) is not null and (select count(*) = 2 from public.plan_shares where saved_course_id is not null), '링크로만 담으면 남지 않음');
select pg_temp.poll(1) as q \gset
select token as tok2 from public.polls where id = :'q' \gset
select pg_temp.send(1, :'q', array[:'ab']::uuid[]) is not null;
select pg_temp.ok(pg_temp.saved(1, :'q') = '[]' and pg_temp.saved(1, :'p') = pg_temp.sent(1, :'p'), '다른 약속과 섞이지 않음');
-- 담은 뒤에 보냄
select pg_temp.poll(1) as q3 \gset
select token as tok3 from public.polls where id = :'q3' \gset
select pg_temp.save(2, :'tok3', true), pg_temp.send(1, :'q3', array[:'ab']::uuid[]);
select pg_temp.ok(pg_temp.saved(1, :'q3') = '[]', '소급하지 않음');
-- 코스 삭제
select pg_temp.drop_course(2, :'tok');
select pg_temp.ok(pg_temp.saved(1, :'p') = jsonb_build_array(:'ac') and not exists (select 1 from public.plan_shares where saved_course_id is not null and pair_id = :'ab'), '코스 삭제');
select pg_temp.save(2, :'tok', null);
select pg_temp.ok(pg_temp.saved(1, :'p') = jsonb_build_array(:'ac'), '다시 담아도 동의 없이는 보이지 않음');
select pg_temp.save(2, :'tok', true);
-- 숨김(정지)과 되돌림, 정지 회원, 탈퇴 예정 회원
update public.polls set hidden_at = now() where id = :'p';
select pg_temp.ok(pg_temp.saved(1, :'p') = '[]', '숨긴 약속');
update public.polls set hidden_at = null where id = :'p';
update auth.users set banned_until = now() + interval '1 day' where id = public.fn_uid(2);
select pg_temp.ok(pg_temp.saved(1, :'p') = jsonb_build_array(:'ac'), '정지');
update auth.users set banned_until = null where id = public.fn_uid(2);
-- 보내기 취소
select public.plan_unsend(:'p', array[:'ac']::uuid[]) from pg_temp.login(1);
select pg_temp.ok(pg_temp.saved(1, :'p') = jsonb_build_array(:'ab') and not exists (select 1 from public.plan_shares where saved_course_id is not null and pair_id = :'ac'), '보내기 취소');
select pg_temp.send(1, :'p', array[:'ac']::uuid[]) is not null;
select pg_temp.ok(pg_temp.saved(1, :'p') = jsonb_build_array(:'ab'), '다시 보내면 새 동의');
-- 연결 해제 뒤 다시 연결
update public.friend_pairs set active = false, ended_at = now() where id = :'ab';
select pg_temp.ok(pg_temp.saved(1, :'p') = '[]', '연결 해제');
update public.friend_pairs set active = true, ended_at = null, connected_at = clock_timestamp() where id = :'ab';
select pg_temp.send(1, :'p', array[:'ab']::uuid[]) is not null;
select pg_temp.ok(pg_temp.sent(1, :'p') @> jsonb_build_array(:'ab') and pg_temp.saved(1, :'p') = '[]', '다시 연결');
select pg_temp.save(2, :'tok', true);
select pg_temp.ok(pg_temp.saved(1, :'p') = jsonb_build_array(:'ab'), '다시 담으며 동의');
-- 차단
insert into public.friend_blocks (user_id, blocked_user_id, nickname) values (public.fn_uid(2), public.fn_uid(1), '친구');
select pg_temp.ok(pg_temp.saved(1, :'p') = '[]', '차단');
delete from public.friend_blocks where user_id = public.fn_uid(2);
-- 약속 취소, 탈퇴
select pg_temp.save(3, :'tok', true);
delete from auth.users where id = public.fn_uid(3);
select pg_temp.ok(pg_temp.saved(1, :'p') = jsonb_build_array(:'ab'), '탈퇴');
select pg_temp.login(1);
select public.cancel_plan(:'p');
select pg_temp.ok(pg_temp.saved(1, :'p') = '[]', '약속 취소');

-- 3. 연결 요청 ----------------------------------------------------------------------
select pg_temp.poll(1) as p \gset
select token as tok from public.polls where id = :'p' \gset
select pg_temp.expect(format('select pg_temp.ask(5, %L)', t), 'NOT_FOUND') from unnest(array[:'tok', 'none']) t;
select pg_temp.expect('select pg_temp.ask(1, ' || quote_literal(:'tok') || ')', 'NOT_FOUND');
select pg_temp.save(n, :'tok', null) from unnest(array[2, 4, 5, 6, 7, 8, 20]) n;
select pg_temp.expect(format('select pg_temp.ask(5, %L, %L)', :'tok', x), 'BAD_REQUEST') from unnest(array['', '!!', '열두글자를넘기는아주긴이름']) x;
select pg_temp.login(5);
select pg_temp.expect(format('select public.plan_connect_request(%L, null)', :'tok'), 'BAD_REQUEST');
select pg_temp.ask(5, :'tok', '하린');
select pg_temp.ok((select nickname = '하린' from public.friend_profiles where user_id = public.fn_uid(5)), '이름 반영');
select pg_temp.reqs(1) as l \gset
select pg_temp.ok((:'l'::jsonb -> 0) - 'request_id' = jsonb_build_object('poll_id', :'p', 'nickname', '하린', 'plan_title', (select o.place_name from public.poll_options o join public.polls p on p.id = o.poll_id and p.decided_position = o.position where p.id = :'p')) and jsonb_array_length(:'l') = 1 and :'l' !~ '95777777', '목록의 값');
select pg_temp.ask(5, :'tok', '하린');
select pg_temp.ok((select count(*) = 1 from public.plan_connects) and pg_temp.reqs(5) = '[]' and pg_temp.reqs(6) = '[]', '약속과 회원에 하나, 만든 사람만');
select pg_temp.ok(pg_temp.req(1, 5) is not null, 'id');
select pg_temp.expect(format('select pg_temp.answer(%s, %L, true)', n, pg_temp.req(1, 5)), 'NOT_FOUND') from unnest(array[5, 6]) n;
-- 이름이 없으면 거절, 거절 뒤에도 같은 응답
select pg_temp.ok(pg_temp.answer(1, pg_temp.req(1, 5), false) = '{}' and pg_temp.answer(1, pg_temp.req(1, 5), false) = '{}' and pg_temp.reqs(1) = '[]', '거절');
select pg_temp.ask(5, :'tok', '하린');
select pg_temp.ok(pg_temp.reqs(1) = '[]' and (select status = 'declined' and nickname is null from public.plan_connects), '다시 요청해도 알리지 않음');
select pg_temp.expect(format('select pg_temp.answer(1, %L, true)', pg_temp.req(1, 5)), 'NOT_FOUND');
-- 이미 연결됨, 차단, 정지: 같은 응답과 같은 횟수
select pg_temp.ask(2, :'tok');
insert into public.friend_blocks (user_id, blocked_user_id, nickname) values (public.fn_uid(1), public.fn_uid(6), '친구');
select pg_temp.ask(6, :'tok');
update auth.users set banned_until = now() + interval '1 day' where id = public.fn_uid(1);
select pg_temp.ask(7, :'tok');
update auth.users set banned_until = null where id = public.fn_uid(1);
select pg_temp.ok((select count(*) = 1 from public.plan_connects) and (select count(*) = 3 and bool_and(count = 1) from public.analyze_rate_limits where key like 'plan-connect:%' and key !~ public.fn_uid(5)::text), '조용히 넘어가도 같은 처리');
-- 차단하면 지움
select pg_temp.ask(7, :'tok');
insert into public.friend_blocks (user_id, blocked_user_id, nickname) values (public.fn_uid(7), public.fn_uid(1), '친구');
select pg_temp.ok(pg_temp.req(1, 7) is null, '차단하면 지움');
-- 코스 삭제, 약속 취소·숨김이면 보이지 않고 답할 수 없음
select pg_temp.ask(8, :'tok');
select pg_temp.drop_course(8, :'tok');
select pg_temp.ok(pg_temp.reqs(1) = '[]', '담은 코스를 지움');
select pg_temp.expect(format('select pg_temp.answer(1, %L, %L)', pg_temp.req(1, 8), a), 'NOT_FOUND') from unnest(array[true, false]) a;
select pg_temp.save(8, :'tok', null);
update public.polls set hidden_at = now() where id = :'p';
select pg_temp.ok(pg_temp.reqs(1) = '[]', '숨긴 약속');
select pg_temp.expect(format('select pg_temp.ask(4, %L)', :'tok'), 'NOT_FOUND');
update public.polls set hidden_at = null where id = :'p';
-- 이름 없는 만든 사람
delete from public.friend_profiles where user_id = public.fn_uid(1);
select pg_temp.expect(format('select pg_temp.answer(1, %L, true)', pg_temp.req(1, 8)), 'NICKNAME_REQUIRED');
select pg_temp.expect(format('select pg_temp.answer(1, %L, true, %L)', pg_temp.req(1, 8), '!!'), 'BAD_REQUEST');
select pg_temp.answer(1, pg_temp.req(1, 8), true, '도윤') ->> 'pair_id' as pair \gset
select pg_temp.ok(pg_temp.answer(1, pg_temp.req(1, 8), true) ->> 'pair_id' = :'pair' and pg_temp.reqs(1) = '[]', '수락과 재전송');
select pg_temp.ok((select active and unseen_by = public.fn_uid(8) and accepted_at >= requested_at from public.friend_pairs where id = :'pair') and (select nickname is null and status = 'accepted' from public.plan_connects where id = pg_temp.req(1, 8)), '연결, 이름 지움');
select pg_temp.expect(format('select pg_temp.answer(1, %L, false)', pg_temp.req(1, 8)), 'NOT_FOUND');
-- 양쪽 친구 수 상한
select pg_temp.ask(4, :'tok');
select pg_temp.pair(1, n) from generate_series(31, 38) n;
select pg_temp.ok(public.friend_count(public.fn_uid(1)) = 10, '10명');
select pg_temp.expect(format('select pg_temp.answer(1, %L, true)', pg_temp.req(1, 4)), 'LIMIT_EXCEEDED');
delete from public.friend_pairs where public.fn_uid(31) in (user_a, user_b);
select pg_temp.pair(4, n) from generate_series(31, 40) n;
select pg_temp.expect(format('select pg_temp.answer(1, %L, true)', pg_temp.req(1, 4)), 'NOT_FOUND');
select pg_temp.ok((select status = 'open' from public.plan_connects where id = pg_temp.req(1, 4)), '실패하면 그대로');
-- 보관: 14일, 거절 기록은 남음
update public.plan_connects set created_at = now() - interval '15 days' where owner_id = public.fn_uid(1);
select pg_temp.ok(pg_temp.reqs(1) = '[]', '14일이 지난 요청');
select public.plan_share_sweep();
select pg_temp.ok((select array_agg(status) = '{declined}' from public.plan_connects), '거절 기록만 남음');
-- 한도: 하루 10번, 15일 20번, 성공하지 않은 요청도 센다
delete from public.analyze_rate_limits where key like 'plan-connect:%';
select pg_temp.ask(20, :'tok', '유진') from generate_series(1, 10);
select pg_temp.expect(format('select pg_temp.ask(20, %L, %L)', :'tok', '유진'), 'LIMIT_EXCEEDED');
update public.analyze_rate_limits set key = 'plan-connect:user:' || public.fn_uid(20) || ':d:' || (public.drawer_today() - 14) where key like 'plan-connect:%';
select pg_temp.ask(20, :'tok', '유진') from generate_series(1, 10);
select pg_temp.expect(format('select pg_temp.ask(20, %L, %L)', :'tok', '유진'), 'LIMIT_EXCEEDED');
update public.analyze_rate_limits set key = 'plan-connect:user:' || public.fn_uid(20) || ':d:' || (public.drawer_today() - 15) where key like 'plan-connect:%' and key like '%' || (public.drawer_today() - 14);
delete from public.analyze_rate_limits where key = 'plan-connect:user:' || public.fn_uid(20) || ':d:' || public.drawer_today();
select pg_temp.ask(20, :'tok', '유진');
-- 요청한 사람 탈퇴, 약속 삭제
delete from auth.users where id = public.fn_uid(20);
select pg_temp.ok(pg_temp.req(1, 20) is null, '탈퇴');
select public.delete_poll(:'p') from pg_temp.login(1);
select pg_temp.ok(not exists (select 1 from public.plan_connects), '약속을 지움');
-- 4. 요청 뒤 초대로 연결했다가 끊음: 누가 끊어도 옛 요청이 되살아나지 않는다. 다시 요청해도 같은 응답이다 -----------------------
create function pg_temp.join(a int, b int) returns uuid language plpgsql as $$ declare v jsonb; begin
  perform pg_temp.login(a); v := public.friend_create_direct_invite(null);
  perform pg_temp.login(b); return (public.friend_join_invite(v ->> 'code', null) ->> 'pair_id')::uuid; end $$;
insert into public.friend_profiles (user_id, nickname) select public.fn_uid(n), '친구' || n from generate_series(41, 49) n;
select pg_temp.poll(41) as p \gset
select token as tok from public.polls where id = :'p' \gset
select pg_temp.save(n, :'tok', null), pg_temp.ask(n, :'tok') from unnest(array[42, 43, 44]) n;
select pg_temp.ok(jsonb_array_length(pg_temp.reqs(41)) = 3, '요청');
create function pg_temp.off(n int, pr uuid) returns void language plpgsql as $$ begin perform pg_temp.login(n); perform public.friend_disconnect(pr); end $$;
select pg_temp.join(41, 42) as j2 \gset
select pg_temp.join(43, 41) as j3 \gset
select pg_temp.ok(jsonb_array_length(pg_temp.reqs(41)) = 1, '연결된 동안');
select pg_temp.off(42, :'j2');
select pg_temp.off(41, :'j3');
select pg_temp.ok(jsonb_array_length(pg_temp.reqs(41)) = 1 and pg_temp.reqs(41) -> 0 ->> 'nickname' = '친구44', '끊은 뒤에도 되살아나지 않음');
select pg_temp.expect(format('select pg_temp.answer(41, %L, %L)', pg_temp.req(41, n), a), 'NOT_FOUND') from unnest(array[42, 43]) n, unnest(array[true, false]) a;
select pg_temp.ask(n, :'tok') from unnest(array[42, 43, 44]) n;
select pg_temp.ok(jsonb_array_length(pg_temp.reqs(41)) = 1 and (select count(*) = 3 and bool_and(count = 2) from public.analyze_rate_limits where key like 'plan-connect:user:95777777-004_-%'), '다시 요청해도 같은 응답과 횟수');
select public.plan_share_sweep();
select pg_temp.ok((select bool_and(nickname is null and status = 'accepted') from public.plan_connects where requester_id in (public.fn_uid(42), public.fn_uid(43))) and pg_temp.req(41, 42) is not null, '이어졌던 요청의 이름을 지움');
-- 끊은 뒤 새 약속에서 요청하면 보인다
select pg_temp.poll(41) as p4 \gset
select token as tok4 from public.polls where id = :'p4' \gset
select pg_temp.save(42, :'tok4', null), pg_temp.ask(42, :'tok4');
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(pg_temp.reqs(41)) x where x ->> 'poll_id' = :'p4'), '끊은 뒤의 새 요청');
-- 수락하고 끊은 뒤 같은 약속에서 다시 요청
select pg_temp.answer(41, pg_temp.req(41, 44), true) ->> 'pair_id' as j4 \gset
select pg_temp.off(44, :'j4');
select pg_temp.ask(44, :'tok');
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(pg_temp.reqs(41))), '수락하고 끊은 뒤의 재요청');

-- 5. 거절된 사람이 지난 연결로 차단했다 풀어도 거절은 남는다 ------------------------------------------------
select pg_temp.join(41, 45) as j5 \gset
select pg_temp.off(45, :'j5');
select pg_temp.save(45, :'tok', null), pg_temp.ask(45, :'tok');
select pg_temp.answer(41, pg_temp.req(41, 45), false);
select pg_temp.login(45);
select public.friend_block(:'j5', null);
select public.plan_share_sweep();
select pg_temp.ok((select status = 'declined' and nickname is null from public.plan_connects where id = pg_temp.req(41, 45)), '차단해도 거절 기록은 남음');
select public.friend_unblock(id) from public.friend_blocks where user_id = public.fn_uid(45);
select pg_temp.ask(45, :'tok');
select pg_temp.ok(not pg_temp.reqs(41)::text like '%친구45%' and (select status = 'declined' from public.plan_connects where id = pg_temp.req(41, 45)), '차단을 풀어도 다시 보이지 않음');

-- 6. 투표로만 보낸 친구에게는 담음을 안내하지도 기록하지도 않는다 ------------------------------------------------
create function pg_temp.item(n int, t text) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return (select x from jsonb_array_elements(public.plan_inbox() -> 'shares') x where x ->> 'token' = t); end $$;
select pg_temp.join(41, 46) as j6 \gset
select pg_temp.poll(41, false) as v \gset
select token as vt from public.polls where id = :'v' \gset
select pg_temp.send(41, :'v', array[:'j6']::uuid[]) is not null;
select public.close_poll(:'v', 0::smallint) is not null from pg_temp.login(41);
select pg_temp.ok(pg_temp.item(46, :'vt') is not null and not pg_temp.item(46, :'vt') ? 'saved_notice', '투표로 보냄: 안내 없음');
select pg_temp.save(46, :'vt', true) is not null;
select pg_temp.ok(pg_temp.saved(41, :'v') = '[]' and (select saved_course_id is null from public.plan_shares where poll_id = :'v'), '투표로 보냄: 기록 없음');
select pg_temp.send(41, :'v', array[:'j6']::uuid[]) is not null;
select pg_temp.ok(pg_temp.saved(41, :'v') = '[]' and pg_temp.item(46, :'vt') -> 'saved_notice' = 'true', '약속으로 다시 보냄: 소급하지 않고 안내');
select pg_temp.save(46, :'vt', true) is not null;
select pg_temp.ok(pg_temp.saved(41, :'v') = jsonb_build_array(:'j6'), '안내를 보고 담음');

-- 7. 대기 중인 요청은 20건을 넘지 않는다 (14일 경계) ----------------------------------------------------------
do $$ declare i int; t text; pid uuid; k text := 'plan-connect:user:' || public.fn_uid(49) || ':d:'; begin
  for i in 1..30 loop
    delete from public.analyze_rate_limits where key like 'plan-receive%';
    pid := pg_temp.poll(48); select token into t from public.polls where id = pid;
    perform pg_temp.save(49, t, null);
    if i = 11 then
      update public.analyze_rate_limits set key = k || (public.drawer_today() - 14) where key = k || public.drawer_today();
      update public.plan_connects set created_at = now() - interval '13 days 23 hours 59 minutes' where requester_id = public.fn_uid(49);
    elsif i = 21 then
      update public.analyze_rate_limits set key = k || (public.drawer_today() - 13) where key = k || public.drawer_today();
    end if;
    begin perform pg_temp.ask(49, t); if i > 20 then raise exception 'EXPECT_FAIL: 20건 초과'; end if;
    exception when others then if sqlerrm not like '%LIMIT_EXCEEDED%' or i <= 20 then raise; end if; end;
  end loop;
end $$;
select pg_temp.ok(jsonb_array_length(pg_temp.reqs(48)) = 20, '대기 20건');
select pg_temp.ok((select bool_and(expires_at between now() + interval '15 days 23 hours' and now() + interval '16 days') from public.analyze_rate_limits where key like 'plan-connect:user:' || public.fn_uid(49) || '%'), '횟수는 16일 보관');

delete from auth.users where id::text like '95777777-%';
select pg_temp.ok(not exists (select 1 from public.plan_connects), '남지 않음');
select pg_temp.clear();

create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $$ select now() $$;
drop function public.fn_uid(int);
select 'saved_mark_connect.sql OK' as result;
