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
insert into auth.users (id, is_anonymous, banned_until, deleted_at) values ('33333333-3333-4333-8333-333333333331', true, null, null), ('33333333-3333-4333-8333-333333333332', false, now() + interval '1 day', null), ('33333333-3333-4333-8333-333333333333', false, null, now());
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
select pg_temp.expect('select public.create_poll(null, null, ''성수'', null, null, ''[]'')', 'permission denied');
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

select pg_temp.expect('select public.create_poll(''11111111-1111-4111-8111-111111111111'', gen_random_uuid(), ''성수'', null, null, ''[]'')', 'permission denied');
select pg_temp.expect('select public.poll_forget_place()', 'permission denied');

-- 만들기는 Edge Function(service_role)만 한다
reset role; set role service_role;
create or replace function pg_temp.mk(p_region text, p_date date, p_kind text, p_options jsonb, p_confirmed uuid[] default '{}', p_uid uuid default '11111111-1111-4111-8111-111111111111') returns jsonb language sql as $$
  select public.create_poll(p_uid, gen_random_uuid(), p_region, p_date, p_kind, p_options, p_confirmed) $$;
-- 익명·정지·탈퇴·없는 회원
select pg_temp.expect(format('select pg_temp.mk(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'', ''{}'', %L)', u), 'AUTH_REQUIRED')
  from unnest(array['33333333-3333-4333-8333-333333333331','33333333-3333-4333-8333-333333333332','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444', null]) u;
-- 보이지 않는 글자·과한 결합 문자
select pg_temp.expect(format('select pg_temp.mk(''성수'', null, null, jsonb_build_array(jsonb_build_object(''place_name'', ''가'' || chr(%s) || ''나'', ''lat'', 1, ''lng'', 1), jsonb_build_object(''place_name'', ''b'', ''lat'', 1, ''lng'', 1)))', c), 'check')
  from unnest(array[12644, 173, 8232, 8233, 1564, 10240, 917569, 4447, 65440, 8203, 133, 65279, 12288, 160]) c;
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, jsonb_build_array(jsonb_build_object(''place_name'', ''가'' || repeat(chr(769), 3), ''lat'', 1, ''lng'', 1), jsonb_build_object(''place_name'', ''b'', ''lat'', 1, ''lng'', 1)))', 'check');
select pg_temp.ok(not (has_function_privilege('service_role', 'public.poll_text_is_unsafe(text)', 'execute')), '내부 함수 닫힘');
reset role;
select pg_temp.ok(not public.poll_text_is_unsafe('Café ☕️ 을지로3가·2호점 (본점)') and public.poll_clean_text('가' || chr(12644) || '나') = '가 나' and public.poll_clean_text(chr(10240)) is null
  and not public.poll_text_is_unsafe(public.poll_clean_text('가' || repeat(chr(769), 9))), '글자 정리');
set role service_role;

-- 만들기 검증
\set kk '{"place_name":"카페","address":"서울 성동구 3","category":"카페","lat":37.5,"lng":127}'
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''http://x'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''성수'', null, ''hotel'', ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''성수'', ''2020-01-01'', null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"하 나","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_name":"https://a.b","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'check');
select pg_temp.expect('select pg_temp.mk(''성수'' || chr(8238), null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, jsonb_build_array(jsonb_build_object(''place_name'', ''a'' || chr(8238), ''lat'', 1, ''lng'', 1), jsonb_build_object(''place_name'', ''b'', ''lat'', 1, ''lng'', 1)))', 'check');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_id":"bbbbbbbb-0002-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]'', array[''bbbbbbbb-0001-4111-8111-111111111111'']::uuid[])', 'CONFIRM_REQUIRED');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_name":"x"},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''{"a":1}'')', 'BAD_REQUEST');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_id":"bbbbbbbb-0003-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]'')', 'NOT_FOUND');
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_id":"bbbbbbbb-0002-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]'')', 'CONFIRM_REQUIRED');
select pg_temp.mk('성수', (now() at time zone 'Asia/Seoul')::date, 'meal', '[{"place_id":"bbbbbbbb-0001-4111-8111-111111111111"},{"place_id":"bbbbbbbb-0002-4111-8111-111111111111"},{"place_name":"카페","address":"서울","category":"카페","lat":37.5,"lng":127}]', array['bbbbbbbb-0002-4111-8111-111111111111']::uuid[]) as p \gset
select :'p'::jsonb ->> 'token' as tok, :'p'::jsonb ->> 'id' as pid \gset
select pg_temp.ok(:'tok' ~ '^[0-9a-f]{32}$', 'token 모양');
-- 마감은 약속일이 끝나는 한국 자정과 7일 중 이른 쪽
select pg_temp.ok((:'p'::jsonb ->> 'closes_at')::timestamptz = ((now() at time zone 'Asia/Seoul')::date + 1)::timestamp at time zone 'Asia/Seoul', '오늘 약속은 오늘 끝나면 마감');
-- NFD 지역도 받는다
select pg_temp.ok(pg_temp.mk(normalize('성수', NFD), (now() at time zone 'Asia/Seoul')::date + 30, null, '[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]') ->> 'region' = '성수', 'NFD 지역');
-- 같은 요청은 투표 하나
select public.create_poll('11111111-1111-4111-8111-111111111111', 'dddddddd-1111-4111-8111-111111111111', '성수', null, null, '[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]') ->> 'id' as i1 \gset
select public.create_poll('11111111-1111-4111-8111-111111111111', 'dddddddd-1111-4111-8111-111111111111', '성수', null, null, '[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]') ->> 'id' as i2 \gset
select pg_temp.ok(:'i1' = :'i2', '멱등');
select pg_temp.expect('select public.create_poll(''11111111-1111-4111-8111-111111111111'', null, ''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'')', 'BAD_REQUEST');

