-- 서랍 마이그레이션 검증. Supabase 흉내 스키마(tests/db/supabase_stub.sql)와 전체 마이그레이션을 적용한 빈 DB에서 실행한다.
\set ON_ERROR_STOP 1
begin;
insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
create function pg_temp.ok(p boolean, m text) returns void language plpgsql as $$ begin if p is distinct from true then raise exception 'FAIL %', m; end if; raise notice 'ok %', m; end $$;
create function pg_temp.mkpost(u uuid, n int, days int, pre text) returns void language plpgsql as $$
declare v uuid; begin
  insert into public.posts (user_id, post_key, source_url, source_platform, caption) values (u, pre, 'https://youtu.be/' || pre, 'youtube', 'c') returning id into v;
  insert into public.places (post_id, user_id, position, place_name, naver_map_url, kakao_map_url, lat, lng, created_at)
  select v, u, i, pre || i, 'https://map.naver.com/x', 'https://map.kakao.com/x', 37.5, 127.0, now() - make_interval(days => days) from generate_series(0, n - 1) i;
end $$;
create function pg_temp.login(u text) returns void language sql as $$ select set_config('request.jwt.claim.sub', u, true) $$;
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'

-- 시작 전: 예정일 없음
select pg_temp.mkpost(:'A', 12, 60, 'old');
select pg_temp.mkpost(:'A', 2, 3, 'new');
select pg_temp.mkpost(:'B', 3, 60, 'b');
select pg_temp.ok((select count(*) = 0 from public.places where drawer_on is not null), '시작 전에는 예정일 없음');
update public.places set visited_at = now() where place_name = 'old11';

select pg_temp.login(:'A');
set local role authenticated;
select public.start_drawer();
reset role;
select pg_temp.ok((select min(drawer_on) = public.drawer_today() + 14 from public.places where place_name like 'old%'), '유예 14일');
select pg_temp.ok((select max(c) = 5 from (select count(*) c from public.places where user_id = :'A' and drawer_on is not null group by drawer_on) x), '하루 최대 5곳');
select pg_temp.ok((select drawer_on = public.drawer_today() + 35 from public.places where place_name = 'new0'), '최근 저장은 38일째');
select pg_temp.ok((select drawer_on is null from public.places where place_name = 'old11'), '가 본 곳은 예정 없음');
select pg_temp.ok((select count(*) = 0 from public.places where user_id = :'B' and drawer_on is not null), '다른 회원은 그대로');
create temp table t as select id, drawer_on from public.places;
set local role authenticated; select public.start_drawer(); reset role;
select pg_temp.ok((select count(*) = 0 from t join public.places p using (id) where t.drawer_on is distinct from p.drawer_on), '다시 불러도 그대로');

-- 시작 뒤 한 번에 많이 저장
select pg_temp.mkpost(:'A', 7, 0, 'bulk');
select pg_temp.ok((select count(*) = 5 from public.places where place_name like 'bulk%' and drawer_on = public.drawer_today() + 38), '일괄 저장 5곳');
select pg_temp.ok((select count(*) = 2 from public.places where place_name like 'bulk%' and drawer_on = public.drawer_today() + 39), '나머지 2곳은 다음 날');

-- 한 문장으로 여러 행을 되돌려도 나뉜다
update public.places set visited_at = now() where user_id = :'A' and place_name like 'bulk%';
select pg_temp.ok((select count(*) = 0 from public.places where place_name like 'bulk%' and drawer_on is not null), '가 봤어요면 예정 해제');
update public.places set visited_at = null where user_id = :'A' and place_name like 'bulk%';
select pg_temp.ok((select max(drawer_on) = public.drawer_today() + 39 and bool_and(fade_from is not null) from public.places where place_name like 'bulk%'), '가 봤어요를 지우면 처음부터');

-- 나중에 갈 곳
set local role authenticated;
select pg_temp.ok((select later_at is not null and drawer_on is null from public.set_place_later((select id from public.places where place_name = 'old0'), true)), '나중에 갈 곳');
select pg_temp.ok((select later_at is null and drawer_on > (now() at time zone 'Asia/Seoul')::date + 37 and fade_from is not null from public.set_place_later((select id from public.places where place_name = 'old0'), false)), '나중에 갈 곳 해제');
reset role;

