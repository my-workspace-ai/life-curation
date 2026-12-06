-- 네이버 지도 리스트 가져오기 마이그레이션(20261206010000) 확인. run.sh 가 빈 DB에 전체 마이그레이션을 적용한 뒤 실행한다.
-- 끝나면 되돌리므로 같은 DB에서 다른 테스트를 이어서 실행할 수 있다. 실패하면 예외로 끝난다.
\set ON_ERROR_STOP on
begin;
create function pg_temp.expect(p_sql text, p_want text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECT_FAIL: % 가 성공함 (기대 %)', p_sql, p_want;
exception when others then
  if sqlerrm like 'EXPECT_FAIL%' then raise; end if;
  if sqlerrm not like '%' || p_want || '%' and sqlstate <> p_want then raise exception 'EXPECT_FAIL: % → % % (기대 %)', p_sql, sqlstate, sqlerrm, p_want; end if;
end $$;
create function pg_temp.ok(p boolean, p_name text) returns void language plpgsql as $$
begin if p is not true then raise exception 'EXPECT_FAIL: %', p_name; end if; end $$;
create function pg_temp.login(u text) returns void language sql as $$ select set_config('request.jwt.claim.sub', u, true) $$;
-- 장소 하나 (만든 값. 실제 리스트 데이터가 아니다)
create function pg_temp.pl(sid text, name text, lat double precision, lng double precision, addr text default '서울 성동구 성수이로 1')
returns jsonb language sql as $$
  select jsonb_build_object('sid', sid, 'place_name', name, 'address', addr, 'category', '음식점', 'lat', lat, 'lng', lng,
                            'kakao_map_url', 'https://map.kakao.com/link/map/' || sid)
$$;
-- n곳 (sid = 시작 + i, 이름 = 접두사 + i, 좌표는 서로 100m 넘게 떨어지게)
create function pg_temp.pls(p_from int, n int, pre text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(pg_temp.pl((p_from + i)::text, pre || i, 37.0 + i * 0.002, 127.0) order by i), '[]') from generate_series(0, n - 1) i
$$;
create function pg_temp.imp(p_share text, p_places jsonb, p_name text default '공개 - 맛집') returns jsonb language sql as $$
  select public.import_naver_list(p_share, p_name, 'https://map.naver.com/p/favorite/myPlace/folder/' || p_share, p_places)
$$;

\set A '00000000-0000-0000-0000-0000000000a1'
\set B '00000000-0000-0000-0000-0000000000b1'
\set L1 '0123456789abcdef0123456789abcdef'
\set L2 'fedcba9876543210fedcba9876543210'
\set L3 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
insert into auth.users (id) values (:'A'), (:'B');

-- 권한: anon은 실행 못 함, authenticated는 직접 INSERT 못 함, 증거 기록은 service_role만
set local role anon;
select pg_temp.expect(format('select pg_temp.imp(%L, ''[]'')', :'L1'), 'permission denied');
reset role;
select pg_temp.login(:'A');
set local role authenticated;
select pg_temp.expect('insert into public.posts (user_id, post_key, source_url, source_platform, caption) values (auth.uid(), ''naver_list:' || :'L1' || ''', ''https://x'', ''naver_list'', ''x'')', 'permission denied');
select pg_temp.expect(format('select public.naver_list_evidence(%L, ''[]'')', :'L1'), 'permission denied');
reset role;
select pg_temp.login('');
set local role authenticated;
select pg_temp.expect(format('select pg_temp.imp(%L, ''[]'')', :'L1'), '42501');
reset role;

-- 입력 검증 (하나라도 틀리면 아무것도 저장하지 않는다)
select pg_temp.login(:'A');
set local role authenticated;
select pg_temp.expect('select pg_temp.imp(''ABC'', ''[]'')', '22023');
select pg_temp.expect(format('select public.import_naver_list(%L, ''x'', ''https://map.naver.com/v5/favorite/myPlace/folder/'' || %L, ''[]'')', :'L1', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, ''[]'', ''  '')', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, ''[]'', repeat(''가'', 101))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, pg_temp.pls(1, 301, ''n''))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(''12a'', ''x'', 37.5, 127)))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(''1'', repeat(''가'', 201), 37.5, 127)))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(''1'', ''x'', 35.0, 140.0)))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(''1'', ''x'', 37.5, 127) || ''{"kakao_map_url": "https://evil.example/"}''))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(''1'', ''x'', 37.5, 127) || ''{"lat": "37.5"}''))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(''1'', ''x'', 37.5, 127, repeat(''가'', 301))))', :'L1'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(''1'', ''ok'', 37.5, 127), pg_temp.pl(''2'', '''', 37.5, 127)))', :'L1'), '22023');
reset role;
select pg_temp.ok((select count(*) = 0 from public.posts where user_id = :'A'), '검증 실패면 저장 없음');

