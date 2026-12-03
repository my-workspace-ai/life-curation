-- 의견 마이그레이션 확인 (run.sh 가 빈 DB에 전체 마이그레이션을 적용한 뒤 실행). 실패하면 예외로 끝난다.
\set ON_ERROR_STOP on
create or replace function pg_temp.expect(p_sql text, p_want text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECT_FAIL: % 가 성공함 (기대 %)', p_sql, p_want;
exception when others then
  if sqlerrm like 'EXPECT_FAIL%' then raise; end if;
  if sqlerrm not like '%' || p_want || '%' and sqlstate <> p_want then raise exception 'EXPECT_FAIL: % → % % (기대 %)', p_sql, sqlstate, sqlerrm, p_want; end if;
end $$;
create or replace function pg_temp.ok(p boolean, p_name text) returns void language plpgsql as $$
begin if p is not true then raise exception 'EXPECT_FAIL: %', p_name; end if; end $$;
create or replace function pg_temp.be(p_uid text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid)::text, false), set_config('request.jwt.claim.sub', p_uid, false) $$;

insert into auth.users (id, email, raw_user_meta_data) values
 ('fb000000-0000-4000-8000-00000000000a', 'secret@kakao.com', '{"name":"실명"}'),
 ('fb000000-0000-4000-8000-00000000000b', null, '{}'),
 ('fb000000-0000-4000-8000-00000000000c', null, '{}');
insert into auth.users (id, is_anonymous, banned_until, deleted_at) values
 ('fb000000-0000-4000-8000-0000000000e1', true, null, null),
 ('fb000000-0000-4000-8000-0000000000e2', false, now() + interval '1 day', null),
 ('fb000000-0000-4000-8000-0000000000e3', false, null, now());
update public.user_profiles set role = 'super_admin' where user_id = 'fb000000-0000-4000-8000-00000000000c';

-- 권한
set role anon;
select pg_temp.expect('select * from public.app_feedback', 'permission denied');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), ''x'')', 'permission denied');
select pg_temp.expect('select public.admin_list_feedback()', 'permission denied');
select pg_temp.expect('select public.admin_set_feedback_done(1, true)', 'permission denied');
set role service_role;
select pg_temp.expect('select * from public.app_feedback', 'permission denied');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), ''x'')', 'permission denied');
set role authenticated;
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), ''x'')', 'AUTH_REQUIRED');
select pg_temp.be('fb000000-0000-4000-8000-00000000000a');
select pg_temp.expect('select * from public.app_feedback', 'permission denied');
select pg_temp.expect('insert into public.app_feedback (user_id, request_id, body) values (auth.uid(), gen_random_uuid(), ''x'')', 'permission denied');
select pg_temp.expect('update public.app_feedback set status = ''done'' where true', 'permission denied');
select pg_temp.expect('delete from public.app_feedback where true', 'permission denied');
select pg_temp.expect('select public.purge_feedback()', 'permission denied');
select pg_temp.expect('select public.feedback_meta(''a'', ''a'')', 'permission denied');
select pg_temp.expect('select public.admin_list_feedback()', '42501');
select pg_temp.expect('select public.admin_set_feedback_done(1, true)', '42501');
select pg_temp.be('fb000000-0000-4000-8000-0000000000e1');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), ''x'')', 'AUTH_REQUIRED');
select pg_temp.be('fb000000-0000-4000-8000-0000000000e2');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), ''x'')', 'AUTH_REQUIRED');
select pg_temp.be('fb000000-0000-4000-8000-0000000000e3');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), ''x'')', 'AUTH_REQUIRED');

