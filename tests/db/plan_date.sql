-- 약속 날짜와 담기 확인 (빈 DB + 전체 마이그레이션 뒤 실행. 앞의 테스트가 자기 데이터를 지운 뒤라 같은 DB를 쓴다). 실패하면 예외로 끝난다.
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


\set A '67777777-0001-4111-8111-111111111111'
\set B '67777777-0002-4111-8111-111111111111'
\set C '67777777-0003-4111-8111-111111111111'
insert into auth.users (id) values (:'A'), (:'B'), (:'C');
insert into auth.users (id, is_anonymous) values ('67777777-0009-4111-8111-111111111111', true);
insert into public.posts (id, user_id, post_key, source_url, source_platform, caption) values
 ('68000000-0001-4111-8111-111111111111', :'A', 'youtube:pd', 'https://youtu.be/pd', 'youtube', '비밀 캡션'),
 ('68000000-0002-4111-8111-111111111111', :'B', 'youtube:pd', 'https://youtu.be/pd', 'youtube', '비밀 캡션');
insert into public.places (id, post_id, user_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin)
select ('69000000-000' || i || '-4111-8111-111111111111')::uuid, case when u = 'A' then '68000000-0001-4111-8111-111111111111'::uuid else '68000000-0002-4111-8111-111111111111' end,
  case when u = 'A' then :'A'::uuid else :'B' end, i, n, '서울 성동구 연무장길 ' || a, '양식', 37.5 + a / 100.0, 127, 'https://map.naver.com/a', 'https://map.kakao.com/a', o
from (values (1, 'A', '연무장 곳간', 1, 'ai'), (2, 'A', '서울숲 온실커피', 2, 'ai'), (3, 'A', '우리집', 3, 'user'), (4, 'B', '연무장 곳간', 1, 'ai'), (5, 'B', '우리집', 4, 'user')) t (i, u, n, a, o);
create function pg_temp.today() returns date language sql as $$ select public.drawer_today() $$;
create function pg_temp.mk(p_date date default null, p_uid uuid default '67777777-0001-4111-8111-111111111111') returns uuid language sql as $$
  select (public.create_poll(p_uid, gen_random_uuid(), '성수', p_date, 'meal',
    '[{"place_id":"69000000-0001-4111-8111-111111111111"},{"place_id":"69000000-0002-4111-8111-111111111111"},{"place_name":"셋","lat":1,"lng":1}]') ->> 'id')::uuid $$;
create function pg_temp.course(p_date date) returns uuid language sql as $$
  select public.save_course('비밀 제목', '성수', p_date, 'walk', 4::smallint, (select jsonb_agg(jsonb_build_object('slot', s, 'source', 'saved', 'place_id', '69000000-000' || i || '-4111-8111-111111111111',
    'place_name', n, 'address', '서울 성동구 연무장길 ' || i, 'category', '양식', 'lat', 37.5 + i / 100.0, 'lng', 127, 'naver_map_url', 'https://map.naver.com/evil', 'kakao_map_url', 'https://map.kakao.com/evil',
    'leg_distance_m', case when i = 2 then 1100 end) order by i) from (values (1, 'lunch', '연무장 곳간'), (2, 'cafe', '서울숲 온실커피')) t (i, s, n))) $$;
create function pg_temp.due(p_date date) returns timestamptz language sql as $$ select (p_date + 4)::timestamp at time zone 'Asia/Seoul' $$;
create function pg_temp.purge(p uuid) returns timestamptz language sql as $$ select purge_at from public.polls where id = p $$;