-- 처음 가져오기: 게시물 하나 + 장소 (origin naver, 네이버 장소 링크)
select pg_temp.login(:'A');
set local role authenticated;
create temp table r1 on commit drop as select pg_temp.imp(:'L1', jsonb_build_array(
  pg_temp.pl('101', '성수 국밥', 37.5445, 127.0557),
  pg_temp.pl('102', '뚝섬 카페', 37.5470, 127.0470, null),
  pg_temp.pl('101', '성수 국밥 중복', 37.5445, 127.0557))) as r;
reset role;
select pg_temp.ok((select (r ->> 'added')::int = 2 and (r ->> 'already_saved')::int = 1 and (r ->> 'truncated')::int = 0 from r1), '처음: 2곳, 입력 안 중복 1');
select pg_temp.ok((select source_platform = 'naver_list' and post_key = 'naver_list:' || :'L1' and caption = '공개 - 맛집'
                          and source_url = 'https://map.naver.com/p/favorite/myPlace/folder/' || :'L1' and thumbnail_path is null
                     from public.posts where id = (select (r ->> 'post_id')::uuid from r1)), '게시물 값');
select pg_temp.ok((select bool_and(origin = 'naver' and recommended_menu = '[]'::jsonb and mood is null and naver_map_url = 'https://map.naver.com/p/entry/place/' || naver_place_id)
                     and array_agg(position order by position) = '{0,1}' and count(*) filter (where address is null) = 1
                     from public.places where user_id = :'A'), '장소 값');

-- 다시 가져오기: 같은 게시물에 새 곳만, position 이어 붙이기
select pg_temp.login(:'A');
set local role authenticated;
create temp table r2 on commit drop as select pg_temp.imp(:'L1', jsonb_build_array(
  pg_temp.pl('101', '성수 국밥', 37.5445, 127.0557),
  pg_temp.pl('103', '서울숲 공원', 37.5444, 127.0374),
  pg_temp.pl('104', '연무장 파스타', 37.5430, 127.0560)), '이름 바뀜') as r;
reset role;
select pg_temp.ok((select (r ->> 'added')::int = 2 and (r ->> 'already_saved')::int = 1 and (r ->> 'post_id') = (select r ->> 'post_id' from r1) from r2), '다시: 새 곳만 같은 게시물에');
select pg_temp.ok((select array_agg(position order by position) = '{0,1,2,3}' from public.places where user_id = :'A'), 'position 이어 붙이기');
select pg_temp.ok((select count(*) = 1 from public.posts where user_id = :'A'), '게시물 하나');

-- 이름 + 100m: 일반 저장과 같은 곳이면 건너뛴다 (이름 정규화: 대소문자·공백·기호)
insert into public.posts (id, user_id, post_key, source_url, source_platform, caption)
values ('00000000-0000-0000-0000-0000000000f1', :'A', 'youtube:x1', 'https://youtu.be/x1', 'youtube', 'c');
insert into public.places (post_id, user_id, position, place_name, lat, lng, naver_map_url, kakao_map_url)
values ('00000000-0000-0000-0000-0000000000f1', :'A', 0, 'Cafe-Onion 성수', 37.5420, 127.0500, 'https://map.naver.com/x', 'https://map.kakao.com/x');
select pg_temp.login(:'A');
set local role authenticated;
create temp table r3 on commit drop as select pg_temp.imp(:'L2', jsonb_build_array(
  pg_temp.pl('201', 'cafe onion 성수', 37.5425, 127.0502),     -- 약 57m, 같은 곳
  pg_temp.pl('202', 'CAFE ONION 성수', 37.5520, 127.0500),     -- 약 1.1km, 다른 곳
  pg_temp.pl('102', '뚝섬 카페', 37.5470, 127.0470),           -- 다른 리스트에서 가져온 sid
  pg_temp.pl('203', '!!!', 37.5600, 127.0600),                 -- 이름 키가 비면 이름으로 비교하지 않는다
  pg_temp.pl('204', '???', 37.5600, 127.0600))) as r;
reset role;
select pg_temp.ok((select (r ->> 'added')::int = 3 and (r ->> 'already_saved')::int = 2 from r3), '이름 + 100m, 다른 리스트의 같은 sid');
select pg_temp.ok((select count(*) = 2 from public.posts where user_id = :'A' and source_platform = 'naver_list'), '리스트마다 게시물');

