-- 서랍 마이그레이션 검증. Supabase 흉내 스키마(tests/db/supabase_stub.sql)와 전체 마이그레이션(투표 200000 → 서랍 210000)을 적용한 DB에서 실행한다.
-- 실행: tests/db/run.sh. 끝나면 되돌리므로 같은 DB에서 다른 테스트를 이어서 실행할 수 있다.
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
select pg_temp.ok((select max(drawer_on) = public.drawer_today() + 39 and bool_and(fade_from is null) from public.places where place_name like 'bulk%'), '가 봤어요를 지우면 방문 전 예정일');
select pg_temp.ok((select max(c) = 5 from (select count(*) c from public.places where user_id = :'A' and drawer_on is not null group by drawer_on) x), '되돌려도 하루 최대 5곳');

-- 가 봤어요 되돌리기: 방문 전 예정일 (운영에 남은 옛 기록은 저장일 기준)
savepoint visit_undo;
create function pg_temp.undo(p_before date, p_visited timestamptz, p_fade timestamptz default null) returns public.places language plpgsql as $$
declare v public.places; begin
  update public.places set drawer_on = p_before, fade_from = p_fade where place_name = 'new0';
  perform public.set_place_visit((select id from public.places where place_name = 'new0'), true, null);
  perform public.set_place_visit((select id from public.places where place_name = 'new0'), true, '메모');
  update public.places set visited_at = p_visited where place_name = 'new0';
  select * into v from public.set_place_visit((select id from public.places where place_name = 'new0'), false, null);
  return v;
end $$;
select pg_temp.ok((select drawer_on = public.drawer_today() + 2 and fade_from is null and drawer_before_visit is null and created_at < now() - interval '2 days' from pg_temp.undo(public.drawer_today() + 2, now())), '곧 잊힐 곳으로 돌아간다');
select pg_temp.ok((select fade_from = now() - interval '9 days' from pg_temp.undo(public.drawer_today() + 29, now(), now() - interval '9 days')), '꺼낸 때도 그대로');
select pg_temp.ok((select drawer_on = public.drawer_today() - 4 from pg_temp.undo(public.drawer_today() - 4, now())), '서랍에 있던 곳은 서랍으로');
select pg_temp.ok((select drawer_on = public.drawer_today() + 8 from pg_temp.undo(public.drawer_today() - 4, now() - interval '30 days')), '다녀온 동안 지난 예정일은 8일 여유');
select pg_temp.ok((select drawer_on = public.drawer_today() + 35 from pg_temp.undo(null, now())), '예정일 기록이 없으면 저장일부터 38일');
update public.places set created_at = now() - interval '90 days' where place_name = 'new0';
select pg_temp.ok((select drawer_on = public.drawer_today() + 16 from pg_temp.undo(null, now())), '오래 저장한 곳은 서랍을 시작한 날부터 14일 뒤의 빈 날');
select pg_temp.ok((select drawer_on = public.drawer_today() + 2 from pg_temp.undo(public.drawer_today() + 2, now()) where drawer_on is not null), '여러 번 되돌려도 같은 날');
-- 다녀온 곳을 나중에 갈 곳으로 두었다가 해제하면 해제한 때부터
update public.places set visited_at = now() where place_name = 'new0';
update public.places set later_at = now() where place_name = 'new0';
update public.places set visited_at = null where place_name = 'new0';
select pg_temp.ok((select drawer_on is null and drawer_before_visit is null from public.places where place_name = 'new0'), '나중에 갈 곳은 예정 없음');
update public.places set later_at = null where place_name = 'new0';
select pg_temp.ok((select drawer_on >= public.drawer_today() + 38 and fade_from = now() from public.places where place_name = 'new0'), '나중에 갈 곳 해제는 처음부터');
-- 방문 전 날짜가 다섯 곳으로 찼으면 다음 날
update public.places set drawer_on = public.drawer_today() + 60 where place_name in ('old0', 'old1', 'old2', 'old3', 'old4');
update public.places set drawer_on = public.drawer_today() + 60 where place_name = 'new1';
update public.places set visited_at = now() where place_name = 'new1';
update public.places set visited_at = null where place_name = 'new1';
select pg_temp.ok((select drawer_on = public.drawer_today() + 61 from public.places where place_name = 'new1'), '찬 날은 다음 날로');
-- 아직 서랍을 시작하지 않은 회원
update public.places set visited_at = now() where place_name = 'b0';
update public.places set visited_at = null where place_name = 'b0';
select pg_temp.ok((select drawer_on is null and fade_from is null from public.places where place_name = 'b0'), '시작 전에는 되돌려도 예정 없음');
rollback to visit_undo;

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
select pg_temp.ok((select array_agg(p.place_name || ':' || (h.until_on - public.drawer_today()) order by p.place_name) = array['old1:5', 'old2:30', 'old4:0'] from holds h join public.places p on p.id = h.place_id), '코스 약속');
select pg_temp.login(:'B');
set local role authenticated;
select pg_temp.ok((select count(*) = 0 from public.drawer_holds()), '남의 약속은 보이지 않는다');
reset role;
select pg_temp.login(:'A');