-- 본문 검사
select pg_temp.be('fb000000-0000-4000-8000-00000000000a');
select pg_temp.expect('select public.send_feedback(null, ''x'')', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), null)', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), '''')', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), E'' \n\t '')', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), repeat(''가'', 501))', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), E''a\u0007'')', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), E''a\r\nb'')', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), E''a\u0085'')', 'BAD_REQUEST');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), E''a‮'')', 'BAD_REQUEST');

-- 저장, 멱등, 앱 정보 정리
select public.send_feedback('fb111111-0000-4000-8000-000000000001', E'코스가 안 열려요\n👨‍👩‍👧', '0.1.0', '8', 'iOS 26.3', 'iPhone', '/post/[id]');
select public.send_feedback('fb111111-0000-4000-8000-000000000001', '다른 글', '0.1.0', '8', 'iOS 26.3', 'iPhone', '/my');
select public.send_feedback('fb111111-0000-4000-8000-000000000002', repeat('😀', 500), 'v 1?', repeat('9', 21), '<b>', '이름의 iPhone', '/post/1234?x=1');
select public.send_feedback('fb111111-0000-4000-8000-000000000003', '홈', null, null, null, null, '/');
select pg_temp.be('fb000000-0000-4000-8000-00000000000b');
-- 요청 id 는 회원마다 따로 검사한다
select public.send_feedback('fb111111-0000-4000-8000-000000000001', '비의 의견');
reset role;
select pg_temp.ok((select count(*) = 3 from public.app_feedback where user_id = 'fb000000-0000-4000-8000-00000000000a'), '같은 요청 id 는 한 건');
select pg_temp.ok((select body like '코스가%' and screen = '/post/[id]' and app_version = '0.1.0' and build = '8' and os = 'iOS 26.3' and device = 'iPhone'
  from public.app_feedback where request_id = 'fb111111-0000-4000-8000-000000000001' and user_id = 'fb000000-0000-4000-8000-00000000000a'), '먼저 보낸 글이 남는다');
select pg_temp.ok((select num_nulls(app_version, build, os, device, screen) = 5 from public.app_feedback where request_id = 'fb111111-0000-4000-8000-000000000002'), '형식이 다른 앱 정보는 버린다');
select pg_temp.ok((select screen = '/' from public.app_feedback where request_id = 'fb111111-0000-4000-8000-000000000003'), '홈 경로');
select pg_temp.ok((select count(*) = 1 from public.app_feedback where body = '비의 의견'), '다른 회원의 같은 요청 id');

-- 하루 20건 (한국 날짜). 어제 글은 집계하지 않고 상한에 걸려도 같은 요청 id 재전송은 성공한다
update public.app_feedback set created_at = date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul' - interval '1 second'
  where body = '비의 의견';
set role authenticated;
select public.send_feedback(gen_random_uuid(), '의견 ' || n) from generate_series(1, 19) n;
select public.send_feedback('fb111111-0000-4000-8000-000000000020', '스무 번째');
select pg_temp.expect('select public.send_feedback(gen_random_uuid(), ''x'')', 'LIMIT_EXCEEDED');
select public.send_feedback('fb111111-0000-4000-8000-000000000020', '스무 번째');
reset role;
select pg_temp.ok((select count(*) = 21 from public.app_feedback where user_id = 'fb000000-0000-4000-8000-00000000000b'), '오늘 20건 + 어제 1건');

-- 관리자
set role authenticated;
select pg_temp.be('fb000000-0000-4000-8000-00000000000c');
select pg_temp.ok((public.admin_list_feedback() ->> 'open_count')::int = 24, '열린 수');
select pg_temp.ok(jsonb_array_length(public.admin_list_feedback() -> 'items') = 24, '기본 30건');
select pg_temp.ok(jsonb_array_length(public.admin_list_feedback(0) -> 'items') = 1 and jsonb_array_length(public.admin_list_feedback(null) -> 'items') = 24, '개수 보정');
select pg_temp.ok(public.admin_list_feedback(1) -> 'items' -> 0 ->> 'body' = '스무 번째', '최신순');
select pg_temp.ok((select count(distinct e ->> 'id') = 24 from (
  select jsonb_array_elements(public.admin_list_feedback(10) -> 'items') e
  union all select jsonb_array_elements(public.admin_list_feedback(100, (public.admin_list_feedback(10) -> 'items' -> 9 ->> 'id')::bigint) -> 'items')) x), '다음 쪽이 겹치거나 빠지지 않는다');
select pg_temp.ok((select array_agg(k order by k) = array['app_version','body','build','created_at','device','id','nickname','os','screen','status']
  from jsonb_object_keys(public.admin_list_feedback(1) -> 'items' -> 0) k), '응답 항목');
select pg_temp.ok(public.admin_list_feedback(100)::text !~ 'secret|실명|fb000000', '이름·이메일·회원 id 없음');
select pg_temp.ok((select count(distinct e ->> 'nickname') = 2 from jsonb_array_elements(public.admin_list_feedback(100) -> 'items') e), '회원 구분');
select pg_temp.ok(public.admin_set_feedback_done((public.admin_list_feedback(1) -> 'items' -> 0 ->> 'id')::bigint, true), '처리함');
select pg_temp.ok(public.admin_list_feedback(1) -> 'items' -> 0 ->> 'status' = 'done' and (public.admin_list_feedback(1) ->> 'open_count')::int = 23, '처리하면 열린 수가 준다');
select pg_temp.ok(public.admin_set_feedback_done((public.admin_list_feedback(1) -> 'items' -> 0 ->> 'id')::bigint, false) and (public.admin_list_feedback(1) ->> 'open_count')::int = 24, '처리 취소');
select pg_temp.ok(not public.admin_set_feedback_done(-1, true), '없는 의견');
select pg_temp.expect('select public.admin_set_feedback_done(null, true)', 'BAD_REQUEST');

-- 180일 정리
reset role;
update public.app_feedback set created_at = now() - interval '181 days' where body = '비의 의견';
set role authenticated;
select public.admin_list_feedback(1);
reset role;
select pg_temp.ok((select count(*) = 0 from public.app_feedback where body = '비의 의견'), '180일이 지난 의견 삭제');
select pg_temp.ok((select count(*) = 23 from public.app_feedback), '나머지는 그대로');

-- 탈퇴
delete from auth.users where id = 'fb000000-0000-4000-8000-00000000000b';
select pg_temp.ok((select count(*) = 3 from public.app_feedback), '탈퇴하면 의견도 삭제');
select pg_temp.ok((select relrowsecurity from pg_class where oid = 'public.app_feedback'::regclass), 'RLS');
select pg_temp.ok((select bool_and(array_to_string(proconfig, ',') like 'search_path=%') from pg_proc
  where pronamespace = 'public'::regnamespace and proname in ('send_feedback','admin_list_feedback','admin_set_feedback_done','purge_feedback','feedback_meta')), 'search_path');
select '의견 DB 테스트 통과';