-- 1. 권한과 입력 -------------------------------------------------------------------
select pg_temp.mk() as p \gset
select token as tok from public.polls where id = :'p' \gset
set role anon;
select pg_temp.expect(format('select public.set_poll_date(%L, null)', :'p'), 'permission denied');
select pg_temp.expect('select public.set_course_date(null, null)', 'permission denied');
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), 'permission denied');
select pg_temp.expect('select public.received_plans()', 'permission denied');
set role service_role;
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), 'permission denied');
set role authenticated;
select pg_temp.expect('select public.' || f, 'permission denied') from unnest(array['poll_plan_date(null)', 'poll_plan_date_max(null)', 'poll_plan_json(null)', 'poll_plan_mark(null)', 'poll_url_encode(null)',
  'poll_map_links(null,null,null,null)', 'received_place(null,null)', 'drawer_poll_until(null,null)']) f;
select pg_temp.login(null);
select pg_temp.expect(format('select public.set_poll_date(%L, null)', :'p'), '로그인 필요');
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), '로그인 필요');
select pg_temp.expect('select public.received_plans()', '로그인 필요');
select pg_temp.login('67777777-0009-4111-8111-111111111111');
select pg_temp.expect(format('select public.set_poll_date(%L, null)', :'p'), '로그인 필요');
select pg_temp.expect('select public.set_course_date(null, null)', '로그인 필요');
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), '로그인 필요');
select pg_temp.login(:'B');
select pg_temp.expect(format('select public.set_poll_date(%L, null)', :'p'), 'NOT_FOUND');
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), 'NOT_DECIDED');
reset role;