-- 같은 회원·같은 sid는 한 행만 (부분 유니크 인덱스)
select pg_temp.expect(format('insert into public.places (post_id, user_id, position, place_name, naver_map_url, kakao_map_url, naver_place_id) values (%L, %L, 99, ''x'', ''https://map.naver.com/x'', ''https://map.kakao.com/x'', ''101'')',
  (select r ->> 'post_id' from r1), :'A'), '23505');
-- naver_list 키는 naver_list 게시물만
select pg_temp.expect(format('insert into public.posts (user_id, post_key, source_url, source_platform, caption) values (%L, ''naver_list:%s'', ''https://x'', ''youtube'', ''c'')', :'A', :'L3'), '23514');
select pg_temp.expect(format('insert into public.posts (user_id, post_key, source_url, source_platform, caption) values (%L, ''naver_list:zz'', ''https://x'', ''naver_list'', ''c'')', :'A'), '23514');

-- 다른 회원: A의 장소와 관계없이 자기 게시물에 저장하고 서로의 행을 볼 수 없다
select pg_temp.login(:'B');
set local role authenticated;
create temp table rb on commit drop as select pg_temp.imp(:'L1', jsonb_build_array(pg_temp.pl('101', '성수 국밥', 37.5445, 127.0557))) as r;
select pg_temp.ok((select (r ->> 'added')::int = 1 from rb), 'B는 따로 저장');
select pg_temp.ok((select count(*) = 1 from public.places), 'B에게는 B의 장소만 보인다');
select pg_temp.ok((select count(*) = 1 from public.posts), 'B에게는 B의 게시물만 보인다');
delete from public.places where user_id = :'A';
reset role;
select pg_temp.ok((select count(*) = 8 from public.places where user_id = :'A'), 'B는 A의 장소를 지우지 못한다');
select pg_temp.ok((select (r ->> 'post_id') <> (select r ->> 'post_id' from r1) from rb), 'B의 게시물은 다르다');

-- 상한: 게시물 하나에 500곳. 300곳씩 두 번이면 두 번째는 200곳만, 100곳은 truncated
update public.user_profiles set drawer_started_at = now() - interval '1 day' where user_id = :'B';
select pg_temp.login(:'B');
set local role authenticated;
create temp table t0 on commit drop as select clock_timestamp() as at;
create temp table rc1 on commit drop as select pg_temp.imp(:'L3', pg_temp.pls(1000, 300, 'p')) as r;
create temp table t1 on commit drop as select clock_timestamp() as at;
create temp table rc2 on commit drop as select pg_temp.imp(:'L3', pg_temp.pls(2000, 300, 'q')) as r;
reset role;
select pg_temp.ok((select (r ->> 'added')::int = 300 from rc1), '300곳 한 번에');
select pg_temp.ok((select (r ->> 'added')::int = 200 and (r ->> 'truncated')::int = 100 from rc2), '게시물 500곳 상한');
select pg_temp.ok((select count(*) = 500 and max(position) = 499 from public.places where post_id = (select (r ->> 'post_id')::uuid from rc1)), '500곳, position 0~499');
select format('300곳 가져오기 %s ms', round(extract(epoch from (select at from t1) - (select at from t0)) * 1000));

-- 서랍: 서랍을 시작한 회원은 300곳이 한꺼번에 들어와도 하루 5곳을 넘지 않는다 (38일째부터)
select pg_temp.ok((select max(c) = 5 from (select count(*) c from public.places where user_id = :'B' and drawer_on is not null group by drawer_on) x), '서랍 하루 5곳');
select pg_temp.ok((select min(drawer_on) = public.drawer_today() + 38 and count(*) = 500 from public.places where user_id = :'B' and drawer_on is not null), '모두 38일째부터 예정 (서랍 시작 전 1곳 제외)');
select pg_temp.ok((select count(*) = 0 from public.places where user_id = :'A' and drawer_on is not null), '서랍을 시작하지 않은 회원은 예정 없음');

-- 친구 겹침: 증거가 있어야 비교 대상. 회원이 직접 부른 가져오기만으로는 비교하지 않는다
select pg_temp.ok((select count(*) = 0 from public.places pl where pl.user_id = :'A' and pl.origin = 'naver' and public.friend_is_analyzed(pl)), '증거 없으면 겹침 제외');
set local role service_role;
select public.naver_list_evidence(:'L1', jsonb_build_array(
  jsonb_build_object('place_name', '성수 국밥', 'address', '서울 성동구 성수이로 1', 'lat', 37.5445, 'lng', 127.0557),
  jsonb_build_object('place_name', '뚝섬 카페', 'address', null, 'lat', 37.5470, 'lng', 127.0470)));
