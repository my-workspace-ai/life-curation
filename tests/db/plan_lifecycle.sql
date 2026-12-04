-- 바로 약속, 약속 시간, 약속 취소 확인 (plan_shares.sql 과 같은 방식). 실패하면 예외로 끝난다.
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


-- 받은 목록
create function pg_temp.box(n int, p_seen boolean default false) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return public.plan_inbox(p_seen); end $$;
create function pg_temp.mine(n int, p uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return (select x from jsonb_array_elements(public.my_polls()) x where x ->> 'id' = p::text); end $$;
create function pg_temp.save(n int, p_token text, p_replace boolean default false) returns uuid language plpgsql as $$ begin perform pg_temp.login(n); return (public.save_received_course(p_token, p_replace) ->> 'course_id')::uuid; end $$;
create function pg_temp.cancel(n int, p uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.login(n); return public.cancel_plan(p); end $$;
-- 새 약속을 만들고 2·3번에게 보낸다
create function pg_temp.fresh() returns uuid language plpgsql as $$ declare v uuid; begin
  delete from public.analyze_rate_limits where key like 'plan-send:%' or key like 'plan-push:%'; v := pg_temp.poll(1);
  perform pg_temp.send(1, v, array(select id from public.friend_pairs where user_a = public.fn_uid(1) and active)); return v; end $$;
create function pg_temp.tok(p uuid) returns text language sql as $$ select token from public.polls where id = p $$;
create function pg_temp.cancelled(n int) returns int language sql as $$ select jsonb_array_length(pg_temp.box(n) -> 'cancelled') $$;
create function pg_temp.link(n int, p_course uuid) returns text language sql as $$ select x ->> 'link' from jsonb_array_elements(pg_temp.box(n) -> 'plans') x where x ->> 'course_id' = p_course::text $$;
create function pg_temp.day(n int) returns date language sql security definer as $$ select public.drawer_today() + n $$;
create function pg_temp.mkplace(n int, p_name text, p_origin text default 'ai', p_addr text default '서울 성동구 1') returns uuid language plpgsql as $$ declare v_post uuid; v uuid; begin
  insert into public.posts (user_id, post_key, source_url, source_platform, caption) values (public.fn_uid(n), 'k' || gen_random_uuid(), 'https://youtu.be/x', 'youtube', '') returning id into v_post;
  insert into public.places (user_id, post_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin)
  values (public.fn_uid(n), v_post, 0, p_name, p_addr, '양식', 37.5, 127, 'https://map.naver.com/x', 'https://map.kakao.com/x', p_origin) returning id into v;
  return v; end $$;
create function pg_temp.mkcourse(n int, p_places uuid[], p_date date default null) returns uuid language plpgsql as $$ begin perform pg_temp.login(n);
  return public.save_course('우리 집 앞', '비밀 동네', p_date, 'walk', 2::smallint, (
    select jsonb_agg(jsonb_build_object('slot', (array['lunch','cafe','sight','dinner'])[i], 'source', 'saved', 'place_id', pl.id, 'place_name', pl.place_name, 'address', pl.address, 'category', pl.category,
      'lat', pl.lat, 'lng', pl.lng, 'naver_map_url', pl.naver_map_url, 'kakao_map_url', pl.kakao_map_url, 'leg_distance_m', case when i > 1 then 100 end) order by i)
    from unnest(p_places) with ordinality u (id, i) join public.places pl on pl.id = u.id)); end $$;
create function pg_temp.plan(n int, p_place uuid, p_course uuid, p_date date default null, p_time text default null, p_ok uuid[] default '{}', p_req uuid default gen_random_uuid()) returns jsonb language plpgsql as $$ begin
  delete from public.analyze_rate_limits where key like 'poll-create%'; perform pg_temp.login(n); return public.create_plan(p_req, p_place, p_course, p_date, p_time, p_ok); end $$;

insert into auth.users (id) select public.fn_uid(n) from generate_series(1, 9) n;
insert into auth.users (id, is_anonymous) values (public.fn_uid(90), true);
insert into public.friend_profiles (user_id, nickname) select public.fn_uid(n), '친구' || n from generate_series(1, 9) n;
select pg_temp.pair(1, 2) as ab \gset
select pg_temp.pair(1, 3) as ac \gset

-- 1. 권한 -------------------------------------------------------------------------
select pg_temp.poll(1) as p \gset
set role anon;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['cancel_plan(null)', 'create_plan(null,null,null,null,null)', 'set_poll_when(null,null,null)', 'plan_cancel_push_claim(null,null)', 'plan_inbox()', 'close_poll(null)', 'save_received_course(null)', 'received_plans()', 'plan_dismiss(null)', 'poll_public_view(null,null)']) f;
select pg_temp.expect('select 1 from public.plan_cancels', 'permission denied');
set role authenticated;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['plan_cancel_push_claim(null,null)', 'plan_push_claim(null,null,null)', 'plan_cancel_items(null)', 'plan_cancel_record(null,true,true)', 'plan_received_json(null,null)', 'plan_cancels_forget_place()', 'plan_is_cancelled(null,null)', 'plan_region(null)', 'poll_owner_json(null)', 'poll_public_view(null,null)', 'purge_expired_polls()', 'plan_share_sweep()']) f;
select pg_temp.expect(q, 'permission denied') from unnest(array['select 1 from public.plan_cancels', 'insert into public.plan_cancels default values', 'update public.plan_cancels set seen_at = null where true', 'delete from public.plan_cancels where true', 'update public.courses set received_cancelled_at = now() where true']) q;
select pg_temp.login(90);
select pg_temp.expect('select public.' || f, 'AUTH_REQUIRED') from unnest(array[format('cancel_plan(%L)', :'p'), 'create_plan(gen_random_uuid(),gen_random_uuid(),null,null,null)']) f;
select pg_temp.expect(format('select public.set_poll_when(%L, null, null)', :'p'), '로그인 필요');
select pg_temp.login(null::int);
select pg_temp.expect('select public.' || f, 'AUTH_REQUIRED') from unnest(array[format('cancel_plan(%L)', :'p'), 'create_plan(gen_random_uuid(),gen_random_uuid(),null,null,null)']) f;
select pg_temp.login(2);
select pg_temp.expect(format('select public.cancel_plan(%L)', :'p'), 'NOT_FOUND');
select pg_temp.expect(format('select public.set_poll_when(%L, %L, null)', :'p', pg_temp.day(3)), 'NOT_FOUND') from (select 1) x;
set role service_role;
select pg_temp.expect('select 1 from public.plan_cancels', 'permission denied');
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['cancel_plan(null)', 'create_plan(null,null,null,null,null)', 'set_poll_when(null,null,null)']) f;
reset role;
select pg_temp.ok(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proname ~ '^(plan_|cancel_plan|create_plan|set_poll_when|poll_plan)' and not coalesce(p.proconfig::text ~ 'search_path=', false)), 'search_path');