-- 다녀온 코스·코스 삭제: 7일 여유
select pg_temp.mkpost(:'A', 6, 60, 'c');
create function pg_temp.mkcourse(p_title text, p_place text, p_date date, p_created int) returns void language plpgsql as $$
declare v uuid; begin
  insert into public.courses (user_id, title, transport, course_date, created_at) values ('00000000-0000-0000-0000-00000000000a', p_title, 'walk', p_date, now() - make_interval(days => p_created)) returning id into v;
  insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, lat, lng, naver_map_url, kakao_map_url)
  select v, user_id, 0, 'lunch', 'saved', id, 'x', 37, 127, 'https://map.naver.com/x', 'https://map.kakao.com/x' from public.places where place_name = p_place;
end $$;
-- hold: 남아 있는 약속의 마지막 날 / grace: 앱이 서랍으로 내리기까지 남은 날 (예정일이 이미 지난 곳). 오늘부터 센다
create function pg_temp.hold(p_place text) returns int language sql as $$ select h.until_on - public.drawer_today() from public.drawer_holds() h join public.places p on p.id = h.place_id where p.place_name = p_place and h.kind <> 'ended' $$;
create function pg_temp.grace(p_place text) returns int language sql as $$ select max(h.until_on) + 7 - public.drawer_today() from public.drawer_holds() h join public.places p on p.id = h.place_id where p.place_name = p_place $$;
create function pg_temp.due(p_place text, n int) returns void language sql as $$ update public.places set drawer_on = public.drawer_today() + n where place_name = p_place $$;
create function pg_temp.due(p_place text) returns int language sql as $$ select drawer_on - public.drawer_today() from public.places where place_name = p_place $$;
select pg_temp.mkcourse('undated', 'c0', null, 3), pg_temp.mkcourse('dated', 'c1', public.drawer_today() - 2, 9), pg_temp.mkcourse('ancient', 'c2', null, 90), pg_temp.mkcourse('gone', 'c3', public.drawer_today() - 30, 60);
select pg_temp.due('c' || i, -20) from generate_series(0, 5) i;
do $$ begin perform public.set_course_status(id, 'done') from public.courses where title in ('undated', 'dated', 'ancient'); end $$;
select pg_temp.ok(pg_temp.hold('c0') = 0, '날짜 없는 코스를 다녀오면 그날까지');
select pg_temp.ok(pg_temp.hold('c1') = -2, '날짜 있는 코스를 다녀오면 코스 날짜까지');
select pg_temp.ok(pg_temp.hold('c2') is null, '오래된 무날짜 코스는 완료해도 다시 꺼내지 않는다');
select pg_temp.ok(pg_temp.due('c0') = -20, '완료는 예정일을 바꾸지 않는다');
delete from public.courses where title in ('undated', 'dated', 'gone');
select pg_temp.ok(pg_temp.grace('c0') = 7 and pg_temp.hold('c0') is null and pg_temp.due('c0') = -20, '코스를 지운 날부터 7일');
select pg_temp.ok(pg_temp.grace('c1') = 5, '끝난 약속을 지우면 남은 여유만');
select pg_temp.ok(pg_temp.grace('c3') is null, '여유가 끝난 코스를 지워도 그대로');
select pg_temp.mkcourse('stale-active', 'c4', public.drawer_today() - 3, 9);
update public.courses set status = 'active', activated_at = now() - interval '3 days' where title = 'stale-active';
select pg_temp.ok(pg_temp.hold('c4') = -3, '끝내지 않은 진행 중 코스도 코스 날짜까지');
delete from public.courses where title = 'stale-active';
-- 예정일이 더 늦으면 그대로, 가 본 곳은 null 그대로
select pg_temp.mkcourse('late', 'c4', public.drawer_today() + 3, 1), pg_temp.mkcourse('vis', 'c5', public.drawer_today() + 3, 1);
select pg_temp.due('c4', 30);
update public.places set visited_at = now() where place_name = 'c5';
delete from public.courses where title in ('late', 'vis');
select pg_temp.ok(pg_temp.due('c4') = 30 and pg_temp.due('c5') is null, '늦은 예정일과 가 본 곳은 그대로');
-- 한꺼번에 지워도 예정일은 그대로이고, 같은 약속을 여러 번 지워도 기록은 하나다
select pg_temp.mkpost(:'A', 8, 60, 'm');
select pg_temp.due('m' || i, -20), pg_temp.mkcourse('m' || i, 'm' || i, public.drawer_today() + 1, 1) from generate_series(0, 7) i;
delete from public.courses where title like 'm_';
select pg_temp.ok((select bool_and(pg_temp.grace(place_name) = 7 and drawer_on = public.drawer_today() - 20) from public.places where place_name like 'm_'), '한꺼번에 지운 코스도 모두 7일');
select pg_temp.mkcourse('m0', 'm0', public.drawer_today() + 1, 1);
delete from public.courses where title = 'm0';
select pg_temp.ok((select count(*) = 1 from public.drawer_ended_holds e join public.places p on p.id = e.place_id where p.place_name = 'm0'), '같은 기록을 되풀이해 남기지 않는다');
select pg_temp.login(:'B');
select pg_temp.ok((select count(*) = 0 from public.drawer_holds()), '남의 끝난 약속은 보이지 않는다');
select pg_temp.login(:'A');
do $$ begin set local role authenticated; perform 1 from public.drawer_ended_holds; raise exception 'FAIL read'; exception when insufficient_privilege then null; end $$;
reset role;