select pg_temp.expect(format('select public.naver_list_evidence(''x'', ''[]'')'), '22023');
reset role;
select pg_temp.ok((select array_agg(pl.naver_place_id order by pl.naver_place_id) = '{101,102}' from public.places pl
                    where pl.user_id = :'A' and public.friend_is_analyzed(pl)), '증거가 있는 가져온 장소는 겹침 대상');
select pg_temp.ok((select count(*) = 0 from public.places pl where pl.user_id = :'A' and pl.naver_place_id = '103' and public.friend_is_analyzed(pl)), '증거 없는 곳은 제외');
-- 친구 함수의 origin 조건: 이후 마이그레이션이 함수를 다시 만들 때 'naver'를 빠뜨리지 않게 함수마다 확인한다
create function pg_temp.fdef(p_name text) returns text language sql as $$
  select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = p_name
$$;
create function pg_temp.occurs(p_text text, p_part text) returns int language sql as $$
  select (length(p_text) - length(replace(p_text, p_part, ''))) / length(p_part)
$$;
select pg_temp.ok(pg_temp.fdef(f) like '%origin in (''ai'', ''naver'')%'
                  and replace(pg_temp.fdef(f), '(p_job or pl.origin = ''ai'')', '') not like '%origin = ''ai''%',
                  '친구 함수 origin 조건 ai·naver: ' || f)
  from unnest(array['friend_is_analyzed', 'friend_run_batch', 'friend_compare_saves', 'friend_alert_prepare', 'friend_invite_place_ok']) f;
select pg_temp.ok(pg_temp.occurs(pg_temp.fdef('friend_run_batch'), 'origin in (''ai'', ''naver'')') = 2, 'friend_run_batch: 두 곳 모두');
-- 즉시 비교(p_job = false)는 가져온 장소를 빼고 저녁 작업에서만 넣는다
select pg_temp.ok(pg_temp.fdef('friend_compare_saves') like '%pl.origin in (''ai'', ''naver'') and (p_job or pl.origin = ''ai'')%', '즉시 비교는 naver 제외');
select pg_temp.ok(pg_temp.fdef('friend_compare_saves') like '%order by pl.origin = ''naver'', pl.created_at desc limit 300%'
               and pg_temp.fdef('friend_compare_saves') like '%order by pl.origin = ''naver'', pl.created_at, pl.position, pl.id limit 60%', '저녁 비교는 공유로 저장한 곳을 먼저');
-- 저장 직후 안내의 pending 판정은 AI 장소만
select pg_temp.ok(pg_temp.fdef('friend_saved_overlaps') like '%pl.origin = ''ai''%' and pg_temp.fdef('friend_saved_overlaps') not like '%''naver''%', '즉시 안내는 ai만');
select pg_temp.ok((select has_function_privilege('authenticated', 'public.friend_overlaps(uuid)', 'execute')
                      and not has_function_privilege('authenticated', 'public.friend_compare_saves(uuid, boolean)', 'execute')
                      and has_function_privilege('authenticated', 'public.import_naver_list(text, text, text, jsonb)', 'execute')
                      and not has_function_privilege('service_role', 'public.import_naver_list(text, text, text, jsonb)', 'execute')
                      and has_function_privilege('service_role', 'public.naver_list_evidence(text, jsonb)', 'execute')), '함수 권한 그대로');
-- 고치면 일반 장소처럼 비교에서 빠진다 (origin user), naver_place_id는 남아 다시 가져와도 건너뛴다
update public.places set origin = 'user' where user_id = :'A' and naver_place_id = '101';
select pg_temp.ok((select not public.friend_is_analyzed(pl) from public.places pl where pl.user_id = :'A' and pl.naver_place_id = '101'), '고친 곳은 제외');