-- 공개 조회: 만든 사람·저장 장소 id·캡션이 없다
reset role; set role service_role;
select public.poll_public_view(:'tok', repeat('a', 32)) as v \gset
select pg_temp.ok(:'v' !~ '(place_id|user_id|bbbbbbbb|11111111|비밀|youtu|map\.naver)', '공개 조회에 내부 값 없음');
select pg_temp.ok((:'v'::jsonb -> 'options' -> 0 -> 'votes') = 'null'::jsonb and (:'v'::jsonb -> 'voters') = 'null'::jsonb, '투표 전 득표 숨김');
select pg_temp.expect('select public.poll_public_view(repeat(''0'',32), null)', 'NOT_FOUND');
select pg_temp.expect('select * from public.polls', 'permission denied');
-- 투표·고쳐 투표
select public.poll_cast_vote(:'tok', repeat('a', 32), repeat('1', 32), array[0,2,2]::smallint[]) as v \gset
select pg_temp.ok((:'v'::jsonb ->> 'voters') = '1' and (:'v'::jsonb -> 'my_votes') = '[0,2]'::jsonb, '첫 투표');
select public.poll_cast_vote(:'tok', repeat('a', 32), repeat('1', 32), array[1]::smallint[]) as v \gset
select pg_temp.ok((:'v'::jsonb ->> 'voters') = '1' and (:'v'::jsonb -> 'my_votes') = '[1]'::jsonb and (:'v'::jsonb -> 'options' -> 0 ->> 'votes') = '0', '바꿔 투표');
select pg_temp.expect(format('select public.poll_cast_vote(%L, repeat(''b'',32), repeat(''1'',32), array[4]::smallint[])', :'tok'), 'BAD_REQUEST');
select pg_temp.expect(format('select public.poll_cast_vote(%L, repeat(''b'',32), repeat(''1'',32), array[]::smallint[])', :'tok'), 'BAD_REQUEST');
select pg_temp.expect(format('select public.poll_cast_vote(%L, ''1.2.3.4'', repeat(''1'',32), array[0]::smallint[])', :'tok'), 'BAD_REQUEST');
-- 도배: 같은 IP 8명, 전체 100명
do $$ declare t text := (select set_config('poll.t', '', false)); begin end $$;
select public.poll_cast_vote(:'tok', md5('x' || i), repeat('1', 32), array[0]::smallint[]) is not null from generate_series(1, 7) i;
select pg_temp.expect(format('select public.poll_cast_vote(%L, md5(''x8''), repeat(''1'',32), array[0]::smallint[])', :'tok'), 'LIMIT_EXCEEDED');
select public.poll_cast_vote(:'tok', md5('x1'), repeat('1', 32), array[1]::smallint[]) is not null; -- 이미 투표한 사람은 바꿀 수 있다
select public.poll_cast_vote(:'tok', md5('y' || i), md5('ip' || i), array[0]::smallint[]) is not null from generate_series(1, 92) i;
select pg_temp.expect(format('select public.poll_cast_vote(%L, md5(''z''), md5(''z''), array[0]::smallint[])', :'tok'), 'LIMIT_EXCEEDED');

