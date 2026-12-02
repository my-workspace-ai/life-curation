-- 투표 마이그레이션 확인 (빈 postgres:16 + tests/db/supabase_stub.sql + 전체 마이그레이션 뒤 실행). 실패하면 예외로 끝난다.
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

insert into auth.users (id) values ('11111111-1111-4111-8111-111111111111'), ('22222222-2222-4222-8222-222222222222');
insert into public.posts (id, user_id, post_key, source_url, source_platform, caption) values
 ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111','youtube:a','https://youtu.be/a','youtube','비밀 캡션'),
 ('aaaaaaaa-2222-4222-8222-222222222222','22222222-2222-4222-8222-222222222222','youtube:b','https://youtu.be/b','youtube','남의 캡션');
insert into public.places (id, post_id, user_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin) values
 ('bbbbbbbb-0001-4111-8111-111111111111','aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',0,'파스타집','서울 성동구 1','양식',37.5,127,'https://map.naver.com/a','https://map.kakao.com/a','ai'),
 ('bbbbbbbb-0002-4111-8111-111111111111','aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',1,'우리집','서울 성동구 2',null,null,null,'https://map.naver.com/a','https://map.kakao.com/a','user'),
 ('bbbbbbbb-0003-4111-8111-111111111111','aaaaaaaa-2222-4222-8222-222222222222','22222222-2222-4222-8222-222222222222',0,'남의 집','서울',null,null,null,'https://map.naver.com/a','https://map.kakao.com/a','ai');

-- 익명·회원은 테이블과 공개 함수를 직접 쓰지 못한다
set role anon;
select pg_temp.expect('select * from public.polls', 'permission denied');
select pg_temp.expect('select * from public.poll_votes', 'permission denied');
select pg_temp.expect('select public.poll_public_view(''x'', null)', 'permission denied');
select pg_temp.expect('select public.poll_cast_vote(''x'', ''x'', ''x'', array[0]::smallint[])', 'permission denied');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[]'')', 'permission denied');
select pg_temp.expect('select public.my_polls()', 'permission denied');
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', false);
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
select pg_temp.expect('select * from public.polls', 'permission denied');
select pg_temp.expect('select * from public.poll_options', 'permission denied');
select pg_temp.expect('select * from public.poll_voters', 'permission denied');
select pg_temp.expect('select * from public.poll_reports', 'permission denied');
select pg_temp.expect('select public.poll_public_view(''x'', null)', 'permission denied');
select pg_temp.expect('select public.poll_owner_json(null)', 'permission denied');
select pg_temp.expect('select public.poll_options_json(gen_random_uuid(), true, true)', 'permission denied');
select pg_temp.expect('select public.purge_expired_polls()', 'permission denied');

-- 만들기 검증
\set kk '{"place_name":"카페","address":"서울 성동구 3","category":"카페","lat":37.5,"lng":127}'
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''http://x'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''성수'', null, ''hotel'', ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''성수'', ''2020-01-01'', null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"하 나","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_name":"https://a.b","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'check');
select pg_temp.expect('select public.create_poll(''성수'' || chr(8238), null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''성수'', null, null, jsonb_build_array(jsonb_build_object(''place_name'', ''a'' || chr(8238), ''lat'', 1, ''lng'', 1), jsonb_build_object(''place_name'', ''b'', ''lat'', 1, ''lng'', 1)))', 'check');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_id":"bbbbbbbb-0002-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]'', array[''bbbbbbbb-0001-4111-8111-111111111111'']::uuid[])', 'CONFIRM_REQUIRED');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_name":"x"},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''{"a":1}'')', 'BAD_REQUEST');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_id":"bbbbbbbb-0003-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]'')', 'NOT_FOUND');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_id":"bbbbbbbb-0002-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]'')', 'CONFIRM_REQUIRED');
select public.create_poll('성수', (now() at time zone 'Asia/Seoul')::date, 'meal', '[{"place_id":"bbbbbbbb-0001-4111-8111-111111111111"},{"place_id":"bbbbbbbb-0002-4111-8111-111111111111"},{"place_name":"카페","address":"서울","category":"카페","lat":37.5,"lng":127}]', array['bbbbbbbb-0002-4111-8111-111111111111']::uuid[]) as p \gset
select :'p'::jsonb ->> 'token' as tok, :'p'::jsonb ->> 'id' as pid \gset
select pg_temp.ok(:'tok' ~ '^[0-9a-f]{32}$', 'token 모양');

