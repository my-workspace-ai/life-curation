-- 투표에 코스 붙이기 확인 (빈 DB + 전체 마이그레이션 뒤 실행. polls.sql 이 자기 데이터를 지운 뒤라 같은 DB를 쓴다). 실패하면 예외로 끝난다.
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

\set A '77777777-0001-4111-8111-111111111111'
\set B '77777777-0002-4111-8111-111111111111'
insert into auth.users (id) values (:'A'), (:'B');
insert into public.posts (id, user_id, post_key, source_url, source_platform, caption) values
 ('78000000-0001-4111-8111-111111111111', :'A', 'youtube:pc', 'https://youtu.be/pc', 'youtube', '비밀 캡션');
insert into public.places (id, post_id, user_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin)
select ('79000000-000' || i || '-4111-8111-111111111111')::uuid, '78000000-0001-4111-8111-111111111111', :'A', i, n, '서울 성동구 ' || i, '양식', 37.5, 127, 'https://map.naver.com/a', 'https://map.kakao.com/a', o
from (values (1, '파스타집', 'ai'), (2, '카페집', 'ai'), (3, '우리집', 'user'), (4, '다른집', 'ai'), (5, '후보우리집', 'user')) t (i, n, o);

select pg_temp.login(:'A');
create function pg_temp.mkcourse(p_stops jsonb) returns uuid language sql as $$ select public.save_course('비밀 제목', '성수', '2026-12-05', 'walk', 4::smallint, p_stops) $$;
create function pg_temp.st(p_slot text, p_place int, p_name text, p_addr text default null) returns jsonb language sql as $$
  select jsonb_build_object('slot', p_slot, 'source', case when p_place is null then 'suggested' else 'saved' end,
    'place_id', case when p_place is not null then '79000000-000' || p_place || '-4111-8111-111111111111' end, 'place_name', p_name,
    'address', coalesce(p_addr, case when p_place is not null then '서울 성동구 ' || p_place end), 'category', '양식', 'lat', 37.5, 'lng', 127,
    'naver_map_url', 'https://map.naver.com/evil', 'kakao_map_url', 'https://map.kakao.com/evil', 'leg_distance_m', 120) $$;
select public.save_course('b', null, null, 'walk', null, jsonb_build_array(pg_temp.st('lunch', null, '남의 코스'))) is not null;
select pg_temp.mkcourse(jsonb_build_array(pg_temp.st('lunch', 1, '파스타집'), pg_temp.st('cafe', 2, '카페집'), pg_temp.st('dinner', null, '근처 가게'))) as c \gset
select pg_temp.mkcourse(jsonb_build_array(pg_temp.st('lunch', 3, '우리집'))) as chome \gset
select pg_temp.mkcourse(jsonb_build_array(pg_temp.st('lunch', 5, '후보우리집'))) as ccand \gset
select pg_temp.mkcourse(jsonb_build_array(pg_temp.st('lunch', 5, '후보우리집', '예전 집 주소'))) as ccand2 \gset
select pg_temp.mkcourse(jsonb_build_array(pg_temp.st('lunch', null, 'a' || chr(8238) || 'b'))) as cbad1 \gset
select pg_temp.mkcourse(jsonb_build_array(pg_temp.st('lunch', null, 'ok', 'http://evil'))) as cbad2 \gset
select pg_temp.mkcourse(jsonb_build_array(pg_temp.st('lunch', 4, '다른집'))) as cdel \gset
select pg_temp.login(:'B');
select public.save_course('b', null, null, 'walk', null, jsonb_build_array(pg_temp.st('lunch', null, '남의 코스'))) as cb \gset
select public.create_poll(:'A', gen_random_uuid(), '성수', null, null, '[{"place_id":"79000000-0001-4111-8111-111111111111"},{"place_id":"79000000-0002-4111-8111-111111111111"},{"place_id":"79000000-0005-4111-8111-111111111111"}]', array['79000000-0005-4111-8111-111111111111']::uuid[]) as p \gset
select :'p'::jsonb ->> 'token' as tok, :'p'::jsonb ->> 'id' as pid \gset
select pg_temp.ok(:'p'::jsonb ? 'course_id' and :'p'::jsonb -> 'course_id' = 'null'::jsonb, '만든 직후 코스 없음');

