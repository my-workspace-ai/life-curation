\set VERBOSITY terse
set client_min_messages = notice;
\o /dev/null
-- 1. 정상 흐름과 최소 노출 ------------------------------------------------------------
do $$
declare p uuid; r jsonb; own uuid;
begin
  own := t.save(1, '어니언 성수', 37.5446, 127.0587);
  perform t.save(1, '나만 저장한 곳', 37.55, 127.06);
  perform t.save(2, '어니언  성수', 37.5447, 127.0588);
  perform t.save(2, '친구만 저장한 곳', 37.56, 127.07);
  p := t.connect(1, 2);
  perform t.eq('둘 다 저장한 곳만 보인다', t.names(1, p), array['어니언 성수']);
  perform t.eq('친구에게는 친구가 저장한 표기로 보인다', t.names(2, p), array['어니언  성수']);
  perform t.login(1);
  r := public.friend_overlaps(p);
  perform t.eq('응답의 place_id는 내 장소다', r -> 'places' -> 0 ->> 'place_id', own::text);
  perform t.eq('친구의 회원 id가 응답 어디에도 없다', (r::text || public.friend_state()::text) like '%' || t.uid(2) || '%', false);
  perform t.eq('친구 화면 이름만 보인다', public.friend_state() -> 'friends' -> 0 ->> 'nickname', '친구2');
  perform t.reset();
end $$;

-- 2. 동의 없는 조회 -------------------------------------------------------------------
do $$
declare p uuid; i jsonb;
begin
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '어니언', 37.5446, 127.0587);
  perform t.member(3);
  p := t.connect(1, 2);
  perform t.login(3);
  perform t.fails('연결의 당사자가 아니면 NOT_FOUND', format('select public.friend_overlaps(%L)', p), 'NOT_FOUND');
  perform t.fails('남의 연결을 끊지 못한다', format('select public.friend_disconnect(%L)', p), 'NOT_FOUND');
  perform t.fails('남의 연결로 차단하지 못한다', format('select public.friend_block(%L, null)', p), 'NOT_FOUND');
  perform t.fails('없는 연결도 같은 오류', format('select public.friend_overlaps(%L)', gen_random_uuid()), 'NOT_FOUND');
  perform set_config('request.jwt.claim.sub', '', false);
  perform t.fails('비로그인 조회 거절', format('select public.friend_overlaps(%L)', p), '42501');
  -- 수락만 하고 확정 전
  perform t.reset();
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '어니언', 37.5446, 127.0587);
  perform t.login(1); perform public.friend_set_profile('가', false); i := public.friend_create_invite();
  perform t.login(2); perform public.friend_accept_invite(i ->> 'code', '나');
  perform t.eq('초대한 사람이 확정하기 전에는 연결이 없다', (select count(*) from public.friend_pairs), 0::bigint);
  perform t.eq('초대한 사람 화면에 확인 숫자가 없다', (select set_config('x.y', '', false) || (public.friend_state() ->> 'requests') from t.login(1)) like '%check_code%', false);
  perform t.reset();
end $$;

-- 3. 초대: 재사용, 만료, 가로채기, 취소, 자기 자신 -------------------------------------------
do $$
declare i jsonb; c jsonb; r jsonb; k integer; wrong text;
begin
  perform t.member(1); perform t.member(2); perform t.member(3);
  perform t.login(1);
  perform t.fails('이름을 정하기 전에는 초대할 수 없다', 'select public.friend_create_invite()', 'NICKNAME_REQUIRED');
  perform public.friend_set_profile('가', false); i := public.friend_create_invite();
  perform t.eq('초대 코드 원문을 저장하지 않는다', (select count(*) from public.friend_invites f where f::text like '%' || (i ->> 'code') || '%'), 0::bigint);
  perform t.eq('초대 코드는 80비트(32진수 16자)', (i ->> 'code') ~ '^[0-9A-HJKMNP-TV-Z]{16}$', true);
  perform t.fails('내 초대는 내가 수락할 수 없다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '가'), 'SELF_INVITE');
  perform t.fails('내 초대는 미리보기에서도 알린다', format('select public.friend_peek_invite(%L)', i ->> 'code'), 'SELF_INVITE');
  perform t.login(2); c := public.friend_accept_invite(lower(i ->> 'code'), '나');
  perform t.login(3);
  perform t.fails('한 번 수락한 초대는 다시 쓸 수 없다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '다'), 'NOT_FOUND');
  perform t.fails('수락한 초대는 미리보기도 안 된다', format('select public.friend_peek_invite(%L)', i ->> 'code'), 'NOT_FOUND');
  perform t.fails('제3자는 확정할 수 없다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', c ->> 'check_code'), 'NOT_FOUND');
  perform t.login(2);
  perform t.fails('수락한 사람이 스스로 확정할 수 없다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', c ->> 'check_code'), 'NOT_FOUND');
  perform t.login(1);
  wrong := lpad((((c ->> 'check_code')::integer + 1) % 10000)::text, 4, '0');
  for k in 1..4 loop r := public.friend_confirm_invite((i ->> 'id')::uuid, wrong); end loop;
  perform t.eq('확인 숫자가 다르면 연결하지 않고 남은 횟수를 준다', r, '{"result": "mismatch", "attempts_left": 1}'::jsonb);
  r := public.friend_confirm_invite((i ->> 'id')::uuid, wrong);
  perform t.eq('다섯 번 틀리면 초대가 끝난다', r, '{"result": "mismatch", "attempts_left": 0}'::jsonb);
  perform t.fails('끝난 초대는 맞는 숫자로도 확정할 수 없다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', c ->> 'check_code'), 'NOT_FOUND');
  perform t.eq('가로챈 사람과 연결되지 않았다', (select count(*) from public.friend_pairs), 0::bigint);
  -- 만료
  i := public.friend_create_invite();
  update public.friend_invites set expires_at = now() where id = (i ->> 'id')::uuid;
  perform t.login(2);
  perform t.fails('만료된 초대는 수락할 수 없다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '나'), 'NOT_FOUND');
  -- 수락 뒤 확정 기한 만료
  perform t.login(1); i := public.friend_create_invite();
  perform t.login(2); c := public.friend_accept_invite(i ->> 'code', '나');
  update public.friend_invites set expires_at = now() where id = (i ->> 'id')::uuid;
  perform t.login(1);
  perform t.fails('기한이 지난 수락은 확정할 수 없다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', c ->> 'check_code'), 'NOT_FOUND');
  -- 취소, 수락 취소
  i := public.friend_create_invite(); perform public.friend_cancel_invite((i ->> 'id')::uuid);
  perform t.login(2);
  perform t.fails('취소한 초대는 수락할 수 없다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '나'), 'NOT_FOUND');
  perform t.login(1); i := public.friend_create_invite();
  perform t.login(3); perform t.fails('남의 초대는 취소할 수 없다', format('select public.friend_cancel_invite(%L)', i ->> 'id'), 'NOT_FOUND');
  perform t.login(2); c := public.friend_accept_invite(i ->> 'code', '나'); perform public.friend_cancel_invite((i ->> 'id')::uuid);
  perform t.login(1);
  perform t.fails('수락한 사람이 물러나면 확정할 수 없다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', c ->> 'check_code'), 'NOT_FOUND');
  -- 상한
  delete from public.friend_invites;
  for k in 1..3 loop perform public.friend_create_invite(); end loop;
  perform t.fails('열린 초대는 3개까지', 'select public.friend_create_invite()', 'LIMIT_EXCEEDED');
  for k in 1..7 loop
    perform public.friend_cancel_invite((select id from public.friend_invites where status = 'open' limit 1));
    perform public.friend_create_invite();
  end loop;
  perform public.friend_cancel_invite((select id from public.friend_invites where status = 'open' limit 1));
  perform t.fails('취소해도 하루 10개를 넘지 못한다', 'select public.friend_create_invite()', 'LIMIT_EXCEEDED');
  -- 이름
  perform t.fails('보이지 않는 글자 이름 거절', format('select public.friend_set_profile(%L, false)', U&'\200B\200B'), 'BAD_REQUEST');
  perform t.fails('방향 바꾸는 글자 거절', format('select public.friend_set_profile(%L, false)', U&'\202Eabc'), 'BAD_REQUEST');
  perform t.fails('링크 거절', 'select public.friend_set_profile(''http://a.b'', false)', 'BAD_REQUEST');
  perform t.fails('13자 거절', format('select public.friend_set_profile(%L, false)', repeat('가', 13)), 'BAD_REQUEST');
  perform t.fails('줄바꿈 거절', format('select public.friend_set_profile(%L, false)', E'가\n나'), 'BAD_REQUEST');
  perform t.fails('null 거절', 'select public.friend_set_profile(null, false)', 'BAD_REQUEST');
  perform t.reset();