-- 2. 만료 규칙 ---------------------------------------------------------------------
select pg_temp.login(:'A');
select pg_temp.expect(format('select public.set_poll_date(%L, %L)', :'p', pg_temp.today()), 'BAD_REQUEST');
select public.close_poll(:'p', null) is not null;
select pg_temp.expect(format('select public.set_poll_date(%L, %L)', :'p', pg_temp.today()), 'BAD_REQUEST');
select pg_temp.ok(public.close_poll(:'p', 0::smallint) ->> 'plan_date' is null and pg_temp.purge(:'p') = (select created_at + interval '14 days' from public.polls where id = :'p'), '날짜 없이 정하면 14일');
select pg_temp.expect(format('select public.set_poll_date(%L, %L)', :'p', d), 'BAD_REQUEST') from unnest(array[pg_temp.today() - 1, pg_temp.today() + 91]) d;
select public.set_poll_date(:'p', pg_temp.today() + 22) as o \gset
select pg_temp.ok(:'o'::jsonb ->> 'plan_date' = (pg_temp.today() + 22)::text and :'o'::jsonb -> 'date' = 'null'::jsonb and pg_temp.purge(:'p') = pg_temp.due(pg_temp.today() + 22), '날짜 3일 뒤까지');
select public.set_poll_date(:'p', pg_temp.today() + 90) is not null;
select pg_temp.ok(pg_temp.purge(:'p') = pg_temp.due(pg_temp.today() + 90), '90일');
select public.set_poll_date(:'p', pg_temp.today() + 2) is not null;
select pg_temp.ok(pg_temp.purge(:'p') = (select created_at + interval '14 days' from public.polls where id = :'p'), '앞당기면 14일보다 짧아지지 않음');
-- 오래된 투표
update public.polls set created_at = now() - interval '40 days', purge_at = now() + interval '20 days', plan_date = pg_temp.today() + 16 where id = :'p';
update public.polls set purge_at = now() + interval '20 days' where id = :'p';
select public.set_poll_date(:'p', null) is not null;
select pg_temp.ok(pg_temp.purge(:'p') between now() + interval '14 days' - interval '1 minute' and now() + interval '14 days', '비우면 14일 남김');
update public.polls set purge_at = now() + interval '5 days' where id = :'p';
select public.close_poll(:'p', null) is not null;
select pg_temp.ok(pg_temp.purge(:'p') between now() + interval '4 days' and now() + interval '5 days', '이전 만료보다 늘리지 않음');
select public.close_poll(:'p', 1::smallint) is not null;
select public.set_poll_date(:'p', pg_temp.today()) is not null;
select pg_temp.ok(pg_temp.purge(:'p') = greatest(pg_temp.due(pg_temp.today()), pg_temp.purge(:'p')) and pg_temp.purge(:'p') > now() + interval '3 days', '오늘로 당겨도 3일');
-- 104일 상한과 고를 수 있는 마지막 날
select pg_temp.ok(public.set_poll_date(:'p', pg_temp.today() + 63) ->> 'plan_date_max' = (pg_temp.today() + 63)::text, '만든 날부터 103일');
select pg_temp.ok(pg_temp.purge(:'p') = (select created_at + interval '104 days' from public.polls where id = :'p'), '104일 상한');
select pg_temp.expect(format('select public.set_poll_date(%L, %L)', :'p', pg_temp.today() + 64), 'BAD_REQUEST');
-- 처음 날짜가 있는 투표는 정할 때 늘어나고, 정한 곳을 취소하면 돌아온다
select pg_temp.mk(pg_temp.today() + 20) as p2 \gset
select pg_temp.ok(public.close_poll(:'p2', 0::smallint) ->> 'plan_date' = (pg_temp.today() + 20)::text and pg_temp.purge(:'p2') = pg_temp.due(pg_temp.today() + 20), '정할 때 계산');
select pg_temp.ok(public.close_poll(:'p2', 1::smallint) is not null and pg_temp.purge(:'p2') = pg_temp.due(pg_temp.today() + 20), '정한 곳을 바꿔도 그대로');
select pg_temp.ok(public.close_poll(:'p2', null) is not null and pg_temp.purge(:'p2') between now() + interval '14 days' - interval '1 minute' and now() + interval '14 days', '취소하면 14일');
-- 숨김: 날짜를 바꾸지 못하고 다시 열어도 날짜와 만료는 그대로
select public.close_poll(:'p2', 0::smallint) is not null;
update public.polls set hidden_at = now() where id = :'p2';
select pg_temp.expect(format('select public.set_poll_date(%L, null)', :'p2'), 'BAD_REQUEST');
select pg_temp.ok(public.reopen_poll(:'p2') ->> 'plan_date' = (pg_temp.today() + 20)::text and pg_temp.purge(:'p2') = pg_temp.due(pg_temp.today() + 20), '다시 열기');
-- 만료된 투표는 되살아나지 않는다
update public.polls set purge_at = now() where id = :'p2';
select pg_temp.expect(format('select public.set_poll_date(%L, null)', :'p2'), 'NOT_FOUND');
update public.polls set decided_position = 1 where id = :'p2';
select pg_temp.ok(pg_temp.purge(:'p2') <= now(), '만료 유지');
select public.purge_expired_polls();
select pg_temp.ok(not exists (select 1 from public.polls where id = :'p2') and exists (select 1 from public.polls where id = :'p'), '삭제는 만료된 것만');
select pg_temp.expect(format('update public.polls set plan_date_set = false where id = %L', :'p'), 'polls_plan_date_check');

-- 3. 서랍 -------------------------------------------------------------------------
create function pg_temp.hold(p_place int, p_kind text) returns date language sql as $$ select until_on from public.drawer_holds() where place_id = ('69000000-000' || p_place || '-4111-8111-111111111111')::uuid and kind = p_kind $$;
select public.set_poll_date(:'p', pg_temp.today() + 30) is not null;
select pg_temp.ok(pg_temp.hold(2, 'poll') = pg_temp.today() + 30, '약속 날짜까지 멈춤');
update public.polls set closed_at = now() - interval '30 days' where id = :'p';
select public.set_poll_date(:'p', null) is not null;
select pg_temp.ok(pg_temp.hold(2, 'ended') = pg_temp.today(), '날짜를 비우면 여유 7일');