-- 권한
set role anon;
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), 'permission denied');
select pg_temp.expect('select public.poll_course_json(null)', 'permission denied');
set role service_role;
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), 'permission denied');
set role authenticated;
select pg_temp.expect('select public.poll_course_json(null)', 'permission denied');
select pg_temp.expect('select public.poll_place_mark(null)', 'permission denied');
select pg_temp.expect('select course_id from public.polls', 'permission denied');
-- 로그인하지 않음, 남의 투표(본인 코스), 남의 코스(본인 투표)
select pg_temp.login(null);
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), '로그인 필요');
select pg_temp.login(:'B');
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'cb'), 'NOT_FOUND');
select pg_temp.expect(format('select public.set_poll_course(%L, null)', :'pid'), 'NOT_FOUND');
select pg_temp.login(:'A');
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'cb'), 'NOT_FOUND');
select pg_temp.expect(format('select public.set_poll_course(%L, gen_random_uuid())', :'pid'), 'NOT_FOUND');
select pg_temp.expect(format('select public.set_poll_course(null, %L)', :'c'), 'NOT_FOUND');
-- 열린 투표, 정하지 않고 마감한 투표
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), 'BAD_REQUEST');
select public.close_poll(:'pid', null) is not null;
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), 'BAD_REQUEST');
select public.close_poll(:'pid', 0::smallint) is not null;
-- 내용
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', x), 'BAD_REQUEST') from unnest(array[:'cbad1', :'cbad2']) x;
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'chome'), 'CONFIRM_REQUIRED');
select pg_temp.expect(format('select public.set_poll_course(%L, %L, array[%L]::uuid[])', :'pid', :'chome', '79000000-0001-4111-8111-111111111111'), 'CONFIRM_REQUIRED');
select pg_temp.expect(format('select public.set_poll_course(%L, %L, null)', :'pid', :'chome'), 'CONFIRM_REQUIRED');
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'ccand2'), 'CONFIRM_REQUIRED');
select pg_temp.ok(public.my_polls() -> 0 -> 'course_id' = 'null'::jsonb, '거절하면 붙지 않음');
select pg_temp.ok(public.set_poll_course(:'pid', :'ccand') ->> 'course_id' = :'ccand', '후보로 이미 확인한 장소는 묻지 않음');
select pg_temp.ok(public.set_poll_course(:'pid', :'chome', array['79000000-0003-4111-8111-111111111111']::uuid[]) ->> 'course_id' = :'chome', '확인하면 붙임');
-- 거절해도 붙어 있던 코스는 그대로
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'cbad1'), 'BAD_REQUEST');
select pg_temp.ok(public.my_polls() -> 0 ->> 'course_id' = :'chome', '거절 뒤 그대로');
select pg_temp.ok(public.set_poll_course(:'pid', null) -> 'course_id' = 'null'::jsonb and public.set_poll_course(:'pid', null) is not null, '떼기는 여러 번');
select pg_temp.ok(public.set_poll_course(:'pid', :'c') ->> 'course_id' = :'c' and public.set_poll_course(:'pid', :'c') ->> 'course_id' = :'c', '붙이기는 여러 번');

