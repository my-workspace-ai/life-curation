-- 같은 곳의 약속 두 개와 코스 연결, 정한 곳의 칸 확인 (plan_lifecycle.sql 과 같은 방식). 실패하면 예외로 끝난다.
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
create function pg_temp.day(n int) returns date language sql security definer as $$ select public.drawer_today() + n $$;
create function pg_temp.place(p_name text, p_category text default '양식') returns uuid language plpgsql as $$ declare v_post uuid; v uuid; begin
  insert into public.posts (user_id, post_key, source_url, source_platform, caption) values (public.fn_uid(1), 'k' || gen_random_uuid(), 'https://youtu.be/x', 'youtube', '') returning id into v_post;
  insert into public.places (user_id, post_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin)
  values (public.fn_uid(1), v_post, 0, p_name, '서울 성동구 1', p_category, 37.5, 127, 'https://map.naver.com/x', 'https://map.kakao.com/x', 'ai') returning id into v;
  return v; end $$;
create function pg_temp.course(p_places uuid[], p_date date) returns uuid language plpgsql as $$ begin
  perform pg_temp.login(1);
  return public.save_course('성동구 약속', '성동구', p_date, 'walk', 2::smallint, (
    select jsonb_agg(jsonb_build_object('slot', (array['lunch','sight','cafe','dinner'])[i], 'source', 'saved', 'place_id', pl.id, 'place_name', pl.place_name, 'address', pl.address, 'category', pl.category,
      'lat', pl.lat, 'lng', pl.lng, 'naver_map_url', pl.naver_map_url, 'kakao_map_url', pl.kakao_map_url, 'leg_distance_m', case when i > 1 then 100 end) order by i)
    from unnest(p_places) with ordinality u (id, i) join public.places pl on pl.id = u.id)); end $$;
create function pg_temp.plan(p_place uuid, p_course uuid, p_date date, p_time text default null) returns uuid language plpgsql as $$ begin
  delete from public.analyze_rate_limits where key like 'poll-create%'; perform pg_temp.login(1);
  return (public.create_plan(gen_random_uuid(), p_place, p_course, p_date, p_time) ->> 'id')::uuid; end $$;
create function pg_temp.mine(p uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.login(1); return (select x from jsonb_array_elements(public.my_polls()) x where x ->> 'id' = p::text); end $$;
create function pg_temp.got(p uuid) returns text language plpgsql as $$ begin perform pg_temp.login(2);
  return (select concat_ws(' ', x ->> 'place_name', x ->> 'stop_count', x ->> 'date', x ->> 'time', x ->> 'course_id')
    from jsonb_array_elements(public.plan_inbox() -> 'shares') x where x ->> 'token' = (select token from public.polls where id = p)); end $$;

insert into auth.users (id) select public.fn_uid(n) from generate_series(1, 2) n;
insert into public.friend_profiles (user_id, nickname) select public.fn_uid(n), '친구' || n from generate_series(1, 2) n;
insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) values (public.fn_uid(1), public.fn_uid(2), now(), now()) returning id as f \gset
select pg_temp.place('로우키') as lo \gset
select pg_temp.place('밀로') as mi \gset
select pg_temp.place('서울숲') as so \gset

-- 1. 로우키 한 곳 약속(1일 뒤 19:00)과 로우키가 셋째 칸인 밀로 코스 약속(8일 뒤) ------------------------------
select pg_temp.plan(:'lo', null, pg_temp.day(1), '19:00') as a \gset
select pg_temp.course(array[:'mi', :'so', :'lo']::uuid[], null) as c \gset
select pg_temp.plan(null, :'c', pg_temp.day(8), '12:00') as b \gset
select pg_temp.login(1);
select public.plan_send(x, array[:'f']::uuid[]) is not null from unnest(array[:'a', :'b']::uuid[]) x;
select pg_temp.ok(pg_temp.mine(:'a') -> 'course_id' = 'null' and pg_temp.mine(:'a') ->> 'plan_date' = pg_temp.day(1)::text and pg_temp.mine(:'a') ->> 'plan_time' = '19:00'
  and pg_temp.mine(:'b') ->> 'course_id' = :'c' and pg_temp.mine(:'b') ->> 'plan_date' = pg_temp.day(8)::text, '만든 사람의 두 약속');