end $$;

-- 4. 떠보기 -------------------------------------------------------------------------
do $$
declare p uuid; k integer; n integer;
begin
  -- save_analysis를 직접 불러 만든 가짜
  perform t.save(1, '비밀 단골집', 37.5446, 127.0587);
  perform t.save(2, '비밀 단골집', 37.5446, 127.0587, '30 days', false, 'youtube:FORGED');
  p := t.connect(1, 2);
  perform t.eq('save_analysis를 직접 불러 저장한 곳은 비교하지 않는다', t.names(2, p), '{}'::text[]);
  perform t.reset();

  -- 캐시 게시물에 다른 장소를 끼워 넣기
  perform t.save(1, '비밀 단골집', 37.5446, 127.0587, '30 days', true, 'youtube:REAL1');
  perform t.save(2, '아무 가게', 37.6, 127.1, '30 days', true, 'youtube:REAL2');
  update public.places set place_name = '비밀 단골집', lat = 37.5446, lng = 127.0587 where user_id = t.uid(2);
  p := t.connect(1, 2);
  perform t.eq('실제 분석 게시물에 다른 장소를 넣어도 비교하지 않는다', t.names(2, p), '{}'::text[]);
  perform t.reset();

  -- 사전 적재: 상대 120곳을 그대로 저장한 뒤 초대
  for k in 1..120 loop
    perform t.save(1, '가게' || k, 37.5 + k * 0.01, 127, '30 days');
    perform t.save(2, '가게' || k, 37.5 + k * 0.01, 127, '30 days');
  end loop;
  p := t.connect(2, 1);
  perform t.eq('첫 공개는 10곳까지', cardinality(t.names(2, p)), 10);
  perform t.eq('첫 비교는 회원마다 100곳까지', (select count(*) from public.friend_compared where user_id = t.uid(2)), 100::bigint);
  perform t.eq('같은 주에 다시 봐도 늘지 않는다', cardinality(t.names(2, p)), 10);
  perform t.eq('상대도 같은 10곳을 본다', cardinality(t.names(1, p)), 10);
  perform t.next_week(p);
  perform t.eq('다음 주에 따라잡는 공개는 2곳까지', cardinality(t.names(2, p)), 12);
  -- 여러 주 몰아서
  update public.friend_pairs set last_batch_week = last_batch_week - 70 where id = p;
  perform t.eq('여러 주를 건너뛰어도 한 번치만 열린다', cardinality(t.names(2, p)), 14);
  -- 지우고 다시 채우기
  delete from public.places where user_id = t.uid(2);
  perform t.eq('지운 곳은 바로 사라진다', t.names(1, p), '{}'::text[]);
  delete from public.posts where user_id = t.uid(2);
  for k in 1..60 loop perform t.save(2, '가게' || k, 37.5 + k * 0.01, 127, '8 days'); end loop;
  perform t.eq('지우고 다시 저장해도 같은 주에는 비교하지 않는다', t.names(2, p), '{}'::text[]);
  perform t.next_week(p);
  perform t.names(2, p);
  perform t.eq('다음 주에 새로 비교하는 곳은 5곳까지', (select count(*) from public.friend_compared where user_id = t.uid(2)), 5::bigint);
  perform t.eq('다음 주에 드러나는 곳은 2곳까지', cardinality(t.names(2, p)), 2);
  -- 해제하고 다시 연결
  perform t.login(2); perform public.friend_disconnect(p);
  p := t.connect(2, 1);
  perform t.eq('다시 연결해도 첫 비교 100곳을 다시 주지 않는다', t.names(2, p), '{}'::text[]);
  perform t.reset();

  -- 이번 주에 저장한 곳은 다음 공개까지 비교하지 않는다
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '딴 곳', 37.6, 127.2);
  p := t.connect(1, 2);
  perform t.save(2, '어니언', 37.5446, 127.0587, '0 seconds');
  perform t.next_week(p);
  perform t.eq('이번 주에 저장한 곳은 비교하지 않는다', t.names(2, p), '{}'::text[]);
  -- 초대를 만든 뒤 저장한 곳은 첫 비교에서 뺀다
  perform t.reset();
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '어니언', 37.5446, 127.0587, '-1 hour');
  p := t.connect(1, 2);
  perform t.eq('초대 뒤에 저장한 곳은 첫 비교에서 빠진다', t.names(2, p), '{}'::text[]);
  perform t.reset();