-- 공개 조회: 만든 사람·저장 장소 id·캡션이 없다
reset role; set role service_role;
select public.poll_public_view(:'tok', repeat('a', 32)) as v \gset
select pg_temp.ok(:'v' !~ '(place_id|user_id|bbbbbbbb|11111111|비밀|youtu|map\.naver)', '공개 조회에 내부 값 없음');
select pg_temp.ok((:'v'::jsonb -> 'options' -> 0 -> 'votes') = 'null'::jsonb and (:'v'::jsonb -> 'voters') = 'null'::jsonb, '투표 전 득표 숨김');
select pg_temp.expect('select public.poll_public_view(repeat(''0'',32), null)', 'NOT_FOUND');
select pg_temp.expect('select * from public.polls', 'permission denied');
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[]'')', 'permission denied');
-- 투표·고쳐 투표
select public.poll_cast_vote(:'tok', repeat('a', 32), repeat('1', 32), array[0,2,2]::smallint[]) as v \gset
select pg_temp.ok((:'v'::jsonb ->> 'voters') = '1' and (:'v'::jsonb -> 'my_votes') = '[0,2]'::jsonb, '첫 투표');
select public.poll_cast_vote(:'tok', repeat('a', 32), repeat('1', 32), array[1]::smallint[]) as v \gset
select pg_temp.ok((:'v'::jsonb ->> 'voters') = '1' and (:'v'::jsonb -> 'my_votes') = '[1]'::jsonb and (:'v'::jsonb -> 'options' -> 0 ->> 'votes') = '0', '바꿔 투표');
select pg_temp.expect(format('select public.poll_cast_vote(%L, repeat(''b'',32), repeat(''1'',32), array[4]::smallint[])', :'tok'), 'BAD_REQUEST');
select pg_temp.expect(format('select public.poll_cast_vote(%L, repeat(''b'',32), repeat(''1'',32), array[]::smallint[])', :'tok'), 'BAD_REQUEST');
select pg_temp.expect(format('select public.poll_cast_vote(%L, ''1.2.3.4'', repeat(''1'',32), array[0]::smallint[])', :'tok'), 'BAD_REQUEST');
-- 도배: 같은 IP 20명, 전체 100명
do $$ declare t text := (select set_config('poll.t', '', false)); begin end $$;
select public.poll_cast_vote(:'tok', md5('x' || i), repeat('1', 32), array[0]::smallint[]) is not null from generate_series(1, 19) i;
select pg_temp.expect(format('select public.poll_cast_vote(%L, md5(''x20''), repeat(''1'',32), array[0]::smallint[])', :'tok'), 'LIMIT_EXCEEDED');
select public.poll_cast_vote(:'tok', md5('x1'), repeat('1', 32), array[1]::smallint[]) is not null; -- 이미 투표한 사람은 바꿀 수 있다
select public.poll_cast_vote(:'tok', md5('y' || i), md5('ip' || i), array[0]::smallint[]) is not null from generate_series(1, 80) i;
select pg_temp.expect(format('select public.poll_cast_vote(%L, md5(''z''), md5(''z''), array[0]::smallint[])', :'tok'), 'LIMIT_EXCEEDED');

-- 남의 투표는 마감·삭제하지 못한다
reset role; set role authenticated;
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', false);
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
select pg_temp.expect(format('select public.close_poll(%L, null)', :'pid'), 'NOT_FOUND');
select pg_temp.expect(format('select public.delete_poll(%L)', :'pid'), 'NOT_FOUND');
select pg_temp.ok(public.my_polls() = '[]'::jsonb, '남의 목록은 비어 있음');
-- 하루 10개
select public.create_poll('성수', null, null, '[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]') is not null from generate_series(1, 10);
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'LIMIT_EXCEEDED');
select public.my_polls() -> 0 ->> 'token' as tok2 \gset
-- 지우고 다시 만들어도 하루 횟수는 줄지 않는다
select public.delete_poll((public.my_polls() -> 9 ->> 'id')::uuid);
select pg_temp.expect('select public.create_poll(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'LIMIT_EXCEEDED');

-- 마감
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', false);
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
select pg_temp.expect(format('select public.close_poll(%L, 4::smallint)', :'pid'), 'BAD_REQUEST');
select pg_temp.ok(public.close_poll(:'pid', 2::smallint) ->> 'closed' = 'true', '마감');
select pg_temp.ok(public.close_poll(:'pid', 1::smallint) ->> 'decided' = '1', '정해진 곳 바꾸기');
reset role; set role service_role;
select pg_temp.expect(format('select public.poll_cast_vote(%L, repeat(''a'',32), repeat(''1'',32), array[0]::smallint[])', :'tok'), 'CLOSED');
select pg_temp.ok((public.poll_public_view(:'tok', null) ->> 'voters') = '100', '마감 뒤 결과 공개');
-- 7일 뒤 자동 마감, 14일 뒤 없음 + 삭제
reset role;
update public.polls set closes_at = now() - interval '1 second' where token = :'tok2';
set role service_role;
select pg_temp.expect(format('select public.poll_cast_vote(%L, repeat(''a'',32), repeat(''1'',32), array[0]::smallint[])', :'tok2'), 'CLOSED');
reset role;
update public.polls set purge_at = now() - interval '1 second' where token = :'tok';
set role service_role;
select pg_temp.expect(format('select public.poll_public_view(%L, null)', :'tok'), 'NOT_FOUND');
select public.purge_expired_polls();
select pg_temp.ok((public.poll_public_view(:'tok2', null) ->> 'closed') = 'true', '만료되지 않은 투표는 남는다');
reset role;
select pg_temp.ok(not exists (select 1 from public.polls where token = :'tok') and not exists (select 1 from public.poll_votes where poll_id = :'pid'), '만료 삭제 cascade');
-- 신고: 같은 IP는 한 번, 서로 다른 IP 3곳이면 숨김
set role service_role;
select public.poll_report(:'tok2', md5('r' || i), md5('same'), 'spam') from generate_series(1, 5) i;
select pg_temp.ok(public.poll_public_view(:'tok2', null) is not null, '같은 IP 신고로는 숨기지 않음');
select public.poll_report(:'tok2', md5('q' || i), md5('ip' || i), 'privacy') from generate_series(1, 2) i;
select pg_temp.expect(format('select public.poll_public_view(%L, null)', :'tok2'), 'NOT_FOUND');
-- 회원 탈퇴 cascade
reset role;
delete from auth.users where id = '22222222-2222-4222-8222-222222222222';
select pg_temp.ok(not exists (select 1 from public.polls), '회원 삭제 cascade');
select 'polls.sql OK' as result;