-- 4. 코스 날짜 ---------------------------------------------------------------------
select pg_temp.course(pg_temp.today() + 5) as c \gset
select public.set_poll_course(:'p', :'c') as o \gset
select pg_temp.ok(:'o'::jsonb ->> 'plan_date' = (pg_temp.today() + 5)::text, '날짜가 없으면 코스 날짜를 사용');
select public.set_poll_date(:'p', pg_temp.today() + 9) is not null;
select pg_temp.ok((select course_date from public.courses where id = :'c') = pg_temp.today() + 9, '코스 날짜도 바뀜');
select pg_temp.ok((public.set_course_date(:'c', pg_temp.today() + 7)).course_date = pg_temp.today() + 7, '코스 날짜');
select pg_temp.ok((select plan_date from public.polls where id = :'p') = pg_temp.today() + 7, '코스에서 바꿔도 같음');
select pg_temp.ok(pg_temp.hold(1, 'course') = pg_temp.today() + 7, '코스 멈춤');
select pg_temp.expect(format('select public.set_course_date(%L, %L)', :'c', d), 'BAD_REQUEST') from unnest(array[pg_temp.today() - 1, pg_temp.today() + 64, pg_temp.today() + 91]) d;
-- 만든 지 오래된 코스의 날짜를 비우면 여유
update public.courses set created_at = now() - interval '50 days' where id = :'c';
select public.set_course_date(:'c', null) is not null;
select pg_temp.ok(pg_temp.hold(1, 'ended') = pg_temp.today() and (select plan_date_set and plan_date is null from public.polls where id = :'p'), '코스 날짜를 비움');
select public.set_poll_date(:'p', pg_temp.today() + 9) is not null;
-- 따로 정한 날짜가 있으면 다른 코스를 붙여도 약속 날짜를 따른다
select pg_temp.course(pg_temp.today() + 3) as c2 \gset
select public.set_poll_course(:'p', :'c2') is not null;
select pg_temp.ok((select course_date from public.courses where id = :'c2') = pg_temp.today() + 9, '약속 날짜 우선');
select pg_temp.ok(public.poll_public_view(:'tok', null) ->> 'plan_date' = (pg_temp.today() + 9)::text and public.poll_public_view(:'tok', null) #>> '{course,date}' = (pg_temp.today() + 9)::text, '공개 날짜');
-- 진행 중·다녀온 코스는 바꾸지 않고 링크 날짜만 바뀐다
select public.set_course_status(:'c2', 'done') is not null;
select pg_temp.expect(format('select public.set_course_date(%L, null)', :'c2'), 'BAD_REQUEST');
select public.set_poll_date(:'p', pg_temp.today() + 11) is not null;
select pg_temp.ok((select course_date from public.courses where id = :'c2') = pg_temp.today() + 9 and public.poll_public_view(:'tok', null) #>> '{course,date}' = (pg_temp.today() + 11)::text, '다녀온 코스는 그대로');
select public.set_course_status(:'c2', 'planned') is not null;
select pg_temp.login(:'B');
select pg_temp.expect(format('select public.set_course_date(%L, null)', :'c'), 'NOT_FOUND');

-- 4-1. 범위를 벗어난 코스 날짜 (오늘부터 고를 수 있는 마지막 날까지만 약속 날짜로 사용한다)
select pg_temp.login(:'A');
create function pg_temp.cdate(p uuid) returns date language sql as $$ select course_date from public.courses where id = p $$;
create function pg_temp.pdate(p uuid) returns date language sql as $$ select public.poll_plan_date(p) from public.polls p where id = $1 $$;
create function pg_temp.decided(p_date date default null) returns uuid language plpgsql as $$
declare v uuid := pg_temp.mk(p_date); begin perform public.close_poll(v, 0::smallint); return v; end $$;
-- 날짜 없는 투표: 붙이기는 성공하고 약속 날짜는 비어 있으며 코스 날짜는 그대로다
create function pg_temp.kept(p_days int, p_old boolean, p_want boolean) returns void language plpgsql as $$
declare v uuid := pg_temp.decided(); c uuid := pg_temp.course(pg_temp.today() + p_days); o jsonb; before timestamptz;
begin
  if p_old then update public.polls set created_at = now() - interval '40 days', purge_at = now() + interval '20 days' where id = v; end if;
  before := pg_temp.purge(v);
  o := public.set_poll_course(v, c);
  perform pg_temp.ok(o ->> 'course_id' = c::text, '붙이기 성공 ' || p_days);
  perform pg_temp.ok((pg_temp.pdate(v) = pg_temp.today() + p_days) is not distinct from case when p_want then true end, '약속 날짜 ' || p_days);
  perform pg_temp.ok(pg_temp.cdate(c) = pg_temp.today() + p_days, '코스 날짜 유지 ' || p_days);
  if not p_want then
    perform pg_temp.ok(pg_temp.purge(v) = before and (public.poll_public_view(o ->> 'token', null) -> 'plan_date') = 'null' and (public.poll_public_view(o ->> 'token', null) #> '{course,date}') = 'null', '링크에도 날짜 없음 ' || p_days);
    -- 이후 날짜 변경은 투표와 코스에 함께 적용한다
    perform pg_temp.expect(format('select public.set_course_date(%L, %L)', c, pg_temp.today() + p_days), 'BAD_REQUEST');
    perform public.set_poll_date(v, pg_temp.today() + 6);
    perform pg_temp.ok(pg_temp.pdate(v) = pg_temp.today() + 6 and pg_temp.cdate(c) = pg_temp.today() + 6, '날짜를 정하면 같아짐 ' || p_days);
    perform public.set_course_date(c, pg_temp.today() + 7);
    perform pg_temp.ok(pg_temp.pdate(v) = pg_temp.today() + 7, '코스에서 바꿔도 같음 ' || p_days);
  end if;
  perform public.delete_poll(v); delete from public.courses where id = c; delete from public.analyze_rate_limits where key like 'poll-create%';
end $$;
select pg_temp.kept(d, o, w) from (values (-1, false, false), (91, false, false), (400, false, false), (64, true, false), (0, false, true), (90, false, true), (63, true, true)) t (d, o, w);
-- 날짜가 있는 투표: 약속 날짜를 유지하고 계획 상태의 코스를 맞춘다
select pg_temp.decided(pg_temp.today() + 5) as k \gset
select pg_temp.course(pg_temp.today() + 200) as kc \gset
select pg_temp.ok(public.set_poll_course(:'k', :'kc') ->> 'plan_date' = (pg_temp.today() + 5)::text and pg_temp.cdate(:'kc') = pg_temp.today() + 5, '투표 날짜 유지 (먼 코스)');
select pg_temp.course(pg_temp.today() - 3) as kd \gset
select pg_temp.ok(public.set_poll_course(:'k', :'kd') ->> 'plan_date' = (pg_temp.today() + 5)::text and pg_temp.cdate(:'kd') = pg_temp.today() + 5, '투표 날짜 유지 (지난 코스)');
-- 날짜를 비운 투표도 같다
select public.set_poll_date(:'k', null) is not null;
select pg_temp.course(pg_temp.today() + 200) as ke \gset
select pg_temp.ok(public.set_poll_course(:'k', :'ke') -> 'plan_date' = 'null' and pg_temp.cdate(:'ke') = pg_temp.today() + 200, '날짜를 비운 투표');
select public.set_poll_date(:'k', null) is not null;
select pg_temp.ok(pg_temp.cdate(:'ke') is not distinct from pg_temp.today() + 200, '바뀐 것이 없으면 코스도 그대로');
-- 지난 약속 날짜로 앞으로의 코스 날짜를 바꾸지 않는다
update public.polls set plan_date = pg_temp.today() - 1, plan_date_set = true, course_id = null where id = :'k';
select pg_temp.course(pg_temp.today() + 3) as kf \gset
select pg_temp.ok(public.set_poll_course(:'k', :'kf') ->> 'plan_date' = (pg_temp.today() - 1)::text and pg_temp.cdate(:'kf') = pg_temp.today() + 3, '지난 약속 날짜');
select public.set_poll_date(:'k', pg_temp.today() + 4) is not null;
select pg_temp.ok(pg_temp.cdate(:'kf') = pg_temp.today() + 4, '날짜를 다시 정하면 같아짐');
-- 4-2. 같은 코스를 붙인 투표 중 하나라도 고를 수 없는 날짜면 저장하지 않는다
select pg_temp.decided() as m \gset
select public.set_poll_course(:'m', :'kf') is not null;
update public.polls set created_at = now() - interval '40 days', purge_at = now() + interval '20 days' where id = :'k';
select pg_temp.expect(format('select public.set_poll_date(%L, %L)', :'m', pg_temp.today() + 64), 'BAD_REQUEST');
select pg_temp.ok(pg_temp.pdate(:'k') = pg_temp.today() + 4 and pg_temp.pdate(:'m') = pg_temp.today() + 4 and pg_temp.cdate(:'kf') = pg_temp.today() + 4, '거절하면 아무것도 바뀌지 않음');
select pg_temp.expect(format('select public.set_course_date(%L, %L)', :'kf', pg_temp.today() + 64), 'BAD_REQUEST');
select pg_temp.ok(public.set_poll_date(:'m', pg_temp.today() + 63) ->> 'plan_date_max' = (pg_temp.today() + 63)::text and pg_temp.pdate(:'k') = pg_temp.today() + 63, '함께 바꿀 수 있는 마지막 날');
-- 끝난 투표, 떼어 낸 투표, 계획 상태가 아닌 코스는 상한에 넣지 않는다
select public.set_course_status(:'kf', 'done') is not null;
select pg_temp.ok(public.set_poll_date(:'m', pg_temp.today() + 64) ->> 'plan_date_max' = (pg_temp.today() + 90)::text and pg_temp.pdate(:'k') = pg_temp.today() + 63, '다녀온 코스');
select public.set_course_status(:'kf', 'planned') is not null;
select pg_temp.expect(format('select public.set_poll_date(%L, %L)', :'m', pg_temp.today() + 64), 'BAD_REQUEST');
update public.polls set purge_at = now() where id = :'k';
select pg_temp.ok(public.set_poll_date(:'m', pg_temp.today() + 64) is not null, '끝난 투표');
update public.polls set purge_at = now() + interval '20 days' where id = :'k';
select public.set_poll_course(:'k', null) is not null;
select pg_temp.ok(public.set_poll_date(:'m', pg_temp.today() + 65) is not null, '떼어 낸 투표');
select public.delete_poll(x) from unnest(array[:'k', :'m']::uuid[]) x;
delete from public.courses where id in (:'kc', :'kd', :'ke', :'kf');

-- 5. 담기 -------------------------------------------------------------------------
select pg_temp.login(:'A');
select pg_temp.ok(public.save_received_course(:'tok') = jsonb_build_object('own_poll_id', :'p') and (select count(*) = 0 from public.courses where received_token is not null), '본인 투표');
select pg_temp.login(:'B');
select pg_temp.expect('select public.save_received_course(''x'')', 'NOT_FOUND');
select pg_temp.expect('select public.save_received_course(null)', 'NOT_FOUND');
update public.polls set hidden_at = now() where id = :'p';
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), 'NOT_FOUND');
update public.polls set hidden_at = null where id = :'p';
update public.polls set purge_at = now() where id = :'p';
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), 'NOT_FOUND');
update public.polls set purge_at = now() + interval '20 days' where id = :'p';
set role authenticated;
select public.save_received_course(:'tok') as r \gset
select (:'r'::jsonb ->> 'course_id')::uuid as rc \gset
select pg_temp.ok(:'r'::jsonb ->> 'created' = 'true' and public.save_received_course(:'tok') = jsonb_build_object('course_id', :'rc', 'created', false, 'replaced', false), '같은 링크는 한 번');
reset role;
select pg_temp.ok((select user_id = :'B' and title = '성수 약속' and region_label = '성수' and course_date = pg_temp.today() + 11 and party_size is null and status = 'planned' and not is_public and total_distance_m = 1100 from public.courses where id = :'rc'), '담은 코스');
select pg_temp.ok((select count(*) = 2 and bool_and(user_id = :'B') and not bool_or(naver_map_url ~ 'evil') from public.course_stops where course_id = :'rc'), '담은 칸');
select pg_temp.ok((select source = 'saved' and place_id = '69000000-0004-4111-8111-111111111111' from public.course_stops where course_id = :'rc' and position = 0)
  and (select source = 'suggested' and place_id is null from public.course_stops where course_id = :'rc' and position = 1), '같은 가게만 이음');