end $$;

-- 5. 비교에서 빼는 곳 ------------------------------------------------------------------
do $$
declare p uuid; a uuid; b uuid; c uuid;
begin
  a := t.save(1, '우리집', 37.5446, 127.0587); perform t.save(2, '우리집', 37.5446, 127.0587);
  perform t.login(1);
  perform public.update_place(a, '{"place_name": "우리집", "lat": 37.5446, "lng": 127.0587}', 'https://map.naver.com/x', 'https://map.kakao.com/x');
  b := t.save(1, '다녀온 곳', 37.6, 127.0); perform t.save(2, '다녀온 곳', 37.6, 127.0);
  perform t.login(1); perform public.set_place_visit(b, true, null);
  perform t.save(1, '끝난 팝업', 37.7, 127.0); perform t.save(2, '끝난 팝업', 37.7, 127.0);
  update public.places set ends_on = current_date - 2 where place_name = '끝난 팝업';
  perform t.save(1, '숨긴 곳', 37.8, 127.0); perform t.save(2, '숨긴 곳', 37.8, 127.0);
  c := t.save(1, '숨긴 곳', 37.8, 127.0, '30 days', true, 'youtube:dup');
  perform t.login(1); perform public.friend_set_place_excluded(c, true);
  perform t.save(1, '보이는 곳', 37.9, 127.0); perform t.save(2, '보이는 곳', 37.9, 127.0);
  p := t.connect(1, 2);
  perform t.eq('고친 장소·다녀온 곳·끝난 곳·숨긴 가게(다른 영상 포함)를 뺀다', t.names(2, p), array['보이는 곳']);
  -- 공개된 뒤
  a := (select id from public.places where user_id = t.uid(1) and place_name = '보이는 곳');
  perform t.login(1); perform public.friend_set_place_excluded(a, true);
  perform t.eq('공개된 곳을 숨기면 상대에게서 바로 사라진다', t.names(2, p), '{}'::text[]);
  perform t.login(1); perform public.friend_set_place_excluded(a, false);
  perform t.eq('다시 넣어도 다음 월요일까지는 보이지 않는다', t.names(2, p), '{}'::text[]);
  perform t.eq('다시 넣은 사람도 먼저 볼 수 없다', t.names(1, p), '{}'::text[]);
  update public.friend_hidden_places set until = now() where until is not null;
  perform t.eq('월요일이 지나면 다시 보인다', t.names(2, p), array['보이는 곳']);
  perform t.login(1); perform public.update_place(a, '{"place_name": "새 이름", "lat": 37.9, "lng": 127.0}', 'https://map.naver.com/x', 'https://map.kakao.com/x');
  perform t.eq('공개된 곳을 고치면 바로 사라진다', t.names(2, p), '{}'::text[]);
  perform t.login(2);
  perform t.fails('남의 장소는 숨기지 못한다', format('select public.friend_set_place_excluded(%L, true)', a), 'NOT_FOUND');
  perform t.reset();
end $$;