select pg_temp.ok(pg_temp.got(:'a') = '로우키 1 ' || pg_temp.day(1) || ' 19:00' and pg_temp.got(:'b') = '밀로 3 ' || pg_temp.day(8) || ' 12:00', '받은 사람의 두 약속');
-- 담아도 따로다
select pg_temp.login(2);
select public.save_received_course(token) ->> 'course_id' as ra from public.polls where id = :'a' \gset
select public.save_received_course(token) ->> 'course_id' as rb from public.polls where id = :'b' \gset
select pg_temp.ok(:'ra' <> :'rb' and pg_temp.got(:'a') like '%' || :'ra' and pg_temp.got(:'b') like '%' || :'rb', '담은 코스도 둘');
-- 한쪽 날짜와 시간을 바꿔도 다른 쪽은 그대로
select pg_temp.login(1);
select public.set_poll_date(:'a', pg_temp.day(2)) is not null;
select public.set_poll_when(:'a', pg_temp.day(2), '18:00') is not null;
select pg_temp.ok(pg_temp.mine(:'b') ->> 'plan_date' = pg_temp.day(8)::text and pg_temp.mine(:'b') ->> 'plan_time' = '12:00' and (select course_date from public.courses where id = :'c') = pg_temp.day(8), '첫 약속 날짜');
select pg_temp.login(1);
select public.set_course_date(:'c', pg_temp.day(9)) is not null;
select pg_temp.ok(pg_temp.mine(:'a') ->> 'plan_date' = pg_temp.day(2)::text and pg_temp.mine(:'b') ->> 'plan_date' = pg_temp.day(9)::text, '코스 날짜');
select pg_temp.login(2);
select pg_temp.ok((select string_agg(x ->> 'place_name' || (x ->> 'changed') || (x ->> 'link_date'), ',' order by x ->> 'place_name' collate "C")
  from jsonb_array_elements(public.received_plans()) x) = '로우키true' || pg_temp.day(2) || ',밀로true' || pg_temp.day(9), '담은 약속도 각자 바뀜');

-- 2. 다른 날 약속에 붙은 코스는 붙이지 않는다 (붙이면 두 약속의 날짜가 함께 바뀌므로 장소로 추정해 붙이는 앱도 막는다) ---------
select pg_temp.login(1);
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'a', :'c'), 'BAD_REQUEST');
select pg_temp.ok(pg_temp.mine(:'a') -> 'course_id' = 'null' and pg_temp.mine(:'b') ->> 'course_id' = :'c' and (select course_date from public.courses where id = :'c') = pg_temp.day(9), '거절하면 그대로');
-- 같은 날이거나 날짜를 정하지 않았으면 붙이고 함께 바꾼다 (명세 "약속 날짜")
select public.set_poll_date(:'a', pg_temp.day(9)) is not null;
select pg_temp.ok(public.set_poll_course(:'a', :'c') ->> 'course_id' = :'c', '같은 날');
select pg_temp.ok(public.set_poll_date(:'a', pg_temp.day(10)) ->> 'plan_date' = pg_temp.day(10)::text and pg_temp.mine(:'b') ->> 'plan_date' = pg_temp.day(10)::text, '직접 함께 붙였으면 같이 바뀜');
select public.set_poll_course(:'a', null) is not null;
-- 취소하거나 끝난 약속에 붙었던 코스는 다시 사용한다
select pg_temp.login(1);
select public.set_poll_date(:'a', pg_temp.day(3)) is not null;
update public.polls set purge_at = now() where id = :'b';
select pg_temp.ok(public.set_poll_course(:'a', :'c') ->> 'course_id' = :'c', '끝난 약속');
select public.set_poll_course(:'a', null) is not null;
update public.polls set purge_at = now() + interval '10 days', course_id = null where id = :'b';
update public.courses set course_date = null where id = :'c';