select pg_temp.ok(not exists (select 1 from public.courses c, public.course_stops s where c.id = :'rc' and s.course_id = c.id and (to_jsonb(c)::text || to_jsonb(s)::text) ~ '(67777777-0001|69000000-000[123]|비밀)'), '만든 사람 정보 없음');
select pg_temp.ok((select naver_map_url = 'https://map.naver.com/p/search/%EC%97%B0%EB%AC%B4%EC%9E%A5%20%EA%B3%B3%EA%B0%84%20%EC%84%9C%EC%9A%B8%20%EC%84%B1%EB%8F%99%EA%B5%AC?c=127,37.51,17,0,0,0,dh'
  and kakao_map_url = 'https://map.kakao.com/link/map/%EC%97%B0%EB%AC%B4%EC%9E%A5%20%EA%B3%B3%EA%B0%84,37.51,127' from public.course_stops where course_id = :'rc' and position = 0), '지도 주소');
select pg_temp.ok(pg_temp.hold(4, 'course') = pg_temp.today() + 11, '담은 사람의 책갈피도 멈춤');
select pg_temp.ok((select (x ->> 'link') = 'open' and (x ->> 'changed') = 'false' and (x ->> 'replaceable') = 'true' from jsonb_array_elements(public.received_plans()) x), '받은 목록');
-- 본인만
set role authenticated;
select pg_temp.login(:'C');
select pg_temp.ok(public.received_plans() = '[]' and not exists (select 1 from public.courses), '남의 담은 코스');
select pg_temp.login(:'A');
select pg_temp.ok(public.received_plans() = '[]' and not exists (select 1 from public.courses where received_token is not null) and public.my_polls()::text !~ :'rc', '만든 사람에게 보이지 않음');
select pg_temp.login(:'B');
select pg_temp.expect(format('update public.courses set received_token = null where id = %L', :'rc'), 'permission denied');
reset role;
-- 다른 사람에게 공개하거나 다른 투표에 붙이지 못한다
select public.accept_course_terms();
select pg_temp.expect(format('select public.set_course_public(%L, true)', :'rc'), 'BAD_REQUEST');
select public.create_poll(:'B', gen_random_uuid(), '성수', null, null, '[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]') ->> 'id' as pb \gset
select public.close_poll(:'pb', 0::smallint) is not null;
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pb', :'rc'), 'BAD_REQUEST');
-- 바뀜과 다시 담기
select pg_temp.login(:'A');
select public.set_poll_date(:'p', pg_temp.today() + 13) is not null;
select pg_temp.login(:'B');
select pg_temp.ok((select (x ->> 'changed') = 'true' from jsonb_array_elements(public.received_plans()) x), '날짜가 바뀜');
select pg_temp.ok((public.save_received_course(:'tok', true) ->> 'replaced') = 'true', '다시 담기');
select pg_temp.ok((select course_date from public.courses where id = :'rc') = pg_temp.today() + 13 and (select count(*) from public.course_stops where course_id = :'rc') = 2, '다시 담기');
select public.set_course_date(:'rc', pg_temp.today() + 2) is not null;
select pg_temp.ok((select (x ->> 'changed') = 'false' from jsonb_array_elements(public.received_plans()) x), '내가 고친 날짜는 바뀐 약속이 아님');
select pg_temp.login(:'A');
select public.set_poll_course(:'p', null) is not null;
select pg_temp.login(:'B');
select pg_temp.ok((public.save_received_course(:'tok', true) ->> 'course_id') = :'rc', '한 칸으로 다시 담기');
select pg_temp.ok((select string_agg(place_name || slot, ',') from public.course_stops where course_id = :'rc') = '서울숲 온실커피lunch', '코스를 떼면 정한 곳 한 칸');
select pg_temp.ok(pg_temp.hold(4, 'ended') = pg_temp.today(), '빠진 장소는 여유 7일');
-- 진행 중, 다녀옴, 후기가 있으면 다시 담지 않는다
select public.set_course_status(:'rc', 'done') is not null;
select pg_temp.expect(format('select public.save_received_course(%L, true)', :'tok'), 'NOT_REPLACEABLE');
select public.set_course_status(:'rc', 'planned') is not null;
select public.save_stop_review(id, 5::smallint, '좋았어요') is not null from public.course_stops where course_id = :'rc';
select pg_temp.expect(format('select public.save_received_course(%L, true)', :'tok'), 'NOT_REPLACEABLE');
select pg_temp.ok((public.save_received_course(:'tok') ->> 'course_id') = :'rc' and (select (x ->> 'replaceable') = 'false' from jsonb_array_elements(public.received_plans()) x), '후기 유지');
-- 위치 없는 장소, 정한 곳 취소
update public.poll_options set lat = null, lng = null where poll_id = :'p' and position = 1;
select pg_temp.login(:'C');
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), 'BAD_REQUEST');
-- 상한 200개, 하루 20번
insert into public.courses (user_id, title, transport) select :'C', 'x', 'walk' from generate_series(1, 200);
update public.poll_options set lat = 37.5, lng = 127 where poll_id = :'p' and position = 1;
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), 'LIMIT_EXCEEDED');
delete from public.courses where user_id = :'C';
select public.save_received_course(:'tok', true) is not null from generate_series(1, 20);
select pg_temp.expect(format('select public.save_received_course(%L, true)', :'tok'), 'LIMIT_EXCEEDED');
select pg_temp.ok((select count(*) = 1 from public.courses where user_id = :'C'), '여러 번 담아도 하나');
update auth.users set banned_until = now() + interval '1 day' where id = :'C';
select pg_temp.expect(format('select public.save_received_course(%L)', :'tok'), '로그인 필요');
update auth.users set banned_until = null where id = :'C';
select pg_temp.login(:'A');
select public.close_poll(:'p', null) is not null;
select pg_temp.login(:'C');
select pg_temp.ok((select (x ->> 'link') = 'undecided' and (x ->> 'changed') = 'false' from jsonb_array_elements(public.received_plans()) x), '정한 곳 취소');
-- 투표와 원래 코스를 지워도, 만든 사람이 탈퇴해도 담은 코스는 남는다
delete from auth.users where id = :'A';
select pg_temp.ok((select (x ->> 'link') = 'closed' and (x ->> 'replaceable') = 'false' from jsonb_array_elements(public.received_plans()) x) and (select count(*) = 2 from public.courses where received_token = :'tok'), '원본 삭제 뒤에도 남음');
select pg_temp.expect(format('select public.save_received_course(%L, true)', :'tok'), 'NOT_FOUND');
-- 담은 사람의 탈퇴
delete from auth.users where id in (:'B', :'C', '67777777-0009-4111-8111-111111111111');
select pg_temp.ok(not exists (select 1 from public.courses) and not exists (select 1 from public.polls), '탈퇴');
select 'plan_date.sql OK' as result;