-- 꺼내기: 남의 장소는 건너뛰고 12곳을 나눈다
create temp table ids as select array_agg(id) a from public.places;
grant select on ids to authenticated;
set local role authenticated;
create temp table took as select * from public.take_out_places((select a from ids));
reset role;
select pg_temp.ok((select count(*) = (select count(*) from public.places where user_id = :'A' and visited_at is null) from took), '내 안 간 곳만 꺼낸다');
select pg_temp.ok((select max(c) = 5 and min(d) = public.drawer_today() + 38 from (select drawer_on d, count(*) c from took group by 1) x), '꺼낸 곳도 하루 5곳');
select pg_temp.ok((select count(*) = 0 from public.places where user_id = :'B' and fade_from is not null), '남의 장소는 그대로');

-- 입력·권한
do $$ begin perform public.take_out_places('{}'); raise exception 'FAIL empty'; exception when sqlstate '22023' then null; end $$;
do $$ begin perform public.set_place_later((select id from public.places where place_name = 'b0'), true); raise exception 'FAIL other'; exception when sqlstate 'P0002' then null; end $$;
do $$ begin set local role anon; perform public.start_drawer(); raise exception 'FAIL anon'; exception when insufficient_privilege then null; end $$;
reset role;
do $$ begin set local role authenticated; update public.places set drawer_on = null; raise exception 'FAIL update'; exception when insufficient_privilege then null; end $$;
reset role;
do $$ begin set local role authenticated; perform public.next_drawer_day(auth.uid(), current_date); raise exception 'FAIL internal'; exception when insufficient_privilege then null; end $$;
reset role;

-- 약속
insert into public.courses (user_id, title, transport, course_date, status) values (:'A', 'c1', 'walk', public.drawer_today() + 5, 'planned'), (:'A', 'c2', 'walk', null, 'planned'), (:'A', 'c3', 'walk', public.drawer_today() - 8, 'planned'), (:'A', 'c4', 'walk', public.drawer_today(), 'done');
insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, lat, lng, naver_map_url, kakao_map_url)
select c.id, :'A', 0, 'lunch', 'saved', p.id, 'x', 37, 127, 'https://map.naver.com/x', 'https://map.kakao.com/x'
from public.courses c join public.places p on p.place_name = 'old' || (right(c.title, 1)::int) and p.user_id = :'A' where c.user_id = :'A';
set local role authenticated;
create temp table holds as select * from public.drawer_holds();
reset role;
select pg_temp.ok((select array_agg(p.place_name || ':' || (h.until_on - public.drawer_today()) order by p.place_name) = array['old1:5', 'old2:30'] from holds h join public.places p on p.id = h.place_id), '코스 약속');
select pg_temp.login(:'B');
set local role authenticated;
select pg_temp.ok((select count(*) = 0 from public.drawer_holds()), '남의 약속은 보이지 않는다');
reset role;
select pg_temp.login(:'A');

do $$ begin
  if to_regclass('public.polls') is null then
    create table public.polls (id uuid primary key default gen_random_uuid(), user_id uuid, poll_date date, closes_at timestamptz, closed_at timestamptz, decided_position smallint, hidden_at timestamptz);
    create table public.poll_options (poll_id uuid, position smallint, place_id uuid);
  end if;
end $$;
\if :{?with_polls}
\else
insert into public.polls (id, user_id, poll_date, closes_at) values ('00000000-0000-0000-0000-0000000000c1', :'A', public.drawer_today() + 9, now() + interval '7 days');
insert into public.poll_options values ('00000000-0000-0000-0000-0000000000c1', 0, (select id from public.places where place_name = 'old3'));
insert into public.polls (id, user_id, closes_at, closed_at, decided_position) values ('00000000-0000-0000-0000-0000000000c2', :'A', now(), now(), 1);
insert into public.poll_options values ('00000000-0000-0000-0000-0000000000c2', 0, (select id from public.places where place_name = 'old4')), ('00000000-0000-0000-0000-0000000000c2', 1, (select id from public.places where place_name = 'old5'));
select pg_temp.ok((select array_agg(p.place_name || ':' || (h.until_on - public.drawer_today()) order by p.place_name) = array['old3:9', 'old5:14'] from public.drawer_holds() h join public.places p on p.id = h.place_id where h.kind = 'poll'), '투표 약속');
alter table public.polls drop column decided_position;
select pg_temp.ok((select count(*) = 2 from public.drawer_holds()), '투표 구조가 달라도 코스는 돌려준다');
\endif
rollback;
select 'drawer ok';