-- 남의 투표는 마감·삭제하지 못한다
reset role; set role authenticated;
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', false);
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
select pg_temp.expect(format('select public.close_poll(%L, null)', :'pid'), 'NOT_FOUND');
select pg_temp.expect(format('select public.delete_poll(%L)', :'pid'), 'NOT_FOUND');
select pg_temp.ok(public.my_polls() = '[]'::jsonb, '남의 목록은 비어 있음');
-- 하루 10개
reset role; set role service_role;
select pg_temp.mk('성수', null, null, '[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]', '{}', '22222222-2222-4222-8222-222222222222') is not null from generate_series(1, 10);
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'', ''{}'', ''22222222-2222-4222-8222-222222222222'')', 'LIMIT_EXCEEDED');
reset role; set role authenticated;
select public.my_polls() -> 0 ->> 'token' as tok2 \gset
-- 지우고 다시 만들어도 하루 횟수는 줄지 않는다
select public.delete_poll((public.my_polls() -> 9 ->> 'id')::uuid);
reset role; set role service_role;
select pg_temp.expect('select pg_temp.mk(''성수'', null, null, ''[{"place_name":"하나","lat":1,"lng":1},{"place_name":"둘","lat":1,"lng":1}]'', ''{}'', ''22222222-2222-4222-8222-222222222222'')', 'LIMIT_EXCEEDED');
reset role; set role authenticated;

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
-- 신고: 투표한 브라우저만 센다
reset role;
update public.polls set closes_at = now() + interval '1 day' where token = :'tok2';
select id as pid2 from public.polls where token = :'tok2' \gset
set role service_role;
select pg_temp.ok(not public.poll_report(:'tok2', md5('n' || i), md5('nip' || i), 'privacy'), '투표 안 한 신고') from generate_series(1, 6) i;
select pg_temp.ok(public.poll_public_view(:'tok2', null) is not null, '투표하지 않은 브라우저의 신고로는 닫지 않음');
select public.poll_cast_vote(:'tok2', md5('r' || i), md5('rip' || ((i + 1) / 2)), array[0]::smallint[]) is not null from generate_series(1, 6) i;
select public.poll_report(:'tok2', md5('r' || i), md5('rip1'), 'spam') from generate_series(1, 2) i;
select public.poll_report(:'tok2', md5('r3'), md5('rip2'), 'other');
select pg_temp.ok(public.poll_public_view(:'tok2', null) is not null, 'IP 2곳으로는 닫지 않음');
select public.poll_report(:'tok2', md5('r5'), md5('rip3'), 'spam');
select pg_temp.expect(format('select public.poll_public_view(%L, null)', :'tok2'), 'NOT_FOUND');
-- 만든 사람만 한 번 다시 연다
reset role; set role authenticated;
select pg_temp.expect(format('select public.reopen_poll(%L)', :'pid2'), 'NOT_FOUND');
select pg_temp.expect(format('select public.reset_poll_votes(%L)', :'pid2'), 'NOT_FOUND');
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', false);
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
select pg_temp.ok((public.reopen_poll(:'pid2') ->> 'hidden') = 'false', '다시 열기');
select pg_temp.ok((public.reopen_poll(:'pid2') ->> 'can_reopen') = 'false', '열린 투표는 그대로');
reset role; set role service_role;
select public.poll_report(:'tok2', md5('r1'), md5('rip1'), 'privacy');
select pg_temp.ok(public.poll_public_view(:'tok2', null) is not null, '다시 연 뒤에는 한 사람이 닫지 못함');
select public.poll_report(:'tok2', md5('r3'), md5('rip2'), 'privacy');
select public.poll_report(:'tok2', md5('r5'), md5('rip3'), 'privacy');
select pg_temp.expect(format('select public.poll_public_view(%L, null)', :'tok2'), 'NOT_FOUND');
reset role; set role authenticated;
select pg_temp.expect(format('select public.reopen_poll(%L)', :'pid2'), 'LIMIT_EXCEEDED');
-- 개인정보 신고는 투표한 브라우저 한 곳이면 닫고, 초기화하면 다시 투표할 수 있다
select public.my_polls() -> 1 ->> 'id' as pid3, public.my_polls() -> 1 ->> 'token' as tok3 \gset
reset role; set role service_role;
select public.poll_cast_vote(:'tok3', md5('v' || i), md5('vip'), array[0]::smallint[]) is not null from generate_series(1, 8) i;
select pg_temp.expect(format('select public.poll_cast_vote(%L, md5(''v9''), md5(''vip''), array[0]::smallint[])', :'tok3'), 'LIMIT_EXCEEDED');
reset role; set role authenticated;
select pg_temp.ok((public.reset_poll_votes(:'pid3') ->> 'voters') = '0', '투표 초기화');
reset role; set role service_role;
select pg_temp.ok((public.poll_cast_vote(:'tok3', md5('v9'), md5('vip'), array[0]::smallint[]) ->> 'voters') = '1', '초기화 뒤 투표');
select public.poll_report(:'tok3', md5('v9'), md5('vip'), 'privacy');
select pg_temp.expect(format('select public.poll_public_view(%L, null)', :'tok3'), 'NOT_FOUND');