-- 새 리스트인데 저장할 곳이 없으면 게시물을 만들지 않고 post_id는 null
\set L4 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
select pg_temp.login(:'A');
set local role authenticated;
create temp table r4 on commit drop as select pg_temp.imp(:'L4', jsonb_build_array(pg_temp.pl('102', '뚝섬 카페', 37.5470, 127.0470))) as r;
create temp table r5 on commit drop as select pg_temp.imp(:'L4', '[]') as r;
reset role;
select pg_temp.ok((select r -> 'post_id' = 'null'::jsonb and (r ->> 'added')::int = 0 and (r ->> 'already_saved')::int = 1 from r4), '빈 새 게시물: post_id null');
select pg_temp.ok((select r -> 'post_id' = 'null'::jsonb and (r ->> 'added')::int = 0 from r5), '빈 입력: post_id null');
select pg_temp.ok((select count(*) = 0 from public.posts where user_id = :'A' and post_key = 'naver_list:' || :'L4'), '빈 새 게시물은 남지 않는다');
-- 이미 있는 게시물에 덧붙일 것이 없으면 그 게시물
select pg_temp.login(:'A');
set local role authenticated;
create temp table r6 on commit drop as select pg_temp.imp(:'L1', '[]') as r;
reset role;
select pg_temp.ok((select (r ->> 'post_id') = (select r ->> 'post_id' from r1) and (r ->> 'added')::int = 0 from r6), '있는 게시물은 그대로 post_id');

-- 제어 문자·보이지 않는 글자를 지운다 (이름·주소·업종·리스트 이름)
\set L5 'dddddddddddddddddddddddddddddddd'
select pg_temp.login(:'A');
set local role authenticated;
create temp table r7 on commit drop as select public.import_naver_list(:'L5', E'‮거꾸로​ 리스트\x07', 'https://map.naver.com/p/favorite/myPlace/folder/' || :'L5',
  jsonb_build_array(jsonb_build_object('sid', '701', 'place_name', E'제어\x01 문자‏⁦ 국밥\x7f', 'address', E'\t서울\n성동구\u0085',
                                       'category', E'‪음식점‬', 'lat', 37.40, 'lng', 127.10, 'kakao_map_url', 'https://map.kakao.com/link/map/701'))) as r;
-- 정리한 뒤 비면 길이 오류
select pg_temp.expect(format('select pg_temp.imp(%L, jsonb_build_array(pg_temp.pl(%L, %L, 37.5, 127)))', :'L5', '702', E'​\x01'), '22023');
select pg_temp.expect(format('select pg_temp.imp(%L, ''[]'', %L)', :'L5', E'​'), '22023');
reset role;
select pg_temp.ok((select caption = '거꾸로 리스트' from public.posts where id = (select (r ->> 'post_id')::uuid from r7)), '리스트 이름 정리');
select pg_temp.ok((select place_name = '제어 문자 국밥' and address = '서울 성동구' and category = '음식점' from public.places where user_id = :'A' and naver_place_id = '701'), '장소 값 정리');

-- 회원당 naver_list 게시물 50개: 새 리스트는 NLLIM, 이미 있는 게시물에 덧붙이기는 된다
\set C '00000000-0000-0000-0000-0000000000c9'
insert into auth.users (id) values (:'C');
insert into public.posts (user_id, post_key, source_url, source_platform, caption)
select :'C', 'naver_list:' || md5(i::text), 'https://map.naver.com/p/favorite/myPlace/folder/' || md5(i::text), 'naver_list', 'l' || i from generate_series(1, 49) i;
select pg_temp.login(:'C');
set local role authenticated;
create temp table rl1 on commit drop as select pg_temp.imp(:'L1', pg_temp.pls(3000, 2, 'c')) as r;
select pg_temp.expect(format('select pg_temp.imp(%L, pg_temp.pls(3100, 1, %L))', :'L2', 'd'), 'NLLIM');
create temp table rl2 on commit drop as select pg_temp.imp(:'L1', pg_temp.pls(3200, 1, 'e')) as r;
create temp table rl3 on commit drop as select pg_temp.imp(:'L2', pg_temp.pls(3000, 1, 'c')) as r;
reset role;
select pg_temp.ok((select (r ->> 'added')::int = 2 from rl1), '50번째 리스트는 된다');
select pg_temp.ok((select (r ->> 'added')::int = 1 and (r ->> 'post_id') = (select r ->> 'post_id' from rl1) from rl2), '있는 게시물에 덧붙이기는 상한과 무관');
select pg_temp.ok((select r -> 'post_id' = 'null'::jsonb from rl3), '상한이어도 저장할 곳이 없으면 실패하지 않는다');
select pg_temp.ok((select count(*) = 50 from public.posts where user_id = :'C' and source_platform = 'naver_list'), '게시물 50개');

-- 게시물을 지우면 장소도 지워진다
select pg_temp.login(:'A');
set local role authenticated;
delete from public.posts where post_key = 'naver_list:' || :'L2';
reset role;
select pg_temp.ok((select count(*) = 0 from public.places where user_id = :'A' and naver_place_id in ('202', '203', '204')), '게시물 삭제');

rollback;
select '네이버 리스트 가져오기 DB 테스트 통과';