-- 2. 시간 -------------------------------------------------------------------------
select pg_temp.login(1);
select pg_temp.ok(public.set_poll_when(:'p', pg_temp.day(5), '18:30') @> jsonb_build_object('plan_time', '18:30', 'plan_date', pg_temp.day(5)), '시간 저장');
select pg_temp.expect(format('select public.set_poll_when(%L, %L, %L)', :'p', public.drawer_today() + 5, t), 'BAD_REQUEST') from unnest(array['18:31', '24:00', '6:30', '18:30 ', '', E'18:30\n']) t;
select pg_temp.expect(format('select public.set_poll_when(%L, %L, %L)', :'p', public.drawer_today() - 1, '18:30'), 'BAD_REQUEST');
select pg_temp.ok(public.set_poll_date(:'p', pg_temp.day(6)) ->> 'plan_time' = '18:30', '날짜를 바꾸면 시간은 남음');
select pg_temp.ok(public.poll_public_view(pg_temp.tok(:'p'), null) @> jsonb_build_object('plan_time', '18:30', 'plan_date', pg_temp.day(6), 'cancelled', false, 'direct', false), '링크의 시간');
select pg_temp.ok(public.close_poll(:'p', 1::smallint) ->> 'plan_time' = '18:30', '정한 곳만 바꾸면 그대로');
select pg_temp.ok(public.close_poll(:'p', null) ->> 'plan_time' = '18:30' and public.poll_public_view(pg_temp.tok(:'p'), null) -> 'plan_time' = 'null', '정한 곳을 취소하면 링크에 없음');
select public.close_poll(:'p', 0::smallint) is not null;
select pg_temp.ok(public.set_poll_date(:'p', null) -> 'plan_time' = 'null' and public.set_poll_date(:'p', pg_temp.day(6)) -> 'plan_time' = 'null', '날짜를 비우면 시간도 빔');
select pg_temp.ok(public.set_poll_when(:'p', null, '18:30') -> 'plan_time' = 'null', '날짜 없이 시간은 저장하지 않음');
-- 시간만 바꿔도 보관 기간은 그대로
select public.set_poll_when(:'p', pg_temp.day(40), '18:30') ->> 'purge_at' as purge \gset
select pg_temp.ok(public.set_poll_when(:'p', pg_temp.day(40), '19:00') ->> 'purge_at' = :'purge' and public.set_poll_when(:'p', pg_temp.day(40), null) ->> 'purge_at' = :'purge', '시간과 보관 기간');
select pg_temp.expect(format('update public.polls set plan_time = %L where id = %L', '18:31', :'p'), 'check');
-- 붙은 코스에서 날짜를 비워도 시간이 빈다
select pg_temp.mkplace(1, '파스타') as pl \gset
select pg_temp.mkcourse(1, array[:'pl']::uuid[]) as c \gset
select public.set_poll_course(:'p', :'c') is not null;
select public.set_poll_when(:'p', pg_temp.day(7), '12:00') is not null;
select public.set_course_date(:'c', pg_temp.day(8)) is not null;
select pg_temp.ok(pg_temp.mine(1, :'p') @> jsonb_build_object('plan_time', '12:00', 'plan_date', pg_temp.day(8)), '코스 날짜를 바꿈');
select public.set_course_date(:'c', null) is not null;
select pg_temp.ok(pg_temp.mine(1, :'p') -> 'plan_time' = 'null', '코스 날짜를 비움');
-- 지문: 시간이 없으면 전과 같다
select pg_temp.ok(public.poll_plan_mark('{"date":null,"transport":"walk","stops":[]}') = md5(jsonb_build_array(null, 'walk', null)::text)
  and public.poll_plan_mark('{"date":null,"transport":"walk","stops":[],"time":null}') = public.poll_plan_mark('{"date":null,"transport":"walk","stops":[]}')
  and public.poll_plan_mark('{"date":null,"transport":"walk","stops":[],"time":"18:30"}') <> public.poll_plan_mark('{"date":null,"transport":"walk","stops":[]}'), '지문');

