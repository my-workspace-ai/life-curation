\set VERBOSITY terse
set client_min_messages = notice;
\o /dev/null
-- 수락하면 바로 연결 (20261203120000) --------------------------------------------------------
create function t.invite(n integer) returns jsonb language plpgsql as $$
begin perform t.member(n); perform t.login(n); perform public.friend_set_profile('친구' || n, false); return public.friend_create_direct_invite(); end $$;
create function t.join_sql(i jsonb, p_name text default null) returns text language sql as $$ select format('select public.friend_join_invite(%L, %L)', i ->> 'code', p_name) $$;
create function t.join_as(n integer, i jsonb, p_name text default null) returns jsonb language plpgsql as $$
begin perform t.member(n); perform t.login(n); return public.friend_join_invite(i ->> 'code', p_name); end $$;
create function t.is_new(n integer) returns jsonb language plpgsql as $$
begin perform t.login(n); return (select jsonb_agg(e -> 'is_new') from jsonb_array_elements(public.friend_state() -> 'friends') e); end $$;

-- 1. 정상 흐름
do $$
declare i jsonb; r jsonb; p uuid;
begin
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '어니언', 37.5446, 127.0587); perform t.save(2, '친구만', 37.6, 127.1);
  i := t.invite(1);
  perform t.eq('direct 초대 응답', i - array['id', 'code', 'expires_at'], '{"direct": true}'::jsonb);
  perform t.eq('만료는 48시간', (i ->> 'expires_at')::timestamptz, now() + interval '48 hours');
  perform t.eq('초대 목록에 방식이 있다', public.friend_state() #> '{invites,0,direct}', 'true'::jsonb);
  perform t.member(2); perform t.login(2);
  perform t.eq('미리보기에 방식이 있다', public.friend_peek_invite(i ->> 'code') -> 'direct', 'true'::jsonb);
  perform t.eq('미리보기만으로는 연결되지 않는다', (select count(*) from public.friend_pairs), 0::bigint);
  perform t.fails('이름이 없으면 정해야 한다', t.join_sql(i), 'NICKNAME_REQUIRED');
  perform t.fails('쓸 수 없는 이름', t.join_sql(i, ''), 'BAD_REQUEST');
  r := t.join_as(2, i, '친구2'); p := (r ->> 'pair_id')::uuid;
  perform t.eq('수락하면 바로 연결된다', r, jsonb_build_object('result', 'connected', 'pair_id', p, 'nickname', '친구1'));
  perform t.eq('응답에 회원 id가 없다', (r::text || public.friend_state()::text) like '%00000000-0000-4000-8000-%', false);
  perform t.eq('수락한 사람은 바로 겹친 곳을 본다', t.names(2, p), array['어니언']);
  perform t.eq('초대한 사람도 본다', t.names(1, p), array['어니언']);
  perform t.eq('초대한 사람에게 새로 연결됨', t.is_new(1), '[true]'::jsonb);
  perform t.eq('수락한 사람에게는 새로 연결됨이 아니다', t.is_new(2), '[false]'::jsonb);
  perform t.login(1);
  perform t.eq('기다리는 요청이 없다', jsonb_array_length(public.friend_state() -> 'requests') + jsonb_array_length(public.friend_state() -> 'invites'), 0);
  -- 다시 부르기: 응답 유실
  perform t.eq('같은 사람이 다시 수락해도 같은 결과', t.join_as(2, i, null), r);
  perform t.eq('연결은 하나', (select count(*) from public.friend_pairs), 1::bigint);
  -- 확인
  perform t.fails('확인할 것이 비어 있으면 거절', 'select public.friend_ack_friends(array[]::uuid[])', 'BAD_REQUEST');
  perform t.fails('null 거절', 'select public.friend_ack_friends(null)', 'BAD_REQUEST');
  perform t.login(2); r := public.friend_state(); perform public.friend_ack_friends(array[p]);
  perform t.eq('수락한 사람이 초대한 사람의 확인을 지우지 못한다', t.is_new(1), '[true]'::jsonb);
  perform t.member(3); perform t.login(3); perform public.friend_ack_friends(array[p]);
  perform t.eq('제3자도 지우지 못한다', t.is_new(1), '[true]'::jsonb);
  perform t.login(1); perform public.friend_ack_friends(array[p, gen_random_uuid()]); perform public.friend_ack_friends(array[p]);
  perform t.eq('초대한 사람이 확인하면 지워진다', t.is_new(1), '[false]'::jsonb);
  perform t.login(2);
  perform t.eq('확인 전후로 상대의 응답이 같다', public.friend_state(), r);
  perform t.reset();
end $$;

-- 2. 재사용, 만료, 취소, 자기 초대, 이미 연결
do $$
declare i jsonb; j jsonb; p uuid;
begin
  i := t.invite(1); perform t.join_as(2, i, '나');
  perform t.member(3); perform t.login(3);
  perform t.fails('사용한 초대는 다른 사람이 쓸 수 없다', t.join_sql(i, '다'), 'NOT_FOUND');
  perform t.fails('사용한 초대는 미리볼 수 없다', format('select public.friend_peek_invite(%L)', i ->> 'code'), 'NOT_FOUND');
  perform t.fails('빌드 8의 수락으로도 쓸 수 없다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '다'), 'NOT_FOUND');
  perform t.eq('실패한 수락은 이름을 만들지 않는다', (select count(*) from public.friend_profiles where user_id = t.uid(3)), 0::bigint);
  perform t.fails('없는 코드', 'select public.friend_join_invite(''0000000000000000'', ''다'')', 'NOT_FOUND');
  perform t.fails('null 코드', 'select public.friend_join_invite(null, ''다'')', 'NOT_FOUND');
  i := t.invite(1);
  perform t.fails('내 초대는 수락할 수 없다', t.join_sql(i), 'SELF_INVITE');
  perform t.login(2); perform t.fails('이미 연결한 친구의 초대', t.join_sql(i), 'ALREADY_FRIENDS');
  update public.friend_invites set expires_at = now() where id = (i ->> 'id')::uuid;
  perform t.login(3); perform t.fails('만료된 초대', t.join_sql(i, '다'), 'NOT_FOUND');
  i := t.invite(1); perform public.friend_cancel_invite((i ->> 'id')::uuid);
  perform t.login(3); perform t.fails('취소한 초대', t.join_sql(i, '다'), 'NOT_FOUND');
  -- 사용한 초대는 끊은 뒤 되살아나지 않는다
  i := t.invite(1); p := (t.join_as(3, i, '다') ->> 'pair_id')::uuid;
  perform t.login(1); perform public.friend_disconnect(p);
  perform t.login(3); perform t.fails('끊은 뒤 같은 초대로 다시 연결할 수 없다', t.join_sql(i), 'NOT_FOUND');
  perform t.fails('연결에 쓴 초대는 취소할 수 없다', format('select public.friend_cancel_invite(%L)', i ->> 'id'), 'NOT_FOUND');
  -- 상한은 두 방식이 함께 센다
  perform t.login(4); perform t.member(4);
  perform t.fails('이름 없이 초대할 수 없다', 'select public.friend_create_direct_invite()', 'NICKNAME_REQUIRED');
  perform t.invite(4); perform t.invite(4); perform public.friend_create_invite();
  perform t.fails('열린 초대는 두 방식을 합쳐 3개', 'select public.friend_create_direct_invite()', 'LIMIT_EXCEEDED');
  perform t.fails('빌드 8 방식도 같다', 'select public.friend_create_invite()', 'LIMIT_EXCEEDED');
  for k in 1..7 loop
    perform public.friend_cancel_invite((select id from public.friend_invites where status = 'open' and inviter_id = t.uid(4) limit 1)); perform t.invite(4);
  end loop;
  perform public.friend_cancel_invite((select id from public.friend_invites where status = 'open' and inviter_id = t.uid(4) limit 1));
  perform t.fails('하루 10개', 'select public.friend_create_direct_invite()', 'LIMIT_EXCEEDED');
  perform t.reset();
end $$;

-- 3. 친구 10명: 양쪽
do $$
declare i jsonb; k integer; extra jsonb;
begin
  for k in 2..10 loop
    update public.friend_invites set created_at = created_at - interval '2 days' where inviter_id = t.uid(1);
    perform t.join_as(k, t.invite(1), '나');
  end loop;
  update public.friend_invites set created_at = created_at - interval '2 days' where inviter_id = t.uid(1);
  i := t.invite(1); extra := t.invite(1);
  perform t.eq('열 번째 연결', t.join_as(11, i, '나') ->> 'result', 'connected');
  perform t.member(12); perform t.login(12);
  perform t.fails('초대한 사람이 10명이면 NOT_FOUND', t.join_sql(extra, '나'), 'NOT_FOUND');
  i := t.invite(12); perform t.login(1);
  perform t.fails('수락한 사람이 10명이면 LIMIT_EXCEEDED', t.join_sql(i), 'LIMIT_EXCEEDED');
  perform t.reset();
end $$;

-- 4. 차단, 정지, 탈퇴, 익명, 비로그인
do $$
declare i jsonb; p uuid; b uuid;
begin
  i := t.invite(1); p := (t.join_as(2, i, '나') ->> 'pair_id')::uuid;
  perform t.login(1); perform public.friend_block(p, null);
  i := t.invite(1); perform t.login(2); perform t.fails('차단당한 사람은 수락할 수 없다', t.join_sql(i), 'NOT_FOUND');
  i := t.invite(2); perform t.login(1); perform t.fails('차단한 사람도 수락할 수 없다', t.join_sql(i), 'NOT_FOUND');
  perform t.eq('차단하면 새로 연결됨 표시가 남지 않는다', (select count(*) from public.friend_pairs where unseen_by is not null), 0::bigint);
  i := t.invite(1);
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(1);
  perform t.member(3); perform t.login(3); perform t.fails('정지된 사람의 초대', t.join_sql(i, '다'), 'NOT_FOUND');
  perform t.login(1); perform t.fails('정지된 사람은 초대할 수 없다', 'select public.friend_create_direct_invite()', '42501');
  perform t.fails('정지된 사람은 확인할 수 없다', format('select public.friend_ack_friends(array[%L]::uuid[])', p), '42501');
  update auth.users set banned_until = null, deleted_at = now() where id = t.uid(1);
  perform t.login(3); perform t.fails('소프트 삭제된 사람의 초대', t.join_sql(i, '다'), 'NOT_FOUND');
  update auth.users set deleted_at = null where id = t.uid(1);
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(3);
  perform t.fails('정지된 사람은 수락할 수 없다', t.join_sql(i, '다'), '42501');
  insert into auth.users (id, is_anonymous) values (t.uid(9), true); perform t.login(9);
  perform t.fails('익명은 수락할 수 없다', t.join_sql(i, '다'), '42501');
  perform set_config('request.jwt.claim.sub', '', false);
  perform t.fails('비로그인은 수락할 수 없다', t.join_sql(i, '다'), '42501');
  delete from auth.users where id = t.uid(1);
  perform t.member(4); perform t.login(4); perform t.fails('탈퇴한 사람의 초대', t.join_sql(i, '라'), 'NOT_FOUND');
  perform t.reset();
  -- 정지 중에 끊고 사용한 초대를 다시 부른다
  i := t.invite(1); p := (t.join_as(2, i, '나') ->> 'pair_id')::uuid;
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(1);
  perform t.login(2); perform t.fails('정지된 친구와의 연결 사실을 다시 수락해도 알리지 않는다', t.join_sql(i), 'NOT_FOUND');
  perform t.reset();
end $$;

-- 5. 빌드 8 조합
do $$
declare i jsonb; c jsonb; r jsonb; p uuid;
begin
  -- 빌드 8 초대를 새 앱이 수락: 숫자 확인을 유지한다
  perform t.member(1); perform t.login(1); perform public.friend_set_profile('가', false); i := public.friend_create_invite();
  perform t.eq('빌드 8 초대 응답은 그대로다', (select array_agg(k order by k) from jsonb_object_keys(i) k), array['code', 'expires_at', 'id']);
  perform t.eq('빌드 8 초대는 바로 연결하는 방식이 아니다', public.friend_state() #> '{invites,0,direct}', 'false'::jsonb);
  perform t.member(2); perform t.login(2);
  perform t.eq('미리보기로 숫자 확인을 안내할 수 있다', public.friend_peek_invite(i ->> 'code') -> 'direct', 'false'::jsonb);
  perform t.fails('이름이 필요하다', t.join_sql(i), 'NICKNAME_REQUIRED');
  r := t.join_as(2, i, '나');
  perform t.eq('빌드 8 초대는 새 앱에서도 숫자를 준다', r ->> 'result' || ' ' || (r ->> 'nickname') || ' ' || (r ->> 'check_code' ~ '^[0-9]{4}$')::text, 'check 가 true');
  perform t.eq('바로 연결되지 않는다', (select count(*) from public.friend_pairs), 0::bigint);
  perform t.eq('다시 불러도 같은 숫자', t.join_as(2, i), r);
  perform t.member(3); perform t.login(3); perform t.fails('다른 사람은 숫자를 받지 못한다', t.join_sql(i, '다'), 'NOT_FOUND');
  perform t.login(1);
  r := public.friend_confirm_invite((i ->> 'id')::uuid, r ->> 'check_code');
  perform t.eq('숫자로 확정한다', r ->> 'result', 'connected');
  perform t.eq('숫자로 확정한 연결은 새로 연결됨이 아니다', t.is_new(1), '[false]'::jsonb);
  perform t.eq('확정된 뒤 다시 불러도 연결된 결과', t.join_as(2, i) ->> 'pair_id', r ->> 'pair_id');
  perform t.reset();
  -- 새 초대를 빌드 8이 수락: 숫자를 주고 초대한 사람이 확정한다
  i := t.invite(1); perform t.member(2); perform t.login(2);
  c := public.friend_accept_invite(i ->> 'code', '나');
  perform t.eq('빌드 8 수락 응답은 그대로다', (select array_agg(k order by k) from jsonb_object_keys(c) k), array['check_code', 'id', 'nickname']);
  perform t.eq('빌드 8 수락은 바로 연결하지 않는다', (select count(*) from public.friend_pairs), 0::bigint);
  perform t.login(1);
  perform t.eq('초대한 사람에게 요청이 보인다', public.friend_state() #>> '{requests,0,nickname}', '나');
  perform t.eq('숫자로 확정할 수 있다', public.friend_confirm_invite((i ->> 'id')::uuid, c ->> 'check_code') ->> 'result', 'connected');
  perform t.reset();
  -- 빌드 8로 수락한 사람이 새 앱으로 올린 뒤 다시 수락하면 바로 연결된다. 남은 숫자는 쓸 수 없다
  i := t.invite(1); perform t.member(2); perform t.login(2); c := public.friend_accept_invite(i ->> 'code', '나');
  perform t.eq('올린 뒤 다시 수락하면 연결', t.join_as(2, i) ->> 'result', 'connected');
  perform t.login(1); perform t.fails('남은 숫자 확정은 닫힌다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', c ->> 'check_code'), 'NOT_FOUND');
  perform t.eq('요청이 남지 않는다', public.friend_state() -> 'requests', '[]'::jsonb);
  perform t.reset();
  -- 바로 연결했다 끊고 숫자로 다시 연결: 새로 연결됨이 남지 않는다
  p := (t.join_as(2, t.invite(1), '나') ->> 'pair_id')::uuid;
  perform t.login(1); perform public.friend_disconnect(p); perform t.connect(1, 2);
  perform t.eq('숫자로 다시 연결하면 새로 연결됨이 아니다', t.is_new(1), '[false]'::jsonb);
  perform t.eq('상대에게도 아니다', t.is_new(2), '[false]'::jsonb);
  perform t.reset();
  -- 두 사람 사이에 남은 숫자 요청은 바로 연결할 때 끝난다
  perform t.member(2); perform t.login(2); perform public.friend_set_profile('나', false); i := public.friend_create_invite();
  perform t.member(1); perform t.login(1); perform public.friend_accept_invite(i ->> 'code', '가');
  perform t.join_as(2, t.invite(1));
  perform t.login(2); perform t.eq('남은 요청이 닫힌다', public.friend_state() -> 'requests', '[]'::jsonb);
  perform t.reset();
end $$;

-- 6. 첫 비교와 다시 연결, 초대한 뒤의 저장, 이름
do $$
declare p uuid; k integer; i jsonb; q uuid;
begin
  for k in 1..30 loop perform t.save(1, '가게' || k, 37.5 + k * 0.01, 127); perform t.save(2, '가게' || k, 37.5 + k * 0.01, 127); end loop;
  i := t.invite(1);
  perform t.save(1, '나중', 38.5, 127, '-1 hour'); perform t.save(2, '나중', 38.5, 127, '-1 hour');
  p := (t.join_as(2, i, '친구2') ->> 'pair_id')::uuid;
  perform t.eq('첫 공개는 10곳', cardinality(t.names(2, p)), 10);
  perform t.eq('초대한 뒤 저장한 곳은 첫 비교에 없다', '나중' = any (t.names(2, p)), false);
  perform t.login(1); perform public.friend_disconnect(p);
  i := t.invite(1); q := (t.join_as(2, i) ->> 'pair_id')::uuid;
  perform t.eq('다시 연결해도 같은 연결', q, p);
  perform t.eq('첫 비교를 다시 주지 않는다', t.names(2, q), '{}'::text[]);
  perform t.eq('다시 연결해도 초대한 사람에게 새로 연결됨', t.is_new(1), '[true]'::jsonb);
  perform t.login(2); perform public.friend_set_profile('친구2', true); perform public.friend_disconnect(p);
  perform t.join_as(2, t.invite(1));
  perform t.eq('이름을 생략하면 정한 이름과 잠시 숨기기를 유지한다', (select nickname || paused::text from public.friend_profiles where user_id = t.uid(2)), '친구2true');
  perform t.login(2); perform public.friend_disconnect(p); perform t.join_as(2, t.invite(1), '새이름');
  perform t.eq('이름을 바꿔 수락해도 잠시 숨기기를 유지한다', (select nickname || paused::text from public.friend_profiles where user_id = t.uid(2)), '새이름true');
  perform t.reset();
end $$;

-- 7. 실제 역할로 호출
select t.invite(1);
grant execute on all functions in schema t to authenticated;
set role authenticated;
select t.eq('로그인 역할로 방식이 보인다', public.friend_state() #> '{invites,0,direct}', 'true'::jsonb);
select public.friend_cancel_invite((public.friend_state() #>> '{invites,0,id}')::uuid);
select t.eq('로그인 역할로 바로 연결하는 초대를 만든다', public.friend_create_direct_invite() ->> 'direct', 'true');
select t.fails('로그인 역할은 초대 방식을 고치지 못한다', 'update public.friend_invites set direct = true where true', '42501');
select t.fails('로그인 역할은 확인 값을 고치지 못한다', 'update public.friend_pairs set unseen_by = null where true', '42501');
reset role;
select t.reset();
\o
\echo 바로 연결 시나리오 통과