-- 뒤늦게 배정받는 곳은 8일 뒤부터 (주간 알림이 한 번은 나온다)
update public.user_profiles set drawer_started_at = now() - interval '90 days' where user_id = :'A';
update public.places set drawer_on = null where place_name = 'old9';
set local role authenticated; select public.start_drawer(); reset role;
select pg_temp.ok(pg_temp.due('old9') >= 8, '뒤늦은 배정은 8일 뒤부터');

-- 투표
select pg_temp.ok((select provolatile = 's' from pg_proc where oid = 'public.drawer_holds()'::regprocedure), 'drawer_holds 는 stable');
select pg_temp.mkpost(:'A', 10, 60, 'p');
select pg_temp.due('p' || i, -20) from generate_series(0, 9) i;
create function pg_temp.mkpoll(p_id text, p_date date, p_closes timestamptz, p_first int) returns void language plpgsql as $$ begin
  insert into public.polls (id, user_id, region_label, request_id, poll_date, closes_at) values (('00000000-0000-0000-0000-0000000000' || p_id)::uuid, '00000000-0000-0000-0000-00000000000a', '성수', gen_random_uuid(), p_date, p_closes);
  insert into public.poll_options (poll_id, position, place_id, place_name) select ('00000000-0000-0000-0000-0000000000' || p_id)::uuid, i, (select id from public.places where place_name = 'p' || (p_first + i)), 'p' from generate_series(0, 1) i;