-- 공개 값
reset role; set role service_role;
select public.poll_public_view(:'tok', null) as v \gset
select pg_temp.ok((select array_agg(k order by k) from jsonb_object_keys(:'v'::jsonb -> 'course') k) = array['date', 'stops', 'total_distance_m', 'transport'], '코스 값');
select pg_temp.ok((select array_agg(k order by k) from jsonb_object_keys(:'v'::jsonb #> '{course,stops,0}') k) = array['address', 'category', 'lat', 'leg_distance_m', 'lng', 'place_name', 'slot'], '칸 값');
select pg_temp.ok(:'v' !~ '(비밀|evil|place_id|source|7[789]000000|77777777)' and :'v' !~ :'c', '내부 값 없음');
select pg_temp.ok((select array_agg(s ->> 'slot' order by i) from jsonb_array_elements(:'v'::jsonb #> '{course,stops}') with ordinality t (s, i)) = array['lunch', 'cafe', 'dinner'], '순서');
reset role;
create function pg_temp.has_course(p_tok text) returns boolean language sql as $$ select public.poll_public_view(p_tok, null) -> 'course' <> 'null'::jsonb $$;
create function pg_temp.owner_course() returns text language sql as $$ select public.my_polls() -> 0 ->> 'course_id' $$;
-- 코스를 고치면 다음 조회에 반영. 안전하지 않은 값이 들어오면 전체를 숨긴다
update public.course_stops set place_name = '새 가게' where course_id = :'c' and slot = 'dinner';
select pg_temp.ok(public.poll_public_view(:'tok', null)::text ~ '새 가게', '코스 변경 반영');
update public.course_stops set address = 'x' || chr(8203) where course_id = :'c' and slot = 'dinner';
select pg_temp.ok(not pg_temp.has_course(:'tok') and pg_temp.owner_course() is null, '안전하지 않은 주소면 전체 숨김');
update public.course_stops set address = null, category = 'a://b' where course_id = :'c' and slot = 'dinner';
select pg_temp.ok(not pg_temp.has_course(:'tok'), '주소 형식이면 전체 숨김');
update public.course_stops set category = null where course_id = :'c' and slot = 'dinner';
select pg_temp.ok(pg_temp.has_course(:'tok') and pg_temp.owner_course() = :'c', '되돌리면 다시 보임');
-- 확인하지 않은 직접 추가 장소가 나중에 코스에 들어옴
update public.course_stops set place_id = '79000000-0003-4111-8111-111111111111' where course_id = :'c' and slot = 'dinner';
select pg_temp.ok(not pg_temp.has_course(:'tok'), '나중에 들어온 직접 추가 장소');
update public.course_stops set place_id = null where course_id = :'c' and slot = 'dinner';
-- 관리자가 숨긴 코스
update public.courses set hidden_at = now() where id = :'c';
select pg_temp.ok(not pg_temp.has_course(:'tok'), '숨긴 코스');
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), 'BAD_REQUEST');
update public.courses set hidden_at = null where id = :'c';
-- 종류만 고치면 그 칸의 종류만 빠진다 / 방문 기록은 영향 없음
update public.places set category = '비밀 종류', origin = 'user' where id = '79000000-0002-4111-8111-111111111111';
update public.places set visited_at = now() where id = '79000000-0002-4111-8111-111111111111';
select public.poll_public_view(:'tok', null) as v \gset
select pg_temp.ok(:'v'::jsonb #> '{course,stops,1,category}' = 'null'::jsonb and :'v'::jsonb #>> '{course,stops,0,category}' = '양식' and :'v' !~ '비밀', '종류를 고치면 그 칸만 비움');
-- 이름·주소를 고치면 숨기고, 다시 붙일 때 확인을 받는다
update public.places set address = '서울 새 집', origin = 'user' where id = '79000000-0002-4111-8111-111111111111';
select pg_temp.ok(not pg_temp.has_course(:'tok') and pg_temp.owner_course() is null, '장소를 고치면 숨김');
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), 'CONFIRM_REQUIRED');
select pg_temp.ok(public.set_poll_course(:'pid', :'c', array['79000000-0002-4111-8111-111111111111']::uuid[]) ->> 'course_id' = :'c', '확인하고 다시 붙임');
-- 저장 장소를 지운 코스
select public.set_poll_course(:'pid', :'cdel') is not null;
delete from public.places where id = '79000000-0004-4111-8111-111111111111';
select pg_temp.ok(not pg_temp.has_course(:'tok'), '칸의 장소를 지우면 숨김');
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'cdel'), 'BAD_REQUEST');
-- 정한 곳 바꾸기
select public.set_poll_course(:'pid', :'c', array['79000000-0002-4111-8111-111111111111']::uuid[]) is not null;
select pg_temp.ok(public.close_poll(:'pid', 0::smallint) ->> 'course_id' = :'c', '같은 곳으로 다시 정하면 그대로');
select pg_temp.ok(public.close_poll(:'pid', 2::smallint) -> 'course_id' = 'null'::jsonb, '정한 곳을 바꾸면 뗌');
select pg_temp.ok((select course_id is null and course_places is null from public.polls where id = :'pid'), '지문도 지움');
-- 숨김, 다시 열기
select public.set_poll_course(:'pid', :'ccand') is not null;
update public.polls set hidden_at = now() where id = :'pid';
select pg_temp.expect(format('select public.poll_public_view(%L, null)', :'tok'), 'NOT_FOUND');
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), 'BAD_REQUEST');
select pg_temp.ok(public.reopen_poll(:'pid') -> 'course_id' = 'null'::jsonb and not pg_temp.has_course(:'tok'), '다시 열면 뗌');
select public.set_poll_course(:'pid', :'ccand') is not null;
update public.polls set hidden_at = now() where id = :'pid';
select pg_temp.ok(public.set_poll_course(:'pid', null) -> 'course_id' = 'null'::jsonb, '숨긴 투표에서도 뗄 수 있음');
update public.polls set hidden_at = null where id = :'pid';
-- 정한 곳의 저장 장소를 지우면 뗀다
select public.set_poll_course(:'pid', :'chome', array['79000000-0003-4111-8111-111111111111']::uuid[]) is not null;
delete from public.places where id = '79000000-0005-4111-8111-111111111111';
select pg_temp.ok((select decided_position is null and course_id is null and course_places is null from public.polls where id = :'pid'), '정한 장소를 지우면 뗌');
-- 코스 삭제 (본인 직접 삭제, RLS)
select public.close_poll(:'pid', 0::smallint) is not null;
select public.set_poll_course(:'pid', :'chome', array['79000000-0003-4111-8111-111111111111']::uuid[]) is not null;
set role authenticated;
delete from public.courses where id = :'chome';
reset role;
select pg_temp.ok((select course_id is null and course_places is null from public.polls where id = :'pid') and not pg_temp.has_course(:'tok'), '코스를 지우면 null');
-- 만료
select public.set_poll_course(:'pid', :'c', array['79000000-0002-4111-8111-111111111111']::uuid[]) is not null;
update public.polls set purge_at = now() where id = :'pid';
select pg_temp.expect(format('select public.poll_public_view(%L, null)', :'tok'), 'NOT_FOUND');
select pg_temp.expect(format('select public.set_poll_course(%L, null)', :'pid'), 'NOT_FOUND');
update public.polls set purge_at = now() + interval '1 day' where id = :'pid';
-- 정지 회원
update auth.users set banned_until = now() + interval '1 day' where id = :'A';
select pg_temp.expect(format('select public.set_poll_course(%L, %L)', :'pid', :'c'), '로그인 필요');
update auth.users set banned_until = null where id = :'A';
-- 코스가 붙은 투표와 코스가 모두 있어도 탈퇴된다 (투표 여러 개가 코스 하나를 가리켜도)
select public.create_poll(:'A', gen_random_uuid(), '성수', null, null, '[{"place_id":"79000000-0001-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]') ->> 'id' as p2 \gset
select public.close_poll(:'p2', 1::smallint) is not null;
select public.set_poll_course(:'p2', :'c', array['79000000-0002-4111-8111-111111111111']::uuid[]) is not null;
-- 투표를 지워도 코스는 남는다
select public.delete_poll(:'p2');
select pg_temp.ok(exists (select 1 from public.courses where id = :'c'), '투표를 지워도 코스는 남음');
delete from auth.users where id in (:'A', :'B');
select pg_temp.ok(not exists (select 1 from public.polls) and not exists (select 1 from public.courses), '탈퇴');
select 'poll_course.sql OK' as result;