-- 3. 담은 때의 날짜와 시간, 보낸 친구 -----------------------------------------------------
select public.delete_poll(:'p');
select pg_temp.fresh() as p \gset
select pg_temp.tok(:'p') as tok \gset
select public.set_poll_when(:'p', pg_temp.day(5), '18:30') is not null;
select pg_temp.save(2, :'tok') as c2 \gset
select pg_temp.save(4, :'tok') as c4 \gset
select pg_temp.ok(pg_temp.box(2) #> '{plans,0}' @> jsonb_build_object('date', pg_temp.day(5), 'time', '18:30', 'saved_date', pg_temp.day(5), 'saved_time', '18:30', 'link_date', pg_temp.day(5), 'link_time', '18:30', 'changed', false, 'nickname', '친구1', 'pair_id', :'ab'), '담은 약속');
select pg_temp.ok(pg_temp.box(4) #> '{plans,0}' @> '{"nickname": null, "pair_id": null, "time": "18:30"}', '링크로만 담으면 이름 없음');
select pg_temp.ok(pg_temp.box(2) #> '{shares,0}' @> jsonb_build_object('time', '18:30', 'saved_date', pg_temp.day(5), 'saved_time', '18:30', 'nickname', '친구1') and pg_temp.box(3) #> '{shares,0}' @> '{"time": "18:30", "saved_date": null, "saved_time": null}', '받은 약속의 시간');
select public.set_course_date(:'c2', pg_temp.day(20)) is not null from pg_temp.login(2);
select pg_temp.login(1);
select public.set_poll_when(:'p', pg_temp.day(12), '19:00') is not null;
select pg_temp.ok(pg_temp.box(2) #> '{plans,0}' @> jsonb_build_object('date', pg_temp.day(20), 'saved_date', pg_temp.day(5), 'saved_time', '18:30', 'link_date', pg_temp.day(12), 'link_time', '19:00', 'changed', true), '이전 날짜와 지금 날짜');
select pg_temp.save(2, :'tok', true) is not null;
select pg_temp.ok(pg_temp.box(2) #> '{plans,0}' @> jsonb_build_object('date', pg_temp.day(12), 'time', '19:00', 'saved_date', pg_temp.day(12), 'saved_time', '19:00', 'changed', false), '다시 담음');
select public.set_poll_when(:'p', pg_temp.day(12), null) is not null from pg_temp.login(1);
select pg_temp.ok(pg_temp.box(2) #>> '{plans,0,changed}' = 'true', '시간만 바뀌어도 바뀜');
-- 이름은 연결된 동안만
update public.friend_pairs set active = false where id = :'ab';
select pg_temp.ok(pg_temp.box(2) #> '{plans,0}' @> '{"nickname": null, "pair_id": null}', '끊으면 이름 없음');
update public.friend_pairs set active = true where id = :'ab';

-- 4. 취소 -------------------------------------------------------------------------
select public.set_poll_when(:'p', pg_temp.day(12), '19:00') is not null from pg_temp.login(1);
select pg_temp.save(2, :'tok', true) is not null;
select pg_temp.cancel(1, :'p') as o \gset
select pg_temp.ok(:'o'::jsonb @> jsonb_build_object('decided', null, 'closed', true, 'course_id', null, 'cancelled_position', 0, 'plan_date', pg_temp.day(12), 'plan_time', '19:00', 'sent_pair_ids', '[]'::jsonb, 'vote_pair_ids', '[]'::jsonb) and :'o'::jsonb ->> 'cancelled_at' is not null, '취소 응답');
select pg_temp.ok(pg_temp.cancel(1, :'p') = :'o'::jsonb and (select count(*) = 3 from public.plan_cancels), '멱등');
select pg_temp.ok((pg_temp.box(2) #> '{cancelled,0}') - 'cancel_id' = jsonb_build_object('pair_id', :'ab', 'nickname', '친구1', 'title', '성수 약속', 'place_name', '파스타집', 'date', pg_temp.day(12), 'time', '19:00', 'course_id', :'c2', 'is_new', true), '담은 친구');
select pg_temp.ok((pg_temp.box(3) #> '{cancelled,0}') @> '{"nickname": "친구1", "course_id": null, "is_new": true}', '담지 않은 친구');
select pg_temp.ok((pg_temp.box(4) #> '{cancelled,0}') @> jsonb_build_object('nickname', null, 'pair_id', null, 'course_id', :'c4'), '링크로 담은 회원');
select pg_temp.ok(pg_temp.box(5) -> 'cancelled' = '[]' and pg_temp.box(1) -> 'cancelled' = '[]', '다른 회원과 만든 사람');
select pg_temp.ok(pg_temp.box(2) -> 'shares' = '[]' and pg_temp.box(2) -> 'votes' = '[]' and pg_temp.box(3) #>> '{summary,new_count}' = '0', '받은 약속과 투표에는 없음');
select pg_temp.ok((pg_temp.box(2) -> 'cancelled')::text !~ ('95777777|' || :'tok'), '회원 id와 토큰 없음');
select pg_temp.ok(pg_temp.box(2) #> '{plans,0}' @> '{"link": "cancelled", "changed": false, "replaceable": false, "link_date": null, "link_time": null, "nickname": "친구1"}', '담은 코스의 상태');
select pg_temp.ok((select count(*) = 2 from public.courses where id in (:'c2', :'c4')), '친구의 코스는 남음');
select public.poll_public_view(:'tok', null) as v \gset
select pg_temp.ok(:'v'::jsonb @> '{"cancelled": true, "closed": true, "options": [], "course": null, "date": null, "plan_date": null, "plan_time": null, "decided": null, "region": ""}' and :'v' !~ '파스타|성수|37\.5', '링크에 장소와 날짜 없음');
select pg_temp.expect(format('select pg_temp.save(5, %L)', :'tok'), 'CLOSED');
select pg_temp.expect(format('select pg_temp.save(2, %L, true)', :'tok'), 'CLOSED');
select pg_temp.ok(pg_temp.save(2, :'tok') = :'c2', '이미 담은 코스');
select pg_temp.expect(format('select public.poll_cast_vote(%L, repeat(%L, 32), repeat(%L, 32), array[0]::smallint[])', :'tok', 'a', 'b'), 'CLOSED');
select pg_temp.login(1);
select pg_temp.expect(q, w) from (values (format('select public.close_poll(%L, 0::smallint)', :'p'), 'CLOSED'), (format('select public.close_poll(%L, null)', :'p'), 'CLOSED'), (format('select public.set_poll_date(%L, %L)', :'p', public.drawer_today() + 3), 'BAD_REQUEST'),
  (format('select public.set_poll_when(%L, %L, %L)', :'p', public.drawer_today() + 3, '10:00'), 'BAD_REQUEST'), (format('select public.set_poll_course(%L, %L)', :'p', :'c'), 'BAD_REQUEST'),
  (format('select public.plan_send(%L, array[%L]::uuid[])', :'p', :'ab'), 'NOT_DECIDED'), (format('select public.reset_poll_votes(%L)', :'p'), 'CLOSED')) t (q, w);
select pg_temp.ok(public.my_polls()::text !~ 'seen|dismiss|recipient', '보낸 사람에게 받은 쪽 정보 없음');
-- 본 것, 목록에서 빼기, 담은 코스의 기록
select pg_temp.ok(pg_temp.box(2, true) #>> '{cancelled,0,is_new}' = 'true' and pg_temp.box(2) #>> '{cancelled,0,is_new}' = 'false', '본 것');
select pg_temp.box(2) #>> '{cancelled,0,cancel_id}' as k \gset
select pg_temp.login(3);
select pg_temp.expect(format('select public.plan_dismiss(%L)', :'k'), 'NOT_FOUND');
select pg_temp.login(1);
select pg_temp.expect(format('select public.plan_dismiss(%L)', :'k'), 'NOT_FOUND');
select public.plan_dismiss(:'k'), public.plan_dismiss(:'k') from pg_temp.login(2);
select pg_temp.ok(pg_temp.cancelled(2) = 0 and pg_temp.link(2, :'c2') = 'cancelled', '빼도 담은 코스는 취소됨');
select pg_temp.ok((select received_cancelled_at is not null from public.courses where id = :'c2') and (select updated_at < received_cancelled_at from public.courses where id = :'c2'), '담은 코스에 기록');
-- 보존이 끝난 뒤와 투표를 지운 뒤
update public.plan_cancels set expires_at = now() where poll_id = :'p';
select pg_temp.ok(pg_temp.cancelled(3) = 0, '기간이 지나면 보이지 않음');
select public.purge_expired_polls();
select pg_temp.ok((select count(*) = 0 from public.plan_cancels), '기간이 지나면 지움');
select public.delete_poll(:'p') from pg_temp.login(1);
select pg_temp.ok((select count(*) = 0 from public.plan_cancels) and pg_temp.link(2, :'c2') = 'cancelled', '취소한 투표를 지워도 다시 만들지 않고 기록은 남음');
-- 담은 코스를 지우면 링크로 담은 회원의 표시도 사라진다
delete from public.courses where user_id in (public.fn_uid(2), public.fn_uid(4));

-- 5. 취소할 수 없는 것과 보존 기간 -----------------------------------------------------------
select pg_temp.poll(1, false) as q \gset
select pg_temp.expect(format('select pg_temp.cancel(1, %L)', :'q'), 'BAD_REQUEST');
select pg_temp.fresh() as p \gset
update public.polls set plan_date = public.drawer_today() - 1, plan_date_set = true where id = :'p';
select pg_temp.expect(format('select pg_temp.cancel(1, %L)', :'p'), 'BAD_REQUEST');
update public.polls set plan_date = public.drawer_today() where id = :'p';
select pg_temp.cancel(1, :'p') is not null;
select pg_temp.ok((select bool_and(expires_at = (public.drawer_today() + 4)::timestamp at time zone 'Asia/Seoul') and count(*) = 2 from public.plan_cancels where poll_id = :'p'), '날짜 3일 뒤까지');
select pg_temp.fresh() as p \gset
select public.set_poll_date(:'p', pg_temp.day(60)) is not null;
select pg_temp.cancel(1, :'p') is not null;
select pg_temp.ok((select bool_and(expires_at between now() + interval '29 days' and now() + interval '31 days') from public.plan_cancels where poll_id = :'p') and (select purge_at <= now() + interval '14 days' from public.polls where id = :'p'), '30일까지, 링크는 14일 식');
select pg_temp.fresh() as p \gset
select public.set_poll_date(:'p', null) is not null;
select pg_temp.cancel(1, :'p') is not null;
select pg_temp.ok((select bool_and(expires_at > now() + interval '29 days' and plan_date is null) from public.plan_cancels where poll_id = :'p'), '날짜 없음');

-- 6. 투표 삭제 ----------------------------------------------------------------------
delete from public.plan_cancels where true;
create function pg_temp.deleted(p_do text) returns text language plpgsql as $$ declare v uuid := pg_temp.fresh(); t text := pg_temp.tok(v); begin
  execute replace(replace(p_do, 'POLL', v::text), 'TOKEN', t);
  perform pg_temp.login(1); delete from public.polls where id = v and user_id = public.fn_uid(1);
  return (select coalesce(string_agg(right(recipient_id::text, 2) || coalesce(right(pair_id::text, 0), '-'), ',' order by recipient_id), '') || '/' || count(*) from public.plan_cancels where poll_id = v); end $$;
select pg_temp.ok(pg_temp.deleted('select 1') ~ '/2$', '정한 투표를 지움');
select pg_temp.ok(pg_temp.box(2) #> '{cancelled,0}' @> '{"nickname": "친구1", "place_name": "파스타집"}', '지운 약속');
select pg_temp.ok(pg_temp.deleted('select pg_temp.login(1), public.close_poll(''POLL'', null)') ~ '/0$', '정하지 않은 투표');
select pg_temp.ok(pg_temp.deleted('update public.polls set hidden_at = now() where id = ''POLL''') ~ '/0$', '숨긴 투표');
select pg_temp.ok(pg_temp.deleted('update public.polls set purge_at = now() where id = ''POLL''') ~ '/0$', '기간이 지난 투표');
select pg_temp.ok(pg_temp.deleted('update public.polls set plan_date = public.drawer_today() - 1, plan_date_set = true where id = ''POLL''') ~ '/0$', '지난 약속');
select pg_temp.ok(pg_temp.deleted(format('select public.set_poll_course(''POLL'', %L) from pg_temp.login(1); update public.courses set status = ''done'' where id = %L', :'c', :'c')) ~ '/0$', '만든 사람이 다녀온 약속');
select pg_temp.ok(pg_temp.deleted('select pg_temp.save(2, ''TOKEN''); update public.courses set status = ''done'' where received_token = ''TOKEN''') ~ '/1$', '담은 친구가 다녀온 약속');
select pg_temp.ok(pg_temp.deleted('select public.plan_dismiss((pg_temp.box(2) #>> ''{shares,0,share_id}'')::uuid) from pg_temp.login(2)') ~ '/1$', '닫고 담지 않은 친구');
select pg_temp.ok(pg_temp.deleted('select pg_temp.save(2, ''TOKEN''); select public.plan_dismiss((pg_temp.box(2) #>> ''{shares,0,share_id}'')::uuid) from pg_temp.login(2)') ~ '/2$', '담고 닫은 친구');
select pg_temp.ok(pg_temp.deleted(format('select pg_temp.login(1), public.plan_unsend(''POLL'', array[%L]::uuid[])', :'ab')) ~ '/1$', '보내기를 취소한 친구');
select pg_temp.ok(pg_temp.deleted(format('select pg_temp.save(2, ''TOKEN''); select pg_temp.login(1), public.plan_unsend(''POLL'', array[%L]::uuid[])', :'ab')) ~ '/2$', '담은 뒤 보내기를 취소');
select pg_temp.ok((select pair_id is null from public.plan_cancels where recipient_id = public.fn_uid(2) order by created_at desc limit 1), '담은 뒤 보내기를 취소: 이름 없이');
-- 투표 중에 보낸 것도 정한 뒤에는 약속이다
select pg_temp.poll(1, false) as p \gset
select pg_temp.send(1, :'p', array[:'ab']::uuid[]) is not null;
select public.close_poll(:'p', 0::smallint) is not null;
select pg_temp.cancel(1, :'p') is not null;
select pg_temp.ok((select count(*) = 1 from public.plan_cancels where poll_id = :'p') and pg_temp.box(2) -> 'votes' = '[]', '투표로 보낸 약속');

-- 7. 연결을 끊거나 차단하거나 탈퇴하면 지움 -----------------------------------------------------
delete from public.plan_cancels where true;
select pg_temp.fresh() as p \gset
select pg_temp.tok(:'p') as tok \gset
select pg_temp.save(4, :'tok') as c4 \gset
select pg_temp.cancel(1, :'p') is not null;
select pg_temp.ok((select count(*) = 3 from public.plan_cancels), '끊기 전');
select public.friend_disconnect(:'ab') from pg_temp.login(2);
select pg_temp.ok((select count(*) = 2 from public.plan_cancels) and pg_temp.cancelled(2) = 0 and pg_temp.cancelled(3) = 1, '끊기');
select public.friend_block(:'ac', null) from pg_temp.login(1);
select pg_temp.ok((select count(*) = 1 from public.plan_cancels), '차단');
insert into public.friend_blocks (user_id, blocked_user_id, nickname) values (public.fn_uid(4), public.fn_uid(1), 'x');
select pg_temp.ok((select count(*) = 0 from public.plan_cancels) and pg_temp.cancelled(4) = 0 and pg_temp.link(4, :'c4') = 'cancelled', '링크로 담은 회원의 차단. 코스 상태는 남음');
delete from public.friend_blocks where user_id in (public.fn_uid(1), public.fn_uid(4));
update public.friend_pairs set active = true, ended_at = null, connected_at = clock_timestamp() where user_a = public.fn_uid(1);
select pg_temp.ok(pg_temp.cancelled(2) = 0 and pg_temp.cancelled(3) = 0, '다시 이어도 나타나지 않음');
-- 남은 행은 보이지 않고 정리된다
select pg_temp.fresh() as p \gset
select pg_temp.cancel(1, :'p') is not null;
update public.plan_cancels set created_at = now() - interval '1 day' where true;
select pg_temp.ok(pg_temp.cancelled(2) = 0, '연결보다 먼저 만든 표시');
select public.plan_share_sweep();
select pg_temp.ok((select count(*) = 0 from public.plan_cancels), '정리');
-- 정지된 보낸 사람
select pg_temp.fresh() as p \gset
select pg_temp.cancel(1, :'p') is not null;
update auth.users set banned_until = now() + interval '1 day' where id = public.fn_uid(1);
select pg_temp.ok(pg_temp.cancelled(2) = 0, '정지');
update auth.users set banned_until = null where id = public.fn_uid(1);
delete from auth.users where id = public.fn_uid(3);
select pg_temp.ok((select count(*) = 1 from public.plan_cancels), '받은 사람 탈퇴');

-- 8. 바로 약속: 장소 -------------------------------------------------------------------
delete from public.polls where user_id = public.fn_uid(1);
delete from public.plan_cancels where true;
select pg_temp.mkplace(1, '로우키', 'ai', '서울 성동구 연무장길 1') as pl \gset
select pg_temp.mkplace(1, '우리 집', 'user', '어딘가 1') as home \gset
select pg_temp.mkplace(2, '남의 가게') as other \gset
select gen_random_uuid() as req \gset
select pg_temp.plan(1, :'pl', null, pg_temp.day(3), '18:30', '{}', :'req') as o \gset
select :'o'::jsonb ->> 'id' as p \gset
select pg_temp.ok(:'o'::jsonb @> jsonb_build_object('direct', true, 'closed', true, 'decided', 0, 'region', '성동구', 'date', pg_temp.day(3), 'plan_date', pg_temp.day(3), 'plan_time', '18:30', 'course_id', null, 'cancelled_at', null, 'voters', 0)
  and jsonb_array_length(:'o'::jsonb -> 'options') = 1 and :'o'::jsonb #>> '{options,0,place_id}' = :'pl', '바로 약속');
select pg_temp.ok(pg_temp.plan(1, :'pl', null, pg_temp.day(9), null, '{}', :'req') = :'o'::jsonb and (select count(*) = 1 from public.polls where user_id = public.fn_uid(1)), '같은 요청');
select pg_temp.ok(public.poll_public_view(pg_temp.tok(:'p'), null) @> '{"direct": true, "closed": true, "decided": 0, "plan_time": "18:30"}' and public.poll_public_view(pg_temp.tok(:'p'), null)::text !~ (:'pl' || '|95777777'), '링크');
select pg_temp.ok((select purge_at = greatest(created_at + interval '14 days', (pg_temp.day(3) + 4)::timestamp at time zone 'Asia/Seoul') from public.polls where id = :'p'), '보관 기간');
select pg_temp.plan(1, :'pl', null, pg_temp.day(80)) ->> 'id' as far \gset
select pg_temp.ok((select purge_at = (pg_temp.day(80) + 4)::timestamp at time zone 'Asia/Seoul' from public.polls where id = :'far'), '먼 날짜의 보관 기간');
select pg_temp.expect(q, w) from (values
  (format('select pg_temp.plan(1, %L, null)', :'other'), 'NOT_FOUND'), (format('select pg_temp.plan(1, %L, null)', :'home'), 'CONFIRM_REQUIRED'), ('select pg_temp.plan(1, null, null)', 'BAD_REQUEST'),
  (format('select pg_temp.plan(1, %L, %L)', :'pl', :'c'), 'BAD_REQUEST'), (format('select pg_temp.plan(1, %L, null, %L)', :'pl', public.drawer_today() - 1), 'BAD_REQUEST'), (format('select pg_temp.plan(1, %L, null, %L)', :'pl', public.drawer_today() + 91), 'BAD_REQUEST'),
  (format('select pg_temp.plan(1, %L, null, %L, %L)', :'pl', public.drawer_today(), '9:00'), 'BAD_REQUEST'), (format('select pg_temp.plan(1, %L, null, null, null, %L, null)', :'pl', '{}'), 'BAD_REQUEST')) t (q, w);
select pg_temp.ok(pg_temp.plan(1, :'home', null, null, '10:00', array[:'home']::uuid[]) @> '{"region": "우리 동네", "plan_time": null, "plan_date": null}', '확인한 장소, 날짜 없이 시간은 저장하지 않음');
-- 상한은 create_poll 과 함께 센다
insert into public.analyze_rate_limits (key, count, expires_at) values ('poll-create:user:' || public.fn_uid(1) || ':d:' || to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD'), 10, now() + interval '1 day') on conflict (key) do update set count = 10;
select pg_temp.login(1);
select pg_temp.expect(format('select public.create_plan(gen_random_uuid(), %L, null, null, null)', :'pl'), 'LIMIT_EXCEEDED');
-- 보내기, 담기, 취소
select pg_temp.ok(pg_temp.send(1, :'p', array[:'ab']::uuid[]) = jsonb_build_array(:'ab') and pg_temp.box(2) #> '{shares,0}' @> '{"title": "성동구 약속", "place_name": "로우키", "time": "18:30", "stop_count": 1}', '보내기');
select pg_temp.save(2, pg_temp.tok(:'p')) as c2 \gset
select pg_temp.login(1);
select pg_temp.expect(format('select public.close_poll(%L, null)', :'p'), 'BAD_REQUEST');
select pg_temp.ok(public.close_poll(:'p', 0::smallint) ->> 'decided' = '0', '같은 곳으로 정하기');
-- 장소를 고치면 이름 없는 취소 표시
update public.places set place_name = '로우키 성수' where id = :'pl';
select pg_temp.ok(not exists (select 1 from public.polls where id = :'p') and pg_temp.box(2) #> '{cancelled,0}' @> jsonb_build_object('place_name', null, 'nickname', '친구1', 'course_id', :'c2') and pg_temp.link(2, :'c2') = 'cancelled', '장소를 고침');
select pg_temp.ok(public.plan_region(a) = w, a) from (values ('경기 성남시 분당구 판교로 1', '분당구'), ('제주특별자치도 제주시 애월읍', '제주시'), ('서울시 강남구', '강남구'), ('강원 양양군 현남면', '양양군'), ('Tokyo Shibuya', '우리 동네'), ('<b>구 구', '우리 동네'),
  ('대구 수성구 동대구로 1', '수성구'), ('대구광역시 수성구 1', '수성구'), ('대구 중구 1', '중구'), ('대구 군위군 1', '군위군'), ('대구 동성로 1', '우리 동네'), ('대구광역시 동성로 1', '대구광역시'), ('서울 홍대입구 마포구', '마포구'), ('홍대입구 1', '우리 동네'), ('서울 3번출구 강남구', '강남구'), ('서울 영등포구 1', '영등포구'), ('부산진구 1', '부산진구'), ('서울특별시 중구', '중구')) t (a, w);
select pg_temp.ok(public.plan_region(null) = '우리 동네', '주소 없음');

-- 9. 바로 약속: 코스 -------------------------------------------------------------------
delete from public.polls where user_id = public.fn_uid(1);
delete from public.plan_cancels where true;
select pg_temp.mkplace(1, '첫집') as a1 \gset
select pg_temp.mkplace(1, '둘째집', 'user') as a2 \gset
select pg_temp.mkcourse(1, array[:'a1', :'a2']::uuid[], public.drawer_today() + 4) as cc \gset
select pg_temp.expect(format('select pg_temp.plan(1, null, %L)', :'cc'), 'CONFIRM_REQUIRED');
select pg_temp.ok(not exists (select 1 from public.polls where user_id = public.fn_uid(1)), '거절하면 남지 않음');
select pg_temp.plan(1, null, :'cc', null, '11:00', array[:'a2']::uuid[]) as o \gset
select :'o'::jsonb ->> 'id' as p \gset
select pg_temp.ok(:'o'::jsonb @> jsonb_build_object('direct', true, 'decided', 0, 'course_id', :'cc', 'plan_date', pg_temp.day(4), 'plan_time', '11:00', 'region', '성동구') and :'o'::jsonb #>> '{options,0,place_name}' = '첫집', '코스 약속은 코스 날짜를 사용');
select pg_temp.ok(jsonb_array_length(public.poll_public_view(pg_temp.tok(:'p'), null) #> '{course,stops}') = 2 and public.poll_public_view(pg_temp.tok(:'p'), null)::text !~ '우리 집 앞|비밀 동네', '코스 제목과 동네 없음');
select pg_temp.ok(pg_temp.plan(1, null, :'cc', null, null, array[:'a2']::uuid[]) = jsonb_build_object('own_poll_id', :'p'), '이미 만든 약속');
select pg_temp.cancel(1, :'p') is not null;
select pg_temp.ok((select course_date = pg_temp.day(4) and status = 'planned' from public.courses where id = :'cc'), '취소해도 내 코스는 그대로');
select pg_temp.plan(1, null, :'cc', pg_temp.day(10), '12:00', array[:'a2']::uuid[]) ->> 'id' as p \gset
select pg_temp.ok((select course_date = pg_temp.day(10) from public.courses where id = :'cc') and pg_temp.mine(1, :'p') @> jsonb_build_object('plan_date', pg_temp.day(10), 'plan_time', '12:00'), '취소한 뒤 다시, 날짜를 함께 바꿈');
select pg_temp.expect(format('select pg_temp.plan(2, null, %L)', :'cc'), 'NOT_FOUND');
select pg_temp.expect(format('select pg_temp.plan(2, null, %L)', :'c2'), 'BAD_REQUEST');   -- 담은 코스
select pg_temp.mkcourse(1, array[:'a1']::uuid[]) as cd \gset
update public.courses set status = 'done' where id = :'cd';
select pg_temp.expect(format('select pg_temp.plan(1, null, %L)', :'cd'), 'BAD_REQUEST');
update public.courses set status = 'planned', course_date = public.drawer_today() - 1 where id = :'cd';
select pg_temp.ok(pg_temp.plan(1, null, :'cd', null, '10:00') @> '{"plan_date": null, "plan_time": null}', '지난 코스 날짜는 사용하지 않음');
select pg_temp.mkcourse(1, array[:'a1']::uuid[]) as ce \gset
update public.courses set hidden_at = now() where id = :'ce';
select pg_temp.expect(format('select pg_temp.plan(1, null, %L)', :'ce'), 'BAD_REQUEST');
update public.courses set hidden_at = null where id = :'ce';
update public.course_stops set place_name = E'가‮나' where course_id = :'ce';
select pg_temp.expect(format('select pg_temp.plan(1, null, %L)', :'ce'), '');
update public.course_stops set place_name = '가나', place_id = null where course_id = :'ce';
select pg_temp.expect(format('select pg_temp.plan(1, null, %L)', :'ce'), 'BAD_REQUEST');
-- 코스를 지우면 첫 칸만 남는다
delete from public.courses where id = :'cc';
select pg_temp.ok(pg_temp.mine(1, :'p') @> '{"course_id": null, "decided": 0}' and public.poll_public_view(pg_temp.tok(:'p'), null) -> 'course' = 'null', '코스를 지움');

-- 10. 알림 ------------------------------------------------------------------------
insert into public.friend_push_tokens (token, user_id, device_hash, updated_at) values (pg_temp.token(2), public.fn_uid(2), sha256('2'), public.friend_now());
create function pg_temp.cclaim(p uuid) returns jsonb language sql as $$ select coalesce((select jsonb_agg(x - 'at' - 'ttl') from jsonb_array_elements(public.plan_cancel_push_claim(public.fn_uid(1), p)) x), '[]') $$;
select pg_temp.fresh() as p \gset
select public.set_poll_when(:'p', pg_temp.day(5), '18:30') is not null;
set role service_role;
select pg_temp.ok((select x - 'at' - 'ttl' from jsonb_array_elements(public.plan_push_claim(public.fn_uid(1), :'p', array[:'ab']::uuid[])) x) = jsonb_build_object('token', pg_temp.token(2), 'voting', false), '약속 알림의 값에 이름, 날짜, 시간 없음');
select pg_temp.ok(pg_temp.cclaim(:'p') = '[]', '취소 전');
reset role;
select pg_temp.cancel(1, :'p') is not null;
set role service_role;
select pg_temp.ok(public.plan_cancel_push_claim(public.fn_uid(2), :'p') = '[]', '보낸 사람이 아님');
select pg_temp.ok(pg_temp.cclaim(:'p') = jsonb_build_array(jsonb_build_object('token', pg_temp.token(2))), '취소 알림의 값에 이름, 날짜 없음');
select pg_temp.ok(pg_temp.cclaim(:'p') = '[]', '한 번만');
reset role;
-- 투표를 지운 뒤에도, 밤·알림 끔·잠시 숨기기·하루 2번
create function pg_temp.off(p_do text, p_undo text) returns jsonb language plpgsql as $$ declare v uuid; o jsonb; begin
  delete from public.analyze_rate_limits where key like 'plan-cancel-push%' and p_do <> 'keep';
  v := pg_temp.fresh(); perform pg_temp.login(1); perform public.delete_poll(v);
  if p_do not in ('', 'keep') then execute p_do; end if;
  o := pg_temp.cclaim(v);
  if p_undo <> '' then execute p_undo; end if;
  return o; end $$;
select pg_temp.ok(jsonb_array_length(pg_temp.off('', '')) = 1 and jsonb_array_length(pg_temp.off('keep', '')) = 1 and pg_temp.off('keep', '') = '[]', '지운 투표도 알리고 같은 친구 하루 2번');
select pg_temp.ok(pg_temp.off(d, u) = '[]', d) from (values ('select pg_temp.at(''22:00'')', 'select pg_temp.at(''12:00'')'), ('select pg_temp.login(2), public.friend_set_alert((select id from public.friend_pairs where user_b = public.fn_uid(2)), false)', 'select pg_temp.login(2), public.friend_set_alert((select id from public.friend_pairs where user_b = public.fn_uid(2)), true)'),
  ('update public.friend_profiles set paused = true where user_id = public.fn_uid(2)', 'update public.friend_profiles set paused = false where user_id = public.fn_uid(2)'), ('select pg_temp.box(2, true)', ''), ('update public.plan_cancels set created_at = now() - interval ''3 minutes'' where true', '')) t (d, u);
-- 링크로만 담은 회원에게는 알리지 않는다
select pg_temp.poll(1) as p \gset
select pg_temp.save(2, pg_temp.tok(:'p')) is not null;
select pg_temp.cancel(1, :'p') is not null;
delete from public.analyze_rate_limits where key like 'plan-cancel-push%';
select pg_temp.ok(pg_temp.cclaim(:'p') = '[]' and (select pair_id is null from public.plan_cancels where poll_id = :'p'), '링크로만 담은 회원');

-- 12. 장소를 지우거나 고치면 취소 표시의 이름을 비운다. 순서와 관계없이 같다 ---------------------------------
-- 만들고 보낸 뒤 순서대로 실행한다. PLACE·OTHER = 내 장소, POLL = 약속, COURSE = 첫 칸이 PLACE 인 코스. 받은 친구에게 보이는 이름과 저장된 이름
create function pg_temp.named(p_steps text[], p_course boolean default false) returns text language plpgsql as $$
declare v_place uuid := pg_temp.mkplace(1, '비밀 가게'); v_other uuid := pg_temp.mkplace(1, '다른 곳'); v_course uuid; v uuid; x text; begin
  delete from public.plan_cancels where true;
  delete from public.analyze_rate_limits where key like 'plan-%';
  if p_course then v_course := pg_temp.mkcourse(1, array[v_place, v_other]); end if;
  v := (pg_temp.plan(1, case when not p_course then v_place end, v_course, pg_temp.day(3), '18:30') ->> 'id')::uuid;
  perform pg_temp.send(1, v, array(select id from public.friend_pairs where user_a = public.fn_uid(1) and user_b = public.fn_uid(2) and active));
  foreach x in array p_steps loop
    perform pg_temp.login(1);
    execute replace(replace(replace(replace(x, 'PLACE', v_place::text), 'OTHER', v_other::text), 'POLL', v::text), 'COURSE', coalesce(v_course::text, ''));
  end loop;
  perform pg_temp.login(1);
  x := coalesce(pg_temp.box(2) #>> '{cancelled,0,place_name}', '-') || '/' || (select coalesce(string_agg(coalesce(place_name, '-'), ','), '없음') from public.plan_cancels);
  delete from public.polls where id = v; delete from public.courses where id = v_course; delete from public.places where id in (v_place, v_other);
  return x; end $$;
select pg_temp.ok(pg_temp.named(array[e], c) = '비밀 가게/비밀 가게', '취소 표시의 이름 ' || e) from unnest(array['select public.cancel_plan(''POLL'')', 'select public.delete_poll(''POLL'')']) e, unnest(array[false, true]) c;
select pg_temp.ok(pg_temp.named(case when first then array[e, d] else array[d, e] end, c) in ('-/-'), format('%s, %s, 먼저 끝냄 %s, 코스 %s → %s', e, d, first, c, pg_temp.named(case when first then array[e, d] else array[d, e] end, c)))
  from unnest(array['do $x$ begin perform public.cancel_plan(''POLL''); exception when sqlstate ''P0002'' then null; end $x$', 'do $x$ begin perform public.delete_poll(''POLL''); exception when sqlstate ''P0002'' then null; end $x$']) e,
       unnest(array['delete from public.places where id = ''PLACE''', 'delete from public.posts where id = (select post_id from public.places where id = ''PLACE'')', 'update public.places set place_name = ''고친 이름'' where id = ''PLACE''', 'update public.places set address = ''서울 성동구 2'' where id = ''PLACE''', 'update public.places set lat = 37.6 where id = ''PLACE''']) d,
       unnest(array[true, false]) first, unnest(array[false, true]) c;
-- 관계없는 장소, 종류, 같은 값은 그대로
select pg_temp.ok(pg_temp.named(array['select public.cancel_plan(''POLL'')', d], true) = '비밀 가게/비밀 가게', d) from unnest(array['delete from public.places where id = ''OTHER''', 'update public.places set category = ''카페'' where id = ''PLACE''', 'update public.places set place_name = place_name where id = ''PLACE''', 'delete from public.courses where id = ''COURSE''']) d;
-- 트리거가 잠긴 행을 건너뛰어도 보이지 않고 정리할 때 지운다
alter table public.places disable trigger places_forget_plan_cancel_on_delete;
select pg_temp.ok(pg_temp.named(array['select public.cancel_plan(''POLL'')', 'delete from public.places where id = ''PLACE''']) = '-/비밀 가게', '건너뛴 이름은 보이지 않음');
select pg_temp.ok(pg_temp.named(array['select public.cancel_plan(''POLL'')', 'delete from public.places where id = ''PLACE''', 'select public.plan_share_sweep()']) = '-/-', '정리하면 지움');
alter table public.places enable trigger places_forget_plan_cancel_on_delete;
select pg_temp.ok(pg_temp.named(array['select public.cancel_plan(''POLL'')', 'select public.plan_share_sweep()']) = '비밀 가게/비밀 가게', '정리해도 남는 이름');
select pg_temp.ok(not (pg_temp.box(2) -> 'cancelled')::text ~ 'place_id|place_mark', '응답에 장소 id 없음');

-- 13. 신고로 숨긴 약속은 취소하지 않는다. 다시 열면 취소할 수 있다 ----------------------------------------
delete from public.plan_cancels where true;
select pg_temp.fresh() as p \gset
select pg_temp.tok(:'p') as tok \gset
select pg_temp.save(2, :'tok') as c2 \gset
update public.polls set hidden_at = now() where id = :'p';
select pg_temp.login(1);
select pg_temp.expect(format('select public.cancel_plan(%L)', :'p'), 'BAD_REQUEST');
select pg_temp.ok(pg_temp.cancelled(2) = 0 and pg_temp.link(2, :'c2') = 'closed', '숨긴 동안');
select pg_temp.login(1);
select pg_temp.ok(public.reopen_poll(:'p') ->> 'cancelled_at' is null, '다시 열기');
select pg_temp.cancel(1, :'p') is not null;
select pg_temp.ok(pg_temp.link(2, :'c2') = 'cancelled' and public.poll_public_view(:'tok', null) -> 'cancelled' = 'true' and (select count(*) = 1 from public.plan_cancels where poll_id = :'p' and recipient_id = public.fn_uid(2)), '다시 연 뒤 취소');
-- 취소한 뒤 숨겨도 다시 취소하면 같은 응답이다
update public.polls set hidden_at = now() where id = :'p';
select pg_temp.ok(pg_temp.cancel(1, :'p') ->> 'cancelled_at' is not null, '취소한 뒤 숨김');
delete from public.courses where id = :'c2';

-- 14. 다녀온 약속을 정리할 때는 취소로 알리지 않는다 ----------------------------------------------------
-- 오늘이거나 날짜가 없고, 코스를 시작했거나 장소를 만든 뒤에 가 본 곳으로 기록했을 때
create function pg_temp.tidy(p_day int, p_steps text[], p_end text, p_course boolean) returns int language plpgsql as $$
declare v_place uuid := pg_temp.mkplace(1, '정리'); v_other uuid := pg_temp.mkplace(1, '둘째'); v_course uuid; v uuid; x text; n int; begin
  delete from public.plan_cancels where true;
  delete from public.analyze_rate_limits where key like 'plan-%';
  if p_course then v_course := pg_temp.mkcourse(1, array[v_place, v_other]); end if;
  v := (pg_temp.plan(1, case when not p_course then v_place end, v_course, case when p_day is not null then pg_temp.day(p_day) end) ->> 'id')::uuid;
  perform pg_temp.send(1, v, array(select id from public.friend_pairs where user_a = public.fn_uid(1) and user_b = public.fn_uid(2) and active));
  foreach x in array p_steps || p_end loop
    perform pg_temp.login(1);
    execute replace(replace(replace(replace(x, 'PLACE', v_place::text), 'OTHER', v_other::text), 'POLL', v::text), 'COURSE', coalesce(v_course::text, ''));
  end loop;
  select count(*) into n from public.plan_cancels;
  delete from public.polls where id = v; delete from public.courses where id = v_course; delete from public.places where id in (v_place, v_other);
  return n; end $$;
select pg_temp.ok(pg_temp.tidy(d, s, e, c) = w, n) from (values
  ('지움: 오늘, 기록 없음', 0, '{}'::text[], 'select public.delete_poll(''POLL'')', false, 1),
  ('지움: 날짜 없음, 기록 없음', null, '{}', 'select public.delete_poll(''POLL'')', false, 1),
  ('지움: 오늘, 가 봤어요', 0, array['select public.set_place_visit(''PLACE'', true, null)'], 'select public.delete_poll(''POLL'')', false, 0),
  ('지움: 날짜 없음, 가 봤어요', null, array['select public.set_place_visit(''PLACE'', true, null)'], 'select public.delete_poll(''POLL'')', false, 0),
  ('지움: 앞날, 가 봤어요', 3, array['select public.set_place_visit(''PLACE'', true, null)'], 'select public.delete_poll(''POLL'')', false, 1),
  ('지움: 오늘, 만들기 전에 가 봤던 곳', 0, array['update public.places set visited_at = now() - interval ''30 days'' where id = ''PLACE'''], 'select public.delete_poll(''POLL'')', false, 1),
  ('지움: 오늘, 가 봤어요를 되돌림', 0, array['select public.set_place_visit(''PLACE'', true, null)', 'select public.set_place_visit(''PLACE'', false, null)'], 'select public.delete_poll(''POLL'')', false, 1),
  ('지움: 오늘, 코스 시작', 0, array['update public.courses set status = ''active'', activated_at = now() where id = ''COURSE'''], 'select public.delete_poll(''POLL'')', true, 0),
  ('지움: 앞날, 코스 시작', 3, array['update public.courses set status = ''active'', activated_at = now() where id = ''COURSE'''], 'select public.delete_poll(''POLL'')', true, 1),
  ('지움: 오늘, 코스의 둘째 칸을 가 봤어요', 0, array['select public.set_place_visit(''OTHER'', true, null)'], 'select public.delete_poll(''POLL'')', true, 0),
  ('지움: 오늘, 관계없는 곳을 가 봤어요', 0, array['select public.set_place_visit(''OTHER'', true, null)'], 'select public.delete_poll(''POLL'')', false, 1),
  ('장소를 지움: 오늘, 가 봤어요', 0, array['select public.set_place_visit(''PLACE'', true, null)'], 'delete from public.places where id = ''PLACE''', false, 0),
  ('장소를 고침: 오늘, 가 봤어요', 0, array['select public.set_place_visit(''PLACE'', true, null)'], 'update public.places set address = ''서울 성동구 3'' where id = ''PLACE''', false, 0),
  ('장소를 지움: 오늘, 기록 없음', 0, '{}', 'delete from public.places where id = ''PLACE''', false, 1),
  ('직접 취소: 오늘, 가 봤어요', 0, array['select public.set_place_visit(''PLACE'', true, null)'], 'select public.cancel_plan(''POLL'')', false, 1)) t (n, d, s, e, c, w);
delete from public.plan_cancels where true;

-- 15. 탈퇴 ------------------------------------------------------------------------
select pg_temp.fresh() as p \gset
delete from auth.users where id = public.fn_uid(1);
select pg_temp.ok((select count(*) = 0 from public.plan_cancels), '보낸 사람 탈퇴: 취소 표시를 만들지도 남기지도 않음');
delete from auth.users where id::text like '95777777-%';
select pg_temp.ok(not exists (select 1 from public.plan_cancels) and not exists (select 1 from public.plan_shares) and not exists (select 1 from public.polls where user_id::text like '95777777-%'), '모두 탈퇴');
select pg_temp.clear();
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $$ select now() $$;
drop function public.fn_uid(int);
select 'plan_lifecycle.sql OK' as result;
