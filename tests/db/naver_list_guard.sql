-- 네이버 리스트 보호 마이그레이션(20261207010000) 확인: 스위치 키 naver_list.enabled, 한도 탭 목록, 자동 차단 표시 행.
-- run.sh 가 빈 DB에 전체 마이그레이션을 적용한 뒤 실행한다. 끝나면 되돌린다. 실패하면 예외로 끝난다.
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

\set ADMIN '00000000-0000-0000-0000-0000000000d1'
\set USER1 '00000000-0000-0000-0000-0000000000d2'
insert into auth.users (id) values (:'ADMIN'), (:'USER1');
update public.user_profiles set role = 'super_admin' where user_id = :'ADMIN';

-- 1. 키 범위: 0과 1만 받는다
select pg_temp.ok((select (default_value, min_value, max_value) = (1, 0, 1) from public.app_setting_specs() where key = 'naver_list.enabled'), '스위치 범위');
select pg_temp.ok(public.app_setting_is_valid('naver_list.enabled', 0), '0 허용');
select pg_temp.ok(not public.app_setting_is_valid('naver_list.enabled', 2), '2 거부');
select pg_temp.ok(not public.app_setting_is_valid('places.search_per_hour', 0), '다른 한도는 여전히 0 거부');

-- 2. 관리자만 바꾸고, 한도 탭 목록에 나온다 (사용량 0, 경고 대상 아님)
select set_config('request.jwt.claim.sub', :'USER1', true);
set local role authenticated;
select pg_temp.expect('select public.admin_set_setting(''naver_list.enabled'', 0)', '42501');
reset role;
select set_config('request.jwt.claim.sub', :'ADMIN', true);
set local role authenticated;
select public.admin_set_setting('naver_list.enabled', 0);
select pg_temp.expect('select public.admin_set_setting(''naver_list.enabled'', 2)', 'OUT_OF_RANGE');
select pg_temp.ok((select (value, used_now) = (0, 0) from public.admin_list_settings() where key = 'naver_list.enabled'), '한도 탭 목록');
select pg_temp.ok((select count(*) = 13 from public.admin_list_settings()), '키 13개 모두');
select public.admin_set_setting('naver_list.enabled', null);
select pg_temp.ok((select value is null from public.admin_list_settings() where key = 'naver_list.enabled'), '기본값으로 되돌리기');
reset role;
select pg_temp.ok((select count(*) = 2 from public.app_settings_history where key = 'naver_list.enabled'), '이력');

-- 3. 자동 차단 표시 행: platform naver_list 허용, 다른 값은 여전히 거부. service_role만 쓴다
set local role service_role;
insert into public.analyze_cache (key, platform, version, payload, expires_at)
values ('block:naver_list', 'naver_list', 'block:v1', '{"caption": "failures", "thumbnailUrl": null, "places": []}', now() + interval '6 hours');
select pg_temp.expect($$insert into public.analyze_cache (key, platform, version, payload, expires_at) values ('x', 'kakao', 'v', '{}', now())$$, '23514');
reset role;
set local role authenticated;
select pg_temp.expect('select * from public.analyze_cache', 'permission denied');
reset role;

-- 4. 실패 카운트: 회원 표시(한도 1)와 전역 카운터(한도 2)를 한 번에 소비한다 (_shared/naverGuard.ts noteNaverOutage).
--    같은 회원은 한 창에서 한 번만 세고(1), 서로 다른 회원 3명째에 전역 한도에 걸린다(2). 걸린 호출은 아무것도 올리지 않는다
set local role service_role;
select pg_temp.ok(public.analyze_consume_quota(array['naver-list:fail-user:u1:7', 'naver-list:fail:7'], array[1, 2], array[1200, 1200]) = 0, '회원1 처음');
select pg_temp.ok(public.analyze_consume_quota(array['naver-list:fail-user:u1:7', 'naver-list:fail:7'], array[1, 2], array[1200, 1200]) = 1, '회원1 중복');
select pg_temp.ok(public.analyze_consume_quota(array['naver-list:fail-user:u2:7', 'naver-list:fail:7'], array[1, 2], array[1200, 1200]) = 0, '회원2 처음');
select pg_temp.ok(public.analyze_consume_quota(array['naver-list:fail-user:u3:7', 'naver-list:fail:7'], array[1, 2], array[1200, 1200]) = 2, '회원3 = 차단');
select pg_temp.ok((select count = 2 from public.analyze_rate_limits where key = 'naver-list:fail:7'), '전역 2');
select pg_temp.ok(not exists (select 1 from public.analyze_rate_limits where key = 'naver-list:fail-user:u3:7'), '걸린 호출은 회원 표시도 올리지 않는다');
reset role;

rollback;
select '네이버 리스트 보호 DB 테스트 통과';