-- 6. 해제, 차단, 잠시 멈추기 -------------------------------------------------------------
do $$
declare p uuid; i jsonb; s1 jsonb; s2 jsonb; b uuid;
begin
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '어니언', 37.5446, 127.0587);
  p := t.connect(1, 2);
  perform t.names(1, p);
  -- 멈추기
  perform t.login(1); perform public.friend_set_profile('친구1', true);
  perform t.eq('멈추면 상대에게 겹친 곳이 없다', t.names(2, p), '{}'::text[]);
  perform t.eq('멈춘 사람도 겹친 곳을 볼 수 없다', t.names(1, p), '{}'::text[]);
  perform t.eq('멈춰도 친구 목록에는 남는다', jsonb_array_length((select public.friend_state() from t.login(2)) -> 'friends'), 1);
  perform t.login(2);
  perform t.eq('상대 응답에 멈춤 여부가 없다', public.friend_state() -> 'friends' -> 0 ? 'paused', false);
  perform t.login(1); perform public.friend_set_profile('친구1', false);
  perform t.eq('멈춤을 풀어도 다음 월요일까지 숨긴 사람만 먼저 볼 수 없다', t.names(1, p), '{}'::text[]);
  update public.friend_profiles set hidden_until = now();
  perform t.eq('월요일이 지나면 양쪽에 보인다', t.names(2, p), array['어니언']);
  -- 해제
  perform t.login(1); perform public.friend_disconnect(p);
  perform t.login(2);
  perform t.fails('해제 직후 조회 거절', format('select public.friend_overlaps(%L)', p), 'NOT_FOUND');
  s1 := public.friend_state();
  perform t.eq('해제하면 목록에서 사라진다', s1 -> 'friends', '[]'::jsonb);
  perform t.eq('해제하면 겹친 곳과 비교 기록을 지운다', (select count(*) from public.friend_matches) + (select count(*) from public.friend_compared), 0::bigint);
  -- 차단: 해제와 구분되지 않는다
  p := t.connect(1, 2);
  perform t.login(1); perform public.friend_block(p, null);
  perform t.login(2); s2 := public.friend_state();
  perform t.eq('상대 응답은 해제와 차단이 같다', s2 - 'next_batch_at', s1 - 'next_batch_at');
  perform t.fails('차단 직후 조회 거절', format('select public.friend_overlaps(%L)', p), 'NOT_FOUND');
  -- 차단한 사람의 초대를 차단당한 사람이 쓰지 못한다, 반대도
  perform t.login(1); i := public.friend_create_invite();
  perform t.login(2); perform t.fails('차단당한 사람은 초대를 쓸 수 없다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '나'), 'NOT_FOUND');
  perform t.fails('차단당한 사람은 미리보기도 못 한다', format('select public.friend_peek_invite(%L)', i ->> 'code'), 'NOT_FOUND');
  i := public.friend_create_invite();
  perform t.login(1); perform t.fails('차단한 사람도 상대 초대를 쓸 수 없다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '가'), 'NOT_FOUND');
  b := (public.friend_state() -> 'blocks' -> 0 ->> 'id')::uuid;
  perform t.login(2); perform t.fails('차단당한 사람은 풀 수 없다', format('select public.friend_unblock(%L)', b), 'NOT_FOUND');
  perform t.eq('차단당한 사람에게 차단 목록이 보이지 않는다', public.friend_state() -> 'blocks', '[]'::jsonb);
  perform t.login(1); perform public.friend_unblock(b);
  perform t.eq('차단을 풀어도 연결이 되살아나지 않는다', public.friend_state() -> 'friends', '[]'::jsonb);
  -- 수락 뒤 확정 전 차단
  i := public.friend_create_invite();
  perform t.login(2); s2 := public.friend_accept_invite(i ->> 'code', '나');
  perform t.login(1); perform public.friend_block(null, (i ->> 'id')::uuid);
  perform t.fails('차단한 요청은 확정할 수 없다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', s2 ->> 'check_code'), 'NOT_FOUND');
  perform t.reset();
end $$;

-- 6-1. 초대 안내: 이미 연결된 사실은 목록에 보이는 동안만 알리고 끊김은 새 초대, 차단·정지·만료는 같은 NOT_FOUND ---------------
do $$
declare p uuid; i jsonb; s text;
begin
  p := t.connect(1, 2);
  perform t.login(1); i := public.friend_create_invite();
  perform t.login(2);
  s := format('select public.friend_peek_invite(%L)', i ->> 'code');
  perform t.fails('연결된 친구의 초대는 미리보기에서 알린다', s, 'ALREADY_FRIENDS');
  perform t.fails('연결된 친구의 초대는 수락에서 알린다', format('select public.friend_accept_invite(%L, %L)', i ->> 'code', '나'), 'ALREADY_FRIENDS');
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(1);
  perform t.fails('정지된 친구의 초대는 연결 사실을 알리지 않는다', s, 'NOT_FOUND');
  update auth.users set banned_until = null where id = t.uid(1);
  update public.friend_invites set expires_at = now() - interval '1 second' where id = (i ->> 'id')::uuid;
  perform t.fails('연결된 친구의 만료된 초대', s, 'NOT_FOUND');
  perform t.login(1); perform t.fails('내 만료된 초대', s, 'NOT_FOUND');
  perform public.friend_disconnect(p); i := public.friend_create_invite();
  perform t.login(2);
  perform t.eq('상대가 끊은 뒤의 초대는 처음 받은 초대와 같다', public.friend_peek_invite(i ->> 'code') ->> 'nickname', '친구1');
  perform t.login(1); perform public.friend_block(p, null);
  perform t.login(2);
  perform t.fails('차단한 뒤의 초대는 없는 초대와 같다', format('select public.friend_peek_invite(%L)', i ->> 'code'), 'NOT_FOUND');
  perform t.reset();
end $$;

-- 7. 탈퇴, 정지, 익명 -------------------------------------------------------------------
do $$
declare p uuid; i jsonb; c jsonb; r jsonb;
begin
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '어니언', 37.5446, 127.0587);
  p := t.connect(1, 2);
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(2);
  perform t.login(1);
  perform t.fails('정지된 친구의 겹친 곳은 보이지 않는다', format('select public.friend_overlaps(%L)', p), 'NOT_FOUND');
  perform t.eq('정지된 친구는 목록에 없다', public.friend_state() -> 'friends', '[]'::jsonb);
  perform t.login(2);
  perform t.fails('정지된 회원은 남은 토큰으로 조회할 수 없다', format('select public.friend_overlaps(%L)', p), '42501');
  perform t.fails('정지된 회원은 초대할 수 없다', 'select public.friend_create_invite()', '42501');
  update auth.users set banned_until = null, deleted_at = now() where id = t.uid(2);
  perform t.login(1);
  perform t.fails('소프트 삭제된 친구도 같다', format('select public.friend_overlaps(%L)', p), 'NOT_FOUND');
  update auth.users set deleted_at = null where id = t.uid(2);
  delete from auth.users where id = t.uid(2);
  perform t.eq('탈퇴하면 연결·비교·겹친 곳이 모두 지워진다', (select count(*) from public.friend_pairs) + (select count(*) from public.friend_matches) + (select count(*) from public.friend_compared), 0::bigint);
  insert into auth.users (id, is_anonymous) values (t.uid(9), true);
  perform t.login(9);
  perform t.fails('익명 로그인은 쓸 수 없다', 'select public.friend_set_profile(''가'', false)', '42501');
  -- 수락 뒤 확정 전 정지
  perform t.member(3);
  perform t.login(1); i := public.friend_create_invite();
  perform t.login(3); c := public.friend_accept_invite(i ->> 'code', '다');
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(3);
  perform t.login(1);
  perform t.fails('정지된 사람의 수락은 확정할 수 없다', format('select public.friend_confirm_invite(%L, %L)', i ->> 'id', c ->> 'check_code'), 'NOT_FOUND');
  perform t.reset();
  -- 정지된 동안 끊으면 정지가 풀려도 되살아나지 않는다. 이미 끊긴 연결을 끊어도 같은 응답이라 정지 여부를 알 수 없다
  perform t.save(1, '어니언', 37.5446, 127.0587); perform t.save(2, '어니언', 37.5446, 127.0587);
  p := t.connect(1, 2);
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(2);
  perform t.login(1); perform public.friend_disconnect(p); perform public.friend_disconnect(p);
  update auth.users set banned_until = null where id = t.uid(2);
  perform t.eq('정지된 동안 끊은 연결은 되살아나지 않는다', public.friend_state() -> 'friends', '[]'::jsonb);
  perform t.eq('상대에게도 되살아나지 않는다', (select public.friend_state() from t.login(2)) -> 'friends', '[]'::jsonb);
  perform t.reset();