-- 저장 장소를 고치거나 지우면 후보 사본이 사라진다
reset role;
insert into public.places (id, post_id, user_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin)
select ('bbbbbbbb-100' || i || '-4111-8111-111111111111')::uuid, 'aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 5 + i, '비밀집' || i, '서울 성동구 비밀길 ' || i, null, 37.5, 127, 'https://map.naver.com/a', 'https://map.kakao.com/a', 'ai' from generate_series(1, 3) i;
set role service_role;
select pg_temp.mk('성수', null, null, '[{"place_id":"bbbbbbbb-1001-4111-8111-111111111111"},{"place_id":"bbbbbbbb-1002-4111-8111-111111111111"},{"place_id":"bbbbbbbb-1003-4111-8111-111111111111"}]') as q \gset
select :'q'::jsonb ->> 'token' as tokq, :'q'::jsonb ->> 'id' as pidq \gset
select public.poll_cast_vote(:'tokq', md5('a'), md5('a'), array[0]::smallint[]) is not null;
select public.poll_cast_vote(:'tokq', md5('b'), md5('b'), array[0,1]::smallint[]) is not null;
reset role;
update public.places set mood = '조용함', visited_at = now() where id = 'bbbbbbbb-1001-4111-8111-111111111111';
select pg_temp.ok((select count(*) from public.poll_options where poll_id = :'pidq') = 3, '이름·주소가 그대로면 남는다');
update public.places set address = '서울 성동구 고친길' where id = 'bbbbbbbb-1001-4111-8111-111111111111';
set role service_role;
select public.poll_public_view(:'tokq', md5('b')) as v \gset
select pg_temp.ok(:'v' !~ '(비밀집1|비밀길 1|고친길)' and (:'v'::jsonb ->> 'removed') = '1' and (:'v'::jsonb ->> 'closed') = 'false' and (:'v'::jsonb -> 'my_votes') = '[1]'::jsonb and (:'v'::jsonb ->> 'voters') = '1', '고친 후보는 빠지고 투표는 계속');
reset role; set role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', false);
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
select pg_temp.ok(public.close_poll(:'pidq', 1::smallint) ->> 'decided' = '1', '정하기');
delete from public.places where id = 'bbbbbbbb-1002-4111-8111-111111111111';
select pg_temp.ok((select p -> 'decided' = 'null'::jsonb and p ->> 'closed' = 'true' and p ->> 'removed' = '2' and p::text !~ '비밀집2' from jsonb_array_elements(public.my_polls()) p where p ->> 'id' = :'pidq'), '정한 곳을 지우면 정한 값도 지운다');
delete from public.posts where id = 'aaaaaaaa-1111-4111-8111-111111111111';
reset role;
select pg_temp.ok(not exists (select 1 from public.polls where id = :'pidq'), '게시물을 지워 후보가 없으면 투표도 지운다');
select pg_temp.ok(not exists (select 1 from public.poll_options where place_name like '비밀집%' or place_name in ('파스타집', '우리집')), '사본이 남지 않는다');
-- 2곳 중 1곳이 사라지면 마감한다
insert into public.posts (id, user_id, post_key, source_url, source_platform, caption) values ('aaaaaaaa-3333-4111-8111-111111111111','11111111-1111-4111-8111-111111111111','youtube:c','https://youtu.be/c','youtube','x');
insert into public.places (id, post_id, user_id, position, place_name, naver_map_url, kakao_map_url, origin) values ('bbbbbbbb-2001-4111-8111-111111111111','aaaaaaaa-3333-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',0,'셋','https://map.naver.com/a','https://map.kakao.com/a','ai');
set role service_role;
select pg_temp.mk('성수', null, null, '[{"place_id":"bbbbbbbb-2001-4111-8111-111111111111"},{"place_name":"둘","lat":1,"lng":1}]') ->> 'id' as pidr \gset
reset role;
update public.places set place_name = '넷' where id = 'bbbbbbbb-2001-4111-8111-111111111111';
select pg_temp.ok((select closed_at is not null and removed_count = 1 from public.polls where id = :'pidr'), '후보가 한 곳 남으면 마감');
-- 회원 탈퇴 cascade
reset role;
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
delete from auth.users where id = '22222222-2222-4222-8222-222222222222';
select pg_temp.ok(not exists (select 1 from public.polls), '회원 삭제 cascade');
select 'polls.sql OK' as result;