end $$;
select pg_temp.mkpoll('c1', public.drawer_today() + 9, now() + interval '7 days', 0);
select pg_temp.ok(pg_temp.hold('p0') = 9 and pg_temp.hold('p1') = 9, '열린 투표');
update public.polls set closed_at = now(), decided_position = 1 where id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.ok(pg_temp.hold('p0') = 0 and pg_temp.hold('p1') = 9, '떨어진 후보는 마감한 날까지, 정해진 곳은 약속까지');
select pg_temp.ok(pg_temp.grace('p0') = 7 and pg_temp.grace('p1') = 16, '떨어진 후보는 7일 여유');
update public.polls set decided_position = null where id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.ok(pg_temp.hold('p1') = 0 and pg_temp.grace('p1') = 7, '결정을 취소하면 마감한 날까지');
-- 마감 시각이 한참 지난 뒤 결정 없이 마감: close_poll 은 closes_at 을 마감 시각으로 사용한다
select pg_temp.mkpoll('c2', public.drawer_today() + 5, now() - interval '12 days', 2);
select pg_temp.ok(pg_temp.hold('p2') = 5, '마감 시각이 지나도 약속 날짜까지');
update public.polls set closed_at = closes_at where id = '00000000-0000-0000-0000-0000000000c2';
select pg_temp.ok(pg_temp.hold('p2') is null and pg_temp.grace('p2') = 7, '늦게 마감해도 마감한 날부터 7일');
-- 숨김·다시 열기·삭제
select pg_temp.mkpoll('c3', public.drawer_today() + 5, now() + interval '3 days', 4);
update public.polls set hidden_at = now() where id = '00000000-0000-0000-0000-0000000000c3';
select pg_temp.ok(pg_temp.hold('p4') = 0 and pg_temp.grace('p4') = 7, '신고로 숨기면 숨긴 날까지');
update public.polls set hidden_at = null where id = '00000000-0000-0000-0000-0000000000c3';
select pg_temp.ok(pg_temp.hold('p4') = 5, '다시 열면 약속까지');
delete from public.polls where id = '00000000-0000-0000-0000-0000000000c3';
select pg_temp.ok(pg_temp.hold('p4') is null and pg_temp.grace('p4') = 7 and pg_temp.grace('p5') = 7, '투표를 지운 날부터 7일');
select pg_temp.mkpoll('c6', null, now() - interval '20 days', 8);
delete from public.polls where id = '00000000-0000-0000-0000-0000000000c6';
select pg_temp.ok(pg_temp.grace('p8') is null, '여유가 끝난 투표를 지워도 그대로');
-- 장소 이름을 고치면 투표 후보에서 빠진다: 고친 날부터 7일. 1곳 남아 자동으로 마감된 투표의 다른 후보도 같다
select pg_temp.mkpoll('c4', public.drawer_today() + 5, now() + interval '3 days', 6);
update public.places set place_name = 'p6b' where place_name = 'p6';
select pg_temp.ok(pg_temp.grace('p6b') = 7 and pg_temp.grace('p7') = 7, '이름을 고치면 7일 여유');
update public.places set place_name = 'p8b' where place_name = 'p8';
select pg_temp.ok(pg_temp.grace('p8b') is null, '투표에 없는 곳은 이름을 고쳐도 그대로');
-- 마감 시각이 6일 지난 투표가 자동으로 마감돼도 남은 후보는 7일 (장소 삭제·이름 수정·게시물 삭제)
select pg_temp.mkpost(:'A', 2, 60, 'x'), pg_temp.mkpost(:'A', 2, 60, 'y'), pg_temp.mkpost(:'A', 1, 60, 'z'), pg_temp.mkpost(:'A', 1, 60, 'w');
create function pg_temp.mkauto(p_places text[]) returns uuid language plpgsql as $$ declare v uuid; begin
  insert into public.polls (user_id, region_label, request_id, poll_date, closes_at) values ('00000000-0000-0000-0000-00000000000a', '성수', gen_random_uuid(), public.drawer_today() + 5, now() - interval '6 days') returning id into v;
  insert into public.poll_options (poll_id, position, place_id, place_name) select v, row_number() over (order by place_name) - 1, id, 'x' from public.places where place_name = any (p_places);
  return v;