end $$;

-- 8. 같은 가게 판정 --------------------------------------------------------------------
do $$
declare same text := 'select public.friend_same_place(%L, %L, %L, %L, %L, %L, %L, %L)'; v boolean;
begin
  perform t.eq('띄어쓰기·전각·기호 무시', public.friend_same_place('ＣＡＦＥ 어니언!', null, 37.5, 127, 'cafe어니언', null, 37.5, 127), true);
  perform t.eq('도로명 번호가 같으면 80m 안', public.friend_same_place('어니언', '서울 성동구 왕십리로 83', 37.5, 127, '어니언', '성동구 왕십리로 83', 37.5006, 127), true);
  perform t.eq('번호를 모르면 50m 안', public.friend_same_place('어니언', null, 37.5, 127, '어니언', null, 37.5004, 127), true);
  perform t.eq('번호를 모르고 50m 밖', public.friend_same_place('어니언', null, 37.5, 127, '어니언', null, 37.5006, 127), false);
  perform t.eq('80m 밖은 다른 곳', public.friend_same_place('어니언', null, 37.5, 127, '어니언', null, 37.501, 127), false);
  perform t.eq('지점 이름이 다르면 다른 곳', public.friend_same_place('스타벅스 성수점', null, 37.5, 127, '스타벅스 성수역점', null, 37.5, 127), false);
  perform t.eq('한쪽만 지점 이름이 있으면 40m 안만', public.friend_same_place('어니언 성수점', null, 37.5, 127, '어니언', null, 37.5002, 127), true);
  perform t.eq('한쪽만 지점 이름이 있고 40m 밖', public.friend_same_place('어니언 성수점', null, 37.5, 127, '어니언', null, 37.5005, 127), false);
  perform t.eq('지점 이름이 없는 체인은 주소로 확인하지 못하면 다른 곳', public.friend_same_place('스타벅스', null, 37.5, 127, '스타벅스', null, 37.5, 127), false);
  perform t.eq('체인도 도로명 번호가 같으면 같은 곳', public.friend_same_place('스타벅스', '서울 성동구 왕십리로 83', 37.5, 127, '스타벅스', '서울특별시 성동구 왕십리로 83 1층', 37.5, 127), true);
  perform t.eq('도로명 번호가 다르면 다른 곳', public.friend_same_place('어니언', '서울 성동구 왕십리로 83', 37.5, 127, '어니언', '서울 성동구 왕십리로 91', 37.5, 127), false);
  perform t.eq('지점 이름이 없는 체인은 도로명 번호가 같아도 20m 안만', public.friend_same_place('GS25', '서울 강남구 영동대로 513', 37.5, 127, 'GS25', '서울 강남구 영동대로 513', 37.50027, 127), false);
  perform t.eq('흔한 이름은 비교하지 않는다', public.friend_same_place('카페', null, 37.5, 127, '카페', null, 37.5, 127), false);
  perform t.eq('포함 관계는 같은 곳이 아니다', public.friend_same_place('카페 어니언', null, 37.5, 127, '어니언', null, 37.5, 127), false);
  perform t.eq('보이지 않는 글자가 있으면 비교하지 않는다', public.friend_same_place(U&'어니\200B언', null, 37.5, 127, '어니언', null, 37.5, 127), false);
  -- 독립 검증에서 찾은 오판
  for v in select public.friend_same_place(x.a, x.r1, 37.5, 127, x.b, x.r2, 37.50004, 127) from (values
    ('한우마을 정육점', '한우마을', null, null), ('을지로 만두점', '을지로', null, null), ('신라 면세점', '신라', null, null), ('교보 문구점', '교보', null, null),
    ('스타벅스 DT', '스타벅스 DT', null, null), ('스타벅스 커피', '스타벅스 커피', null, null), ('공차', '공차', null, null), ('카페 A', '카페 A+', null, null),
    ('Кофе хауз 12', 'Дом 12', null, null), ('Thé 88', 'Th 88', null, null),
    ('밥집', '밥집', '강남대로 102길 30', '강남대로 102길 12'), ('스타벅스', '스타벅스', '종로 3가 10', '종로 3가 99')) x (a, b, r1, r2) loop
    perform t.eq('오판 사례', v, false);
  end loop;
  for v in select public.friend_same_place(x.a, null, 37.5, 127, x.b, null, 37.50004, 127) from (values
    ('소품샵', '소품샵'), ('포장마차', '포장마차'), ('떡볶이', '떡볶이'), ('편의점', '편의점'), ('푸드트럭', '푸드트럭'), ('cafe', 'CAFE'), ('The Coffee', 'the coffee'), ('wine bar', 'WINE BAR'),
    ('성수 카페', '성수 카페'), ('성수동 소품샵', '성수동 소품샵'), ('성수 팝업', '성수 팝업'), ('홍대 와인바', '홍대 와인바'), ('Seongsu Cafe', 'seongsu cafe'), ('강남역 맛집', '강남역 맛집'), ('더현대 팝업', '더현대 팝업'),
    ('인생네컷', '인생네컷'), ('인생네컷 성수', '인생네컷 성수'), ('무신사 스토어', '무신사 스토어'), ('무신사 스탠다드', '무신사 스탠다드'), ('포토이즘박스', '포토이즘박스'), ('유니클로', '유니클로'), ('Starbucks', 'starbucks'), ('성수 올리브영', '성수 올리브영'),
    ('난포', '난포 2호점'), ('난포 1호점', '난포'), ('난포 본점', '난포 2호점'), ('난포 1호점', '난포 2호점'),
    ('A&B 커피', 'AB 커피'), ('1/2 바', '12 바'), ('1.5 바', '15 바'), ('1 2 바', '12 바'), ('C# 바', 'C 바'), ('A-B 서점', 'A/B 서점')) x (a, b) loop
    perform t.eq('흔한 이름·체인·호점·기호 오판', v, false);
  end loop;
  perform t.eq('기호까지 같은 이름', public.friend_same_place('A&B 커피', null, 37.5, 127, 'a&b커피', null, 37.5, 127), true);
  perform t.eq('양쪽 호점이 같다', public.friend_same_place('난포 2호점', null, 37.5, 127, '난포2호점', null, 37.5, 127), true);
  perform t.eq('흔한 말이 들어가도 고유한 이름이면 비교한다', public.friend_same_place('어니언 카페 성수', null, 37.5, 127, '어니언 카페 성수', null, 37.5, 127), true);
  perform t.eq('띄어 쓴 도로명과 붙여 쓴 도로명은 같다', public.friend_road_no('서울 강남구 강남대로 102길 30'), public.friend_road_no('강남대로102길 30'));
  perform t.eq('좌표가 없으면 비교하지 않는다', public.friend_same_place('어니언', null, null, null, '어니언', null, 37.5, 127), false);