-- 3. linked_course_id: 이 약속에서 만든 코스. 나만 저장한 코스와 보이지 않게 된 코스도 구분한다 -------------------
select pg_temp.login(1);
select pg_temp.plan(:'lo', null, pg_temp.day(1), '19:00') as p \gset
select pg_temp.ok(pg_temp.mine(:'p') ? 'linked_course_id' and pg_temp.mine(:'p') -> 'linked_course_id' = 'null', '없으면 null');
select pg_temp.course(array[:'lo', :'mi']::uuid[], pg_temp.day(1)) as k \gset
set role anon;
select pg_temp.expect(format('select public.link_poll_course(%L, %L)', :'p', :'k'), 'permission denied');
set role service_role;
select pg_temp.expect(format('select public.link_poll_course(%L, %L)', :'p', :'k'), 'permission denied');
set role authenticated;
select pg_temp.login(null::uuid);
select pg_temp.expect(format('select public.link_poll_course(%L, %L)', :'p', :'k'), 'AUTH_REQUIRED');
select pg_temp.login(2);
select pg_temp.expect(format('select public.link_poll_course(%L, %L)', :'p', :'k'), 'NOT_FOUND');
select pg_temp.login(1);
select pg_temp.expect(format('select public.link_poll_course(%L, gen_random_uuid())', :'p'), 'NOT_FOUND');
select pg_temp.expect(format('select public.link_poll_course(%L, %L)', :'p', :'ra'), 'NOT_FOUND');
select pg_temp.ok(public.link_poll_course(:'p', :'k') ->> 'linked_course_id' = :'k' and public.link_poll_course(:'p', :'k') -> 'course_id' = 'null', '연결만 하고 공개하지 않음 (여러 번 가능)');
reset role;
select token as tok from public.polls where id = :'p' \gset
select pg_temp.ok(public.poll_public_view(:'tok', null) -> 'course' = 'null' and not public.poll_public_view(:'tok', null) ? 'linked_course_id', '링크에는 없음');
select pg_temp.expect(format('select public.link_poll_course(%L, %L)', :'a', :'k'), 'BAD_REQUEST');
select pg_temp.ok(pg_temp.mine(:'a') ->> 'linked_course_id' = :'c', '떼어도 만든 코스는 기억함');
-- 나만 저장한 코스의 날짜는 약속과 따로다
select public.set_course_date(:'k', pg_temp.day(5)) is not null;
select pg_temp.ok(pg_temp.mine(:'p') ->> 'plan_date' = pg_temp.day(1)::text, '나만 저장한 코스의 날짜');
-- 붙이면 같은 값, 보이지 않게 되면 course_id 만 null
select pg_temp.ok(public.set_poll_course(:'p', :'k') ->> 'linked_course_id' = :'k', '붙임');
update public.course_stops set address = 'a://b' where course_id = :'k' and position = 1;
select pg_temp.ok(pg_temp.mine(:'p') -> 'course_id' = 'null' and pg_temp.mine(:'p') ->> 'linked_course_id' = :'k', '보이지 않는 코스');
-- 다른 코스를 붙이면 바뀌고, 코스를 지우면 비고, 정한 곳이 비면 비운다
select pg_temp.course(array[:'lo', :'so']::uuid[], null) as k2 \gset
select pg_temp.ok(public.set_poll_course(:'p', :'k2') ->> 'linked_course_id' = :'k2', '바꿔 붙임');
delete from public.courses where id = :'k2';
select pg_temp.ok(pg_temp.mine(:'p') -> 'linked_course_id' = 'null' and pg_temp.mine(:'p') -> 'course_id' = 'null', '코스 삭제');
select public.link_poll_course(:'p', :'k') is not null;
select pg_temp.ok(public.link_poll_course(:'p', null) -> 'linked_course_id' = 'null', '연결 해제');
select public.link_poll_course(:'p', :'k') is not null;
select public.cancel_plan(:'p') is not null;
select pg_temp.ok(pg_temp.mine(:'p') -> 'linked_course_id' = 'null', '약속 취소');
select pg_temp.expect(format('select public.link_poll_course(%L, %L)', :'p', :'k'), 'BAD_REQUEST');

-- 4. 정한 곳 한 칸: 종류가 분명하면 그 칸, 아니면 투표에서 고른 종류 ------------------------------------
create function pg_temp.slot(p_kind text, p_category text) returns text language plpgsql as $$ declare v uuid; s text; begin
  delete from public.analyze_rate_limits where key like 'poll-create%';
  v := (public.create_poll(public.fn_uid(1), gen_random_uuid(), '용산', public.drawer_today() + 1, p_kind,
    jsonb_build_array(jsonb_build_object('place_name', '리움', 'category', p_category, 'lat', 37.5, 'lng', 127), jsonb_build_object('place_name', '둘', 'lat', 37.5, 'lng', 127))) ->> 'id')::uuid;
  perform pg_temp.login(1); perform public.close_poll(v, 0::smallint);
  s := (select public.poll_plan_json(p) #>> '{stops,0,slot}' from public.polls p where p.id = v);
  perform public.delete_poll(v);
  return s; end $$;
select pg_temp.ok(pg_temp.slot(k, c) = w, '칸 ' || coalesce(k, '-') || ' ' || coalesce(c, '-') || ' ' || w || ' / ' || pg_temp.slot(k, c)) from (values
  (null, '미술관', 'sight'), (null, '사립미술관', 'sight'), (null, '박물관', 'sight'), (null, '전시', 'sight'), (null, '전시관', 'sight'), (null, '문화,예술 > 문화시설 > 미술관', 'sight'), (null, '갤러리', 'sight'), (null, '공원', 'sight'),
  ('meal', '미술관', 'sight'), ('cafe', '전시/와인', 'sight'), (null, '카페', 'cafe'), (null, '커피전문점 > 스타벅스', 'cafe'), ('meal', '카페', 'cafe'), (null, '갤러리 카페', 'cafe'),
  (null, '한식', 'lunch'), (null, '사찰음식', 'lunch'), (null, null, 'lunch'), ('sight', null, 'sight'), ('cafe', null, 'cafe'), ('bar', null, 'dinner'), ('sight', '아트센터', 'sight'), ('cafe', '브런치', 'cafe'),
  (null, '이자카야', 'dinner'), ('meal', '호텔', 'lunch'), (null, '일식/이자카야', 'lunch'), ('bar', '한식', 'dinner')) t (k, c, w);

delete from auth.users where id::text like '96777777-%';
select pg_temp.ok(not exists (select 1 from public.polls where user_id::text like '96777777-%'), '탈퇴');
delete from public.analyze_rate_limits where key like 'plan-%' or key like 'poll-create%';
drop function public.fn_uid(int);
select 'plan_links.sql OK' as result;