end $$;
select pg_temp.due(n, -20) from unnest(array['x0', 'x1', 'y0', 'y1', 'z0', 'w0']) n;
select pg_temp.mkauto('{x0,x1}'), pg_temp.mkauto('{y0,y1}'), pg_temp.mkauto('{z0,w0}');
delete from public.places where place_name = 'x0';
update public.places set place_name = 'y0b' where place_name = 'y0';
delete from public.posts where post_key = 'z';
select pg_temp.ok((select bool_and(pg_temp.grace(n) = 7) from unnest(array['x1', 'y1', 'w0', 'y0b']) n), '자동 마감돼도 7일');
-- 남은 후보가 둘이면 그대로 멈추고, 정해진 곳을 지우면 나머지는 마감한 날까지
select pg_temp.mkauto('{x1,y1,w0}') as auto \gset
update public.polls set closed_at = now(), decided_position = 0 where id = :'auto';
delete from public.places p using public.poll_options o where o.poll_id = :'auto' and o.position = 0 and p.id = o.place_id;
select pg_temp.ok((select decided_position is null from public.polls where id = :'auto') and pg_temp.grace('y1') = 7, '정해진 곳을 지운다');
select pg_temp.ok((select count(*) = 0 from public.drawer_ended_holds e where not exists (select 1 from public.places p where p.id = e.place_id)), '지운 장소의 기록을 남기지 않는다');
-- 여유가 끝난 기록은 다음에 적을 때 지운다
insert into public.drawer_ended_holds (place_id, until_on) select id, public.drawer_today() - 8 from public.places where place_name = 'y1';
select pg_temp.mkauto('{y1,w0}') as auto \gset
delete from public.polls where id = :'auto';
select pg_temp.ok((select count(*) = 0 from public.drawer_ended_holds where until_on < public.drawer_today() - 7), '여유가 끝난 기록 정리');
-- 후보 장소·게시물·회원을 지울 수 있다
delete from public.places where place_name = 'p6b';
insert into public.polls (id, user_id, region_label, request_id, closes_at) values ('00000000-0000-0000-0000-0000000000c5', :'A', '성수', gen_random_uuid(), now() + interval '3 days');
insert into public.poll_options (poll_id, position, place_id, place_name) select '00000000-0000-0000-0000-0000000000c5', i, (select id from public.places where place_name = 'm' || i), 'm' from generate_series(0, 2) i;
update public.polls set closed_at = now(), decided_position = 0 where id = '00000000-0000-0000-0000-0000000000c5';
delete from public.posts where post_key = 'm';
select pg_temp.ok((select count(*) = 0 from public.places where place_name like 'm_'), '투표 후보가 든 게시물을 지운다');
select pg_temp.mkauto('{y1,w0}'), pg_temp.mkcourse('bye', 'y1', public.drawer_today() + 3, 1);
delete from auth.users where id = :'A';
select pg_temp.ok((select count(*) = 0 from public.places where user_id = :'A') and (select count(*) = 0 from public.polls where user_id = :'A') and (select count(*) = 0 from public.drawer_ended_holds), '탈퇴');
rollback;
select 'drawer ok';