end $$;
do $$
declare p uuid;
begin
  perform t.save(1, '어니언', 37.5, 127);
  perform t.save(2, '어니언', 37.5004, 127); perform t.save(2, '어니언', 37.4996, 127);
  p := t.connect(1, 2);
  perform t.eq('상대의 서로 다른 두 곳과 맞으면 애매하므로 뺀다', t.names(1, p), '{}'::text[]);
  perform t.reset();
  perform t.save(1, '어니언', 37.5, 127); perform t.save(1, '어니언', 37.5, 127, '20 days', true, 'youtube:again');
  perform t.save(2, '어니언', 37.5, 127);
  p := t.connect(1, 2);
  perform t.eq('같은 가게를 두 번 저장해도 한 번만 보인다', t.names(1, p), array['어니언']);
  perform t.next_week(p);
  perform t.eq('다음 주에도 한 번만 보인다', t.names(1, p), array['어니언']);
  perform t.reset();
end $$;

-- 8-1. 숨기기 (독립 검증 회귀) ----------------------------------------------------------------
do $$
declare a uuid; b uuid; c uuid; p uuid; x jsonb;
begin
  a := t.save(1, '오후의빛 성수점', 37.5, 127); perform t.save(1, '오후의빛성수점', 37.5, 127, '20 days', true, 'youtube:other');
  perform t.save(2, '오후의빛성수점', 37.5, 127);
  perform t.login(1); perform public.friend_set_place_excluded(a, true);
  p := t.connect(1, 2);
  perform t.eq('띄어쓰기만 다른 저장도 함께 숨는다', t.names(2, p), '{}'::text[]);
  perform t.reset();
  a := t.save(1, '집앞', 37.5, 127); b := t.save(1, '집앞', 37.5022, 127); c := t.save(1, '집앞', 37.5044, 127);
  perform t.login(1); perform public.friend_set_place_excluded(b, true); perform public.friend_set_place_excluded(c, true);
  perform t.eq('하나 더 숨겨도 다른 곳이 풀리지 않는다', (select count(*) from jsonb_array_elements(public.friend_candidates()) e where (e ->> 'excluded')::boolean), 3::bigint);
  perform public.friend_set_place_excluded(c, false); update public.friend_hidden_places set until = now() where until is not null;
  perform t.eq('한쪽을 다시 넣어도 반대쪽은 숨은 채다', (select (e ->> 'excluded')::boolean from jsonb_array_elements(public.friend_candidates()) e where e ->> 'place_id' = a::text), true);
  perform public.set_place_visit(a, true, null);
  perform t.eq('숨긴 뒤 다녀와도 다시 넣을 수 있다', exists (select 1 from jsonb_array_elements(public.friend_candidates()) e where e ->> 'place_id' = a::text), true);
  perform t.reset();
  -- 응답에 친구의 접속 시각이 없다
  perform t.save(1, '어니언', 37.5, 127); perform t.save(2, '어니언', 37.5, 127);
  p := t.connect(1, 2); perform t.login(2);
  perform t.eq('응답에 공개·연결·수락 시각이 없다', (public.friend_overlaps(p)::text || public.friend_state()::text) ~ 'revealed_at|connected_at|accepted_at', false);
  -- 상대가 먼저 끊어도 차단할 수 있다
  perform public.friend_disconnect(p); perform t.login(1);
  x := public.friend_state() -> 'past';
  perform t.eq('끊긴 연결이 지난 연결에 남는다', x -> 0 ->> 'nickname', '친구2');
  perform t.login(2); perform public.friend_set_profile('새이름', false); perform t.login(1);
  perform t.eq('끊은 뒤에 바꾼 이름은 보이지 않는다', public.friend_state() -> 'past' -> 0 ->> 'nickname', '친구2');
  perform public.friend_block(p, null);
  perform t.eq('차단 목록에도 끊긴 때의 이름', public.friend_state() -> 'blocks' -> 0 ->> 'nickname', '친구2');
  perform t.eq('차단하면 지난 연결에서 빠진다', public.friend_state() -> 'past', '[]'::jsonb);
  perform t.reset();
  -- 주소만 바꿔 넣은 저장
  perform t.save(1, '밥집', 37.5, 127, '30 days', true, 'youtube:addr', '왕십리로 83');
  perform t.login(1); perform t.reset();
end $$;
do $$
declare p uuid;
begin
  perform t.save(1, '밥집', 37.5, 127, '30 days', true, 'youtube:addr', '왕십리로 83');
  perform t.save(2, '밥집', 37.5, 127, '30 days', false, 'youtube:addr', '왕십리로 91');
  p := t.connect(1, 2);
  perform t.eq('주소를 바꿔 넣은 저장은 증거가 없다', (select count(*) from public.friend_compared where user_id = t.uid(2)), 0::bigint);
  perform t.reset();
end $$;

-- 8-2. 유효하지 않은 좌표로 상대의 화면을 막는 시도 -----------------------------------------------
do $$
declare p uuid; x uuid; v jsonb; k text;
begin
  foreach k in array array['1e300', '1e200', '-1e308', '"Infinity"', '"-Infinity"', '"NaN"', '95', '-90.0001', '5e-324', '1e-200'] loop
    perform t.save(1, '온량밥집', 37.5, 127); perform t.save(2, '온량밥집', 37.5, 127);
    perform t.save(1, '난포밥집', 37.6, 127); perform t.save(2, '난포밥집', 37.6, 127);
    perform t.save(3, '온량밥집', 37.5, 127);
    p := t.connect(1, 2); perform t.connect(2, 3);
    perform t.login(1);
    perform public.save_analysis('youtube:evil', 'https://youtu.be/x', 'youtube', 'c', null, null,
      format('[{"place_name": "온량밥집", "lat": %s, "lng": %s, "naver_map_url": "https://map.naver.com/", "kakao_map_url": "https://map.kakao.com/"}]', k, case when k ~ 'e-' then '5e-324' else '127' end)::jsonb);
    select pl.id into x from public.places pl join public.posts po on po.id = pl.post_id where po.post_key = 'youtube:evil';
    perform public.friend_set_place_excluded(x, true);
    if k !~ 'e-' then
      perform t.eq('좌표 ' || k || '로 숨겨도 같은 이름의 장소가 드러나지 않는다', t.names(2, p), array['난포밥집']);
    end if;
    perform t.login(2);
    v := public.friend_state();
    perform t.eq('좌표 ' || k || ' 뒤에도 상대가 목록을 연다', jsonb_array_length(v -> 'friends'), 2);
    perform public.friend_candidates();
    update public.friend_pairs set last_batch_week = last_batch_week - 7;
    perform public.friend_overlaps(p);
    perform t.login(1); perform public.friend_overlaps(p); perform public.friend_candidates();
    -- 숨기기를 풀 수 있다
    perform public.friend_set_place_excluded(x, false);
    update public.friend_hidden_places set until = now() where until is not null;
    perform t.next_week(p);
    perform t.eq('좌표 ' || k || ' 숨기기를 푼다', t.names(2, p), array['난포밥집', '온량밥집']);
    perform t.login(2); perform public.friend_disconnect(p);
    perform t.reset();
  end loop;
  -- 좌표가 없는 저장도 이름으로 숨긴다
  perform t.save(1, '온량밥집', 37.5, 127); x := t.save(1, '온량밥집', null, null, '30 days', false, 'youtube:nogeo'); perform t.save(2, '온량밥집', 37.5, 127);
  perform t.login(1); perform public.friend_set_place_excluded(x, true);
  p := t.connect(1, 2);
  perform t.eq('좌표가 없는 저장을 숨겨도 드러나지 않는다', t.names(2, p), '{}'::text[]);
  perform t.reset();
  x := t.save(1, '집앞', null, null, '30 days', false, 'youtube:nogeo'); perform t.save(1, '집앞', 37.5, 127); perform t.save(1, '집앞', 37.7, 127);
  perform t.login(1); perform public.friend_set_place_excluded(x, true);
  perform public.friend_set_place_excluded((select pl.id from public.places pl where pl.user_id = t.uid(1) and pl.lat = 37.5), false);
  update public.friend_hidden_places set until = now() where until is not null;
  perform t.eq('이름으로 함께 숨긴 곳은 하나를 다시 넣어도 나머지가 숨은 채다', (select count(*) from jsonb_array_elements(public.friend_candidates()) e where (e ->> 'excluded')::boolean), 1::bigint);
  perform t.member(1);
  perform t.fails('숨긴 장소의 좌표는 범위 안만', format('insert into public.friend_hidden_places (user_id, key, lat, lng) values (%L, %L, %L, 127)', t.uid(1), 'x', 'NaN'), '23514');
  perform t.reset();
  -- 분석 증거가 있어도 유효하지 않은 좌표는 비교하지 않는다
  perform t.save(1, '온량밥집', 95, 127); perform t.save(2, '온량밥집', 95, 127);
  p := t.connect(1, 2);
  perform t.eq('유효하지 않은 좌표는 비교 대상이 아니다', (select count(*) from public.friend_compared), 0::bigint);
  perform t.login(1);
  perform t.eq('판정 함수도 거절한다', public.friend_same_place('밥집', null, 'Infinity', 127, '밥집', null, 'Infinity', 127) or public.friend_same_place('온량밥집', null, 1e308, 127, '온량밥집', null, -1e308, 127), false);
  perform t.reset();
end $$;
-- 친구 한 명의 계산이 실패해도 목록을 연다 (앞으로 생길 다른 원인까지 포함)
do $$
declare p uuid; v_def text := pg_get_functiondef('public.friend_visible_matches(uuid, uuid[])'::regprocedure);
begin
  perform t.save(1, '어니언', 37.5, 127); perform t.save(2, '어니언', 37.5, 127); perform t.save(3, '어니언', 37.5, 127);
  p := t.connect(1, 2); perform t.connect(1, 3);
  alter function public.friend_visible_matches(uuid, uuid[]) rename to friend_visible_matches_real;
  execute format('create function public.friend_visible_matches(p_pair uuid, p_only uuid[] default null) returns table (place_a uuid, place_b uuid, week date) language plpgsql set search_path = '''' as $f$ begin
    if p_pair = %L then raise exception using errcode = ''22003''; end if; return query select * from public.friend_visible_matches_real(p_pair); end $f$', p);
  perform t.login(1);
  perform t.eq('한 친구의 계산 실패가 다른 친구로 번지지 않는다', (select jsonb_agg(e -> 'overlap_count' order by (e -> 'overlap_count')) from jsonb_array_elements(public.friend_state() -> 'friends') e), '[0, 1]'::jsonb);
  drop function public.friend_visible_matches(uuid, uuid[]);
  alter function public.friend_visible_matches_real(uuid, uuid[]) rename to friend_visible_matches;
  perform t.reset();
end $$;

-- 8-3. 겹친 수로 상대의 접속 시각을 알 수 없다 ----------------------------------------------------
do $$
declare p uuid; k integer;
begin
  perform t.save(1, '어니언', 37.5, 127); perform t.save(2, '어니언', 37.5, 127);
  p := t.connect(1, 2);
  perform t.login(1);
  perform t.eq('연결 직후 겹친 수', public.friend_state() #>> '{friends,0,overlap_count}', '1');
  for k in 1..2 loop perform t.save(1, '새곳' || k, 38 + k * 0.01, 127, '20 days'); perform t.save(2, '새곳' || k, 38 + k * 0.01, 127, '20 days'); end loop;
  perform t.next_week(p);
  update public.friend_matches set week = week - 7; update public.friend_pairs set seen_a = seen_a - 7, seen_b = seen_b - 7;
  perform t.eq('상대가 이번 주 목록을 연다', cardinality(t.names(2, p)), 3);
  perform t.login(1);
  perform t.eq('내가 열기 전에는 겹친 수가 그대로다', public.friend_state() #>> '{friends,0,overlap_count}', '1');
  perform t.login(2);
  perform t.eq('연 사람의 겹친 수는 바뀐다', public.friend_state() #>> '{friends,0,overlap_count}', '3');
  perform t.eq('내가 열면 바뀐다', cardinality(t.names(1, p)), 3);
  perform t.eq('연 뒤의 겹친 수', public.friend_state() #>> '{friends,0,overlap_count}', '3');
  perform t.reset();
end $$;

-- 9. 권한 -------------------------------------------------------------------------
do $$
declare r record; v_role text;
begin
  for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'friend\_%' loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      perform t.eq(r.tablename || ' ' || v_role || ' 직접 접근 없음', has_table_privilege(v_role, 'public.' || r.tablename, 'select, insert, update, delete'), false);
    end loop;
    perform t.eq(r.tablename || ' RLS', (select relrowsecurity from pg_class where oid = ('public.' || r.tablename)::regclass), true);
  end loop;
  for r in select p.oid, p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'friend\_%' loop
    perform t.eq(r.proname || ' search_path 고정', r.proconfig @> array['search_path=""'], true);
    -- 로그아웃한 기기는 세션이 없으므로 기기 키로 등록을 지우는 함수만 anon이 실행한다
    perform t.eq(r.proname || ' anon 실행', has_function_privilege('anon', r.oid, 'execute'), r.proname = 'friend_unregister_push');
    perform t.eq(r.proname || ' authenticated 실행 = 공개 목록',
      has_function_privilege('authenticated', r.oid, 'execute'),
      r.proname = any (array['friend_set_profile', 'friend_create_invite', 'friend_cancel_invite', 'friend_peek_invite', 'friend_accept_invite', 'friend_confirm_invite',
        'friend_disconnect', 'friend_block', 'friend_unblock', 'friend_candidates', 'friend_set_place_excluded', 'friend_state', 'friend_overlaps',
        'friend_saved_overlaps', 'friend_ack_notices', 'friend_set_alert', 'friend_register_push', 'friend_push_registered', 'friend_unregister_push', 'friend_create_direct_invite', 'friend_join_invite', 'friend_ack_friends', 'friend_invite_candidates']));
    perform t.eq(r.proname || ' service_role 실행 = 발송 목록', has_function_privilege('service_role', r.oid, 'execute'),
      r.proname = any (array['friend_alert_ran', 'friend_alert_prepare', 'friend_alert_compare', 'friend_alert_finish', 'friend_alert_claim', 'friend_alert_result', 'friend_alert_tickets', 'friend_public_invite']));
  end loop;
  -- 다른 회원의 원본 행은 여전히 못 읽는다
  perform t.save(1, '어니언', 37.5, 127); perform t.save(2, '어니언', 37.5, 127); perform t.connect(1, 2); perform t.login(1);
end $$;
grant execute on all functions in schema t to authenticated;
set role authenticated;
select t.eq('연결해도 친구의 places 원본은 읽을 수 없다', (select count(*) from public.places where user_id <> t.uid(1)), 0::bigint);
select t.eq('로그인 역할로 상태를 조회할 수 있다', jsonb_array_length(public.friend_state() -> 'friends'), 1);
reset role;
select t.reset();

-- 10. 친구 수 상한, 증거가 캐시 원문을 담지 않음 -----------------------------------------------
do $$
declare k integer; i jsonb; c jsonb;
begin
  for k in 2..11 loop
    update public.friend_invites set created_at = created_at - interval '2 days';
    perform t.connect(1, k);
  end loop;
  perform t.login(1);
  perform t.eq('친구 10명', jsonb_array_length(public.friend_state() -> 'friends'), 10);
  perform t.fails('친구는 10명까지', 'select public.friend_create_invite()', 'LIMIT_EXCEEDED');
  perform t.eq('증거 테이블은 해시만 담는다', (select array_agg(column_name::text order by column_name) from information_schema.columns where table_name = 'friend_place_evidence'), array['hash']);
  -- 캐시 장소 형식이 이상해도 캐시 쓰기가 실패하지 않는다
  insert into public.analyze_cache (key, platform, version, payload, expires_at) values ('youtube:odd', 'youtube', '1', '{"places": [{"place_name": 3, "lat": "x"}, null, 5, {"place_name": "a", "lat": 1e999, "lng": 1}]}', now());
  insert into public.analyze_cache (key, platform, version, payload, expires_at) values ('youtube:odd2', 'youtube', '1', '{"places": {}}', now());
  perform t.reset();
end $$;
set role service_role;
insert into public.analyze_cache (key, platform, version, payload, expires_at) values ('youtube:svc', 'youtube', '1', '{"places": [{"place_name": "서버", "lat": 37.5, "lng": 127}]}', now());
update public.analyze_cache set payload = '{"places": [{"place_name": "서버2", "lat": 37.5, "lng": 127}]}' where key = 'youtube:svc';
reset role;
select t.eq('service_role의 캐시 쓰기가 증거를 남긴다', (select count(*) from public.friend_place_evidence), 2::bigint);
delete from public.analyze_cache;
select t.eq('캐시가 지워져도 증거는 남는다', (select count(*) from public.friend_place_evidence), 2::bigint);
\o
\echo 모든 시나리오 통과
