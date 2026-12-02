\set VERBOSITY terse
set client_min_messages = notice;
\o /dev/null
-- 1. 정상 흐름: 저장한 사람은 바로, 친구는 저녁에 ------------------------------------------------
do $$
declare p uuid; x uuid; r jsonb; e jsonb;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5);
  p := t.pair(1, 2); perform t.push(2); perform t.push(1);
  x := t.put(1, '온량', 37.5);
  perform t.eq('저장한 사람에게 바로 보인다', t.notice(1, (select post_id from public.places where id = x)), array['친구2:온량']);
  perform t.eq('같은 게시물을 다시 물어도 같다', t.notice(1, (select post_id from public.places where id = x)), array['친구2:온량']);
  perform t.eq('본 안내는 다음에 앱을 열 때 나오지 않는다', t.notice(1), '{}'::text[]);
  perform t.login(1); r := public.friend_saved_overlaps((select post_id from public.places where id = x));
  perform t.eq('응답에 친구의 장소 id·회원 id·시각이 없다', r::text ~ (t.uid(2)::text || '|_at|saved') or r::text like '%' || (select id from public.places where user_id = t.uid(2)) || '%', false);
  perform t.eq('저장한 사람의 목록에 바로 있다', t.names(1, p), array['온량']);
  perform t.eq('친구는 저녁 전에 볼 수 없다', t.names(2, p), '{}'::text[]);
  perform t.eq('친구의 겹친 수도 저녁 전에는 그대로다', (select public.friend_state() from t.login(2)) #>> '{friends,0,overlap_count}', '0');
  perform t.eq('낮에는 보내지 않는다', t.evening(), '{}'::text[]);
  perform t.at('2026-12-02 18:59:59');
  perform t.eq('19시 전에는 친구 목록에 없다', t.names(2, p), '{}'::text[]);
  perform t.at('2026-12-02 19:00');
  perform t.eq('19시에 친구에게만 한 통', t.evening(), array[t.token(2) || '=1']);
  perform t.eq('19시부터 친구 목록에 있다', t.names(2, p), array['온량']);
  perform t.eq('같은 저녁에 다시 실행해도 보내지 않는다', t.evening(), '{}'::text[]);
  perform t.at('2026-12-03 20:00');
  perform t.eq('다음 날에도 다시 보내지 않는다', t.evening(), '{}'::text[]);
  perform t.clean();
end $$;

-- 2. 목요일 20시, 저녁 뒤 저장은 다음 날, 보내는 시간 밖 ---------------------------------------------
do $$
declare p uuid;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5); perform t.old(2, '난포', 37.6);
  p := t.pair(1, 2); perform t.push(2);
  perform t.at('2026-12-02 19:00:30'); perform t.put(1, '온량', 37.5); perform t.notice(1);
  perform t.eq('저녁 시각 뒤에 저장하면 그날 보내지 않는다', t.evening(), '{}'::text[]);
  perform t.eq('저녁 시각 뒤에 저장하면 그날 친구에게 보이지 않는다', t.names(2, p), '{}'::text[]);
  perform t.at('2026-12-03 19:00');
  perform t.eq('목요일 19시에는 보내지 않는다 (서랍 알림)', t.evening(), '{}'::text[]);
  perform t.at('2026-12-03 20:00');
  perform t.eq('목요일은 20시에 보낸다', t.evening(), array[t.token(2) || '=1']);
  perform t.at('2026-12-04 12:00'); perform t.put(1, '난포', 37.6); perform t.notice(1);
  perform t.at('2026-12-04 21:00');
  perform t.eq('두 시간이 지나면 보내지 않는다', t.evening(), '{}'::text[]);
  perform t.at('2026-12-05 19:00');
  perform t.eq('지난 저녁 것은 뒤늦게 보내지 않는다', t.evening(), '{}'::text[]);
  perform t.eq('보내지 못해도 목록에는 있다', t.names(2, p), array['난포', '온량']);
  perform t.clean();
end $$;

-- 3. 공유 확장: 앱을 열지 않아도 저녁에 비교, 다음에 열 때 안내 ---------------------------------------
do $$
declare p uuid;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5);
  p := t.pair(1, 2); perform t.push(2);
  perform t.put(1, '온량', 37.5);
  perform t.at('2026-12-02 19:00:10');
  perform t.eq('앱을 열지 않은 저장도 저녁에 알린다', t.evening(), array[t.token(2) || '=1']);
  perform t.at('2026-12-03 08:00');
  perform t.eq('저장한 사람은 다음에 앱을 열 때 본다', t.notice(1), array['친구2:온량']);
  perform t.eq('한 번만 본다', t.notice(1), '{}'::text[]);
  perform t.clean();
end $$;

-- 4. 상한: 하루 연결마다 3곳, 회원마다 3곳, 주 5곳, 한 게시물 한 알림, 구분할 수 없는 응답 -----------------------
do $$
declare p uuid; q uuid; k integer; r1 jsonb; r2 jsonb; post uuid; d integer;
begin
  perform t.clean();
  for k in 1..20 loop perform t.old(2, '가게' || k, 37 + k * 0.01); perform t.old(3, '딴집' || k, 38 + k * 0.01); end loop;
  p := t.pair(1, 2); q := t.pair(1, 3); perform t.push(2);
  for k in 1..5 loop perform t.put(1, '가게' || k, 37 + k * 0.01); end loop;
  perform t.eq('하루에 3곳까지', cardinality(t.notice(1)), 3);
  -- 같은 회원이 다른 친구와 겹쳐도 그날은 더 열리지 않는다
  post := (select post_id from public.places where id = t.put(1, '딴집1', 38.01));
  perform t.login(1); r1 := public.friend_saved_overlaps(post);
  post := (select post_id from public.places where id = t.put(1, '아무도 없는 곳', 39));
  r2 := public.friend_saved_overlaps(post);
  perform t.eq('상한 때문에 안 보인 것과 겹치지 않은 것의 응답이 같다', r1, r2);
  perform t.eq('상한 때문에 안 보인 것과 겹치지 않은 것의 목록이 같다', cardinality(t.names(1, q)), 0);
  perform t.eq('회원마다 하루 3곳', (select count(*) from public.friend_reveals where kind = 'save'), 3::bigint);
  perform t.at('2026-12-02 19:00');
  perform t.eq('여러 곳도 한 통', t.evening(), array[t.token(2) || '=3']);
  -- 다음 날 2곳이면 주 5곳
  perform t.at('2026-12-03 09:00');
  for k in 11..15 loop perform t.put(1, '가게' || k, 37 + k * 0.01); end loop;
  perform t.eq('주 5곳까지', cardinality(t.notice(1)), 2);
  perform t.at('2026-12-04 09:00'); perform t.put(1, '가게16', 37.16);
  perform t.eq('주 상한을 넘으면 다음 날도 없다', t.notice(1), '{}'::text[]);
  perform t.eq('비교한 수는 주 15곳까지 센다', (select compared from public.friend_save_usage where user_id = t.uid(1) and pair_id = p), 13);
  -- 다음 주: 주 1회 비교와 저장 비교를 더해 5곳
  perform t.at('2026-12-07 09:00'); perform t.names(1, p);
  for d in 0..6 loop
    perform t.put(1, '새집' || d, 40 + d); perform t.old(2, '새집' || d, 40 + d);
    perform t.notice(1); perform t.tick('1 day');
  end loop;
  perform t.eq('다음 주도 모두 더해 5곳까지', (select count(*) from public.friend_reveals where pair_id = p and week = '2026-12-07'), 5::bigint);
  perform t.clean();
  -- 한 주 15곳을 넘는 비교
  p := t.pair(1, 2);
  for k in 1..16 loop perform t.tick('1 second'); perform t.put(1, '빈집' || k, 37 + k * 0.01); end loop;
  perform t.old(2, '빈집16', 37.16); perform t.notice(1); perform t.notice(1);
  perform t.eq('한 주에 15곳까지만 비교한다', (select compared from public.friend_save_usage where user_id = t.uid(1)), 15);
  perform t.eq('16번째는 열리지 않는다', (select count(*) from public.friend_reveals), 0::bigint);
  delete from public.places where user_id = t.uid(1); delete from public.posts where user_id = t.uid(1);
  perform t.put(1, '빈집16', 37.16);
  perform t.eq('지워도 비교한 수가 줄지 않는다', t.notice(1), '{}'::text[]);
  perform t.clean();
  -- 연결한 주: 첫 공개와 더해 10곳
  for k in 1..9 loop perform t.old(1, '처음' || k, 37 + k * 0.01); perform t.old(2, '처음' || k, 37 + k * 0.01); end loop;
  for k in 1..4 loop perform t.old(2, '나중' || k, 38 + k * 0.01); end loop;
  p := t.pair(1, 2);
  for k in 1..4 loop perform t.put(1, '나중' || k, 38 + k * 0.01); end loop;
  perform t.eq('연결한 주는 첫 공개를 포함해 10곳까지', cardinality(t.notice(1)), 1);
  perform t.clean();
  -- 친구가 여러 명 겹쳐도 내 장소로 센다. 한 사람의 하루 상한을 다른 친구가 다 써도 응답이 같다
  for k in 1..4 loop perform t.old(2, '가게' || k, 37 + k * 0.01); end loop;
  p := t.pair(1, 2); q := t.pair(3, 2);
  for k in 1..3 loop perform t.put(1, '가게' || k, 37 + k * 0.01); end loop; perform t.notice(1);
  perform t.put(3, '가게4', 37.04);
  perform t.eq('친구의 하루 상한이 차면 다른 친구에게도 열리지 않는다', t.notice(3), '{}'::text[]);
  perform t.clean();
end $$;

-- 5. 한 번만: 지우고 다시 저장, 다른 영상, 해제하고 다시 연결 -------------------------------------------
do $$
declare p uuid; x uuid;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5);
  p := t.pair(1, 2); perform t.push(2);
  x := t.put(1, '온량', 37.5); perform t.notice(1);
  perform t.at('2026-12-02 19:00'); perform t.evening();
  perform t.at('2026-12-04 10:00');
  delete from public.posts where id = (select post_id from public.places where id = x);
  perform t.put(1, '온량', 37.5);
  perform t.eq('지우고 다시 저장해도 다시 알리지 않는다', t.notice(1), '{}'::text[]);
  perform t.put(1, '온량', 37.5002, 'youtube:other');
  perform t.eq('다른 영상의 다른 좌표로 저장해도 다시 알리지 않는다', t.notice(1), '{}'::text[]);
  perform t.login(1); perform public.friend_disconnect(p);
  perform t.at('2026-12-05 10:00');
  p := t.pair(1, 2); update public.friend_pairs set connected_at = '2026-12-05 09:00+09';
  perform t.put(1, '온량', 37.5, 'youtube:third');
  perform t.eq('다시 연결해도 다시 알리지 않는다', t.notice(1), '{}'::text[]);
  delete from public.posts where user_id = t.uid(2); perform t.put(2, '온량', 37.5);
  perform t.eq('친구가 다시 저장해도 다시 알리지 않는다', t.notice(2), '{}'::text[]);
  perform t.at('2026-12-05 19:00');
  perform t.eq('저녁 알림도 없다', t.evening(), '{}'::text[]);
  perform t.eq('기록에 장소 이름이 남지 않는다', (select count(*) from public.friend_reveals r where r::text like '%온량%'), 0::bigint);
  perform t.clean();
  -- 끊었다 이어도 그 주 상한을 다시 주지 않는다
  for x in select t.old(2, '가게' || k, 37 + k * 0.01) from generate_series(1, 12) k loop end loop;
  p := t.pair(1, 2);
  for x in select t.put(1, '가게' || k, 37 + k * 0.01) from generate_series(1, 3) k loop end loop; perform t.notice(1);
  perform t.login(1); perform public.friend_disconnect(p);
  p := t.pair(1, 2);
  for x in select t.put(1, '가게' || k, 37 + k * 0.01) from generate_series(4, 8) k loop end loop;
  perform t.eq('다시 연결해도 하루 상한이 돌아오지 않는다', t.notice(1), '{}'::text[]);
  perform t.clean();
end $$;

-- 6. 바로 보고 지우는 떠보기 ----------------------------------------------------------------
do $$
declare p uuid; x uuid;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5); perform t.old(2, '난포', 37.6); perform t.old(2, '밀도', 37.7);
  p := t.pair(1, 2); perform t.push(2);
  x := t.put(1, '온량', 37.5);
  perform t.eq('처음은 바로 본다', t.notice(1), array['친구2:온량']);
  delete from public.posts where id = (select post_id from public.places where id = x);
  perform t.put(1, '난포', 37.6);
  perform t.eq('바로 본 곳을 지우면 다음부터 바로 보이지 않는다', t.notice(1), '{}'::text[]);
  perform t.eq('목록에도 저녁까지 없다', t.names(1, p), '{}'::text[]);
  perform t.at('2026-12-02 19:00');
  perform t.eq('지운 곳은 발송에서 빠진다', t.evening(), array[t.token(2) || '=1']);
  perform t.eq('저녁에는 양쪽이 함께 본다', t.names(1, p), t.names(2, p));
  perform t.eq('저녁 뒤에 안내한다', t.notice(1), array['친구2:난포']);
  perform t.at('2027-01-05 10:00'); perform t.put(1, '밀도', 37.7);
  perform t.eq('28일이 지나면 다시 바로 보인다', t.notice(1), array['친구2:밀도']);
  perform t.clean();
end $$;

-- 7. 비교에서 빼는 곳과 발송 직전 변경 ---------------------------------------------------------
do $$
declare p uuid; x uuid; y uuid; k text;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5); p := t.pair(1, 2);
  perform t.put(1, '온량', 37.5, 'youtube:FORGED', false);
  perform t.eq('분석 증거가 없으면 비교하지 않는다', t.notice(1), '{}'::text[]);
  perform t.login(1);
  perform t.eq('증거를 기다리는 동안 pending', public.friend_saved_overlaps((select post_id from public.places where user_id = t.uid(1))) ->> 'pending', 'true');
  perform t.tick('3 minutes');
  perform t.eq('2분이 지나면 더 기다리지 않는다', public.friend_saved_overlaps((select post_id from public.places where user_id = t.uid(1))) ->> 'pending', 'false');
  perform t.eq('남의 게시물은 pending이 아니다', public.friend_saved_overlaps((select post_id from public.places where user_id = t.uid(2))), '{"notices": [], "pending": false}'::jsonb);
  -- 저장하기 전에 빠진 곳
  foreach k in array array['mine_hidden', 'theirs_hidden', 'theirs_visited', 'mine_visited', 'theirs_ended', 'paused', 'peer_paused', 'banned', 'user_origin'] loop
    perform t.clean();
    y := t.old(2, '온량', 37.5); p := t.pair(1, 2); x := t.put(1, '온량', 37.5);
    case k
      when 'mine_hidden' then perform t.login(1); perform public.friend_set_place_excluded(x, true);
      when 'theirs_hidden' then perform t.login(2); perform public.friend_set_place_excluded(y, true);
      when 'theirs_visited' then perform t.login(2); perform public.set_place_visit(y, true, null);
      when 'mine_visited' then perform t.login(1); perform public.set_place_visit(x, true, null);
      when 'theirs_ended' then update public.places set ends_on = '2026-12-01' where id = y;
      when 'paused' then perform t.login(1); perform public.friend_set_profile('친구1', true);
      when 'peer_paused' then perform t.login(2); perform public.friend_set_profile('친구2', true);
      when 'banned' then update auth.users set banned_until = now() + interval '1 day' where id = t.uid(2);
      when 'user_origin' then update public.places set origin = 'user' where id = y;
    end case;
    perform t.eq('저장할 때 ' || k || ' 제외', t.notice(1), '{}'::text[]);
    perform t.eq('저장할 때 ' || k || ' 기록 없음', (select count(*) from public.friend_reveals), 0::bigint);
  end loop;
  -- 안내한 뒤 발송 전에 바뀐 것
  foreach k in array array['delete_mine', 'delete_theirs', 'edit', 'hide_saver', 'hide_peer', 'visit_saver', 'visit_peer', 'pause_saver', 'pause_peer', 'disconnect', 'block', 'block_by_peer', 'ban_saver', 'ban_peer', 'leave', 'mute', 'logout', 'ended'] loop
    perform t.clean();
    y := t.old(2, '온량', 37.5); p := t.pair(1, 2); perform t.push(2); x := t.put(1, '온량', 37.5);
    perform t.eq('먼저 안내한다', t.notice(1), array['친구2:온량']);
    case k
      when 'delete_mine' then delete from public.posts where user_id = t.uid(1);
      when 'delete_theirs' then delete from public.places where id = y;
      when 'edit' then perform t.login(1); perform public.update_place(x, '{"place_name": "새 이름", "lat": 37.5, "lng": 127}', 'https://map.naver.com/x', 'https://map.kakao.com/x');
      when 'hide_saver' then perform t.login(1); perform public.friend_set_place_excluded(x, true);
      when 'hide_peer' then perform t.login(2); perform public.friend_set_place_excluded(y, true);
      when 'visit_saver' then perform t.login(1); perform public.set_place_visit(x, true, null);
      when 'visit_peer' then perform t.login(2); perform public.set_place_visit(y, true, null);
      when 'pause_saver' then perform t.login(1); perform public.friend_set_profile('친구1', true);
      when 'pause_peer' then perform t.login(2); perform public.friend_set_profile('친구2', true);
      when 'disconnect' then perform t.login(1); perform public.friend_disconnect(p);
      when 'block' then perform t.login(1); perform public.friend_block(p, null);
      when 'block_by_peer' then perform t.login(2); perform public.friend_block(p, null);
      when 'ban_saver' then update auth.users set banned_until = now() + interval '1 day' where id = t.uid(1);
      when 'ban_peer' then update auth.users set banned_until = now() + interval '1 day' where id = t.uid(2);
      when 'leave' then delete from auth.users where id = t.uid(1);
      when 'mute' then perform t.login(2); perform public.friend_set_alert(p, false);
      when 'logout' then perform t.login(2); perform public.friend_unregister_push(t.key(2));
      when 'ended' then update public.places set ends_on = '2026-12-01' where id = x;
    end case;
    perform t.at('2026-12-02 19:00');
    perform t.eq('발송 직전 ' || k || ' → 보내지 않는다', t.evening(), '{}'::text[]);
  end loop;
  perform t.clean();
end $$;

-- 8. 친구별 알림 끄기 -----------------------------------------------------------------------
do $$
declare p uuid; before jsonb;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5); p := t.pair(1, 2);
  perform t.login(1); before := public.friend_overlaps(p) || public.friend_state();
  perform t.login(2); perform public.friend_set_alert(p, false);
  perform t.eq('끈 사람의 화면에 보인다', public.friend_overlaps(p) ->> 'alert_on', 'false');
  perform t.login(1);
  perform t.eq('상대의 응답은 바뀌지 않는다', public.friend_overlaps(p) || public.friend_state(), before);
  perform t.member(3); perform t.login(3);
  perform t.fails('남의 연결 알림은 바꿀 수 없다', format('select public.friend_set_alert(%L, false)', p), 'NOT_FOUND');
  perform t.login(1); perform public.friend_set_alert(p, false); perform t.put(1, '온량', 37.5);
  perform t.eq('끈 친구의 안내는 나오지 않는다', t.notice(1), '{}'::text[]);
  perform t.eq('목록에는 있다', t.names(1, p), array['온량']);
  perform t.clean();
end $$;

-- 9. 애매한 곳, 같은 가게 여러 번 -----------------------------------------------------------------
do $$
declare p uuid;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5004); perform t.old(2, '온량', 37.4996); p := t.pair(1, 2);
  perform t.put(1, '온량', 37.5);
  perform t.eq('친구의 서로 다른 두 곳과 맞으면 빼 둔다', t.notice(1), '{}'::text[]);
  perform t.clean();
  perform t.old(2, '온량', 37.5); p := t.pair(1, 2);
  perform t.put(1, '온량', 37.5); perform t.put(1, '온량', 37.5, 'youtube:again');
  perform t.eq('같은 가게를 두 번 저장해도 한 번', t.notice(1), array['친구2:온량']);
  perform t.clean();
end $$;

-- 10. 푸시 토큰: 형식, 탈취, 계정 전환, 여러 기기, 정리 --------------------------------------------------
do $$
declare k integer; s jsonb;
begin
  perform t.clean();
  perform t.member(1); perform t.member(2); perform t.push(1);
  perform t.login(2);
  perform public.friend_register_push(t.token(1), t.key(2));
  perform t.eq('남의 토큰을 다른 기기 키로 가져갈 수 없다', (select user_id from public.friend_push_tokens where token = t.token(1)), t.uid(1));
  perform t.eq('내 기기로도 등록되지 않았다', (select count(*) from public.friend_push_tokens where user_id = t.uid(2)), 0::bigint);
  perform public.friend_unregister_push(t.key(1));
  perform t.eq('남의 기기를 해제할 수 없다', (select count(*) from public.friend_push_tokens where user_id = t.uid(1)), 1::bigint);
  perform public.friend_register_push(t.token(1), t.key(1));
  perform t.eq('같은 기기에서 계정을 바꾸면 옮긴다', (select array_agg(user_id) from public.friend_push_tokens), array[t.uid(2)]);
  perform t.login(1); perform public.friend_unregister_push(t.key(1));
  perform t.eq('앞 계정은 옮겨진 토큰을 지울 수 없다', (select count(*) from public.friend_push_tokens), 1::bigint);
  perform t.login(2); perform public.friend_register_push(t.token(1, 'new'), t.key(1));
  perform t.eq('같은 기기의 토큰이 바뀌면 한 행만 남는다', (select array_agg(token) from public.friend_push_tokens), array[t.token(1, 'new')]);
  for k in 1..7 loop perform t.tick('1 second'); perform t.push(2, 'm' || k); end loop;
  perform t.eq('기기는 5대까지, 최근 것만', (select array_agg(token order by token) from public.friend_push_tokens where user_id = t.uid(2)), array[t.token(2, 'm3'), t.token(2, 'm4'), t.token(2, 'm5'), t.token(2, 'm6'), t.token(2, 'm7')]);
  perform t.fails('토큰 형식', format('select public.friend_register_push(%L, %L)', 'https://evil', t.key(1)), 'BAD_REQUEST');
  perform t.fails('토큰에 다른 글자', format('select public.friend_register_push(%L, %L)', E'ExponentPushToken[aaaaaaaaaaaa]\n', t.key(1)), 'BAD_REQUEST');
  perform t.fails('기기 키 형식', format('select public.friend_register_push(%L, %L)', t.token(1), 'abc'), 'BAD_REQUEST');
  perform t.fails('null', format('select public.friend_register_push(null, %L)', t.key(1)), 'BAD_REQUEST');
  perform set_config('request.jwt.claim.sub', '', false);
  perform t.login(1);
  perform t.eq('기기 키가 없으면 서버가 만들어 준다', public.friend_register_push(t.token(1), null) ~ '^[0-9a-f]{64}$', true);
  perform t.login(2);
  perform t.eq('남의 토큰을 기기 키 없이 등록해도 응답 형식이 같다', public.friend_register_push(t.token(1), null) ~ '^[0-9a-f]{64}$', true);
  perform t.eq('기기 키 없이는 가져갈 수 없다', (select user_id from public.friend_push_tokens where token = t.token(1)), t.uid(1));
  perform set_config('request.jwt.claim.sub', '', false);
  perform t.fails('비로그인 등록 거절', format('select public.friend_register_push(%L, %L)', t.token(1), t.key(1)), '42501');
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(1); perform t.login(1);
  perform t.fails('정지 회원 등록 거절', format('select public.friend_register_push(%L, %L)', t.token(1), t.key(1)), '42501');
  perform t.eq('기기 키 원문을 저장하지 않는다', (select count(*) from public.friend_push_tokens f where f::text like '%' || t.key(2, 'm7') || '%'), 0::bigint);
  delete from auth.users where id = t.uid(2);
  perform t.eq('탈퇴하면 토큰을 지운다', (select count(*) from public.friend_push_tokens where user_id = t.uid(2)), 0::bigint);
  perform t.clean();
end $$;

-- 11. 발송 결과: 여러 기기, 부분 실패, 재시도, 정리 -----------------------------------------------------
do $$
declare p uuid; c jsonb; ida uuid; idb uuid; x uuid;
begin
  perform t.clean();
  perform t.old(2, '온량', 37.5); p := t.pair(1, 2); perform t.push(2, 'a'); perform t.push(2, 'b'); x := t.put(1, '온량', 37.5); perform t.notice(1);
  perform t.at('2026-12-02 19:00'); c := public.friend_alert_claim(100);
  perform t.eq('기기 두 대에 보낸다', jsonb_array_length(c), 2);
  perform t.eq('보내는 값은 id·토큰·수·연결뿐', (select array_agg(k order by k) from jsonb_object_keys(c -> 0) k), array['count', 'id', 'pair_id', 'token']);
  ida := (c -> 0 ->> 'id')::uuid; idb := (c -> 1 ->> 'id')::uuid;
  perform t.eq('결과를 모르면 다시 보내지 않는다', public.friend_alert_claim(100), '[]'::jsonb);
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'sent', 'ticket', 't1'), jsonb_build_object('id', idb, 'status', 'retry')));
  perform t.tick('20 minutes'); c := public.friend_alert_claim(100);
  perform t.eq('실패한 기기에만 다시 보낸다', c -> 0 ->> 'id', idb::text);
  perform t.eq('한 번에 하나', jsonb_array_length(c), 1);
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', idb, 'status', 'retry')));
  perform t.login(1); perform public.friend_set_place_excluded(x, true);
  perform t.eq('다시 보낼 때도 다시 확인한다', public.friend_alert_claim(100), '[]'::jsonb);
  perform t.eq('영수증은 보낸 것만', public.friend_alert_tickets(), jsonb_build_array(jsonb_build_object('id', ida, 'ticket', 't1')));
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'gone')));
  perform t.eq('DeviceNotRegistered 토큰을 지운다', (select count(*) from public.friend_push_tokens where user_id = t.uid(2)), 1::bigint);
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'retry')));
  perform t.eq('끝난 것은 되돌릴 수 없다', (select status from public.friend_alert_sends where id = ida), 'failed');
  perform public.friend_alert_result('[{"id": "00000000-0000-4000-8000-000000000099", "status": "sent"}, {"status": "x"}, {}]');
  perform t.clean();
  -- 세 번까지, 다시 등록한 토큰은 지우지 않는다
  perform t.old(2, '온량', 37.5); p := t.pair(1, 2); perform t.push(2); perform t.put(1, '온량', 37.5); perform t.notice(1);
  perform t.at('2026-12-02 19:00'); ida := (public.friend_alert_claim(100) -> 0 ->> 'id')::uuid;
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'retry'))); perform public.friend_alert_claim(100);
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'retry'))); perform public.friend_alert_claim(100);
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'retry')));
  perform t.eq('세 번 실패하면 그만둔다', public.friend_alert_claim(100), '[]'::jsonb);
  perform t.clean();
  perform t.old(2, '온량', 37.5); p := t.pair(1, 2); perform t.push(2); perform t.put(1, '온량', 37.5); perform t.notice(1);
  perform t.at('2026-12-02 19:00'); ida := (public.friend_alert_claim(100) -> 0 ->> 'id')::uuid;
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'sent', 'ticket', 't'))); perform t.tick('1 minute'); perform t.push(2);
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'gone')));
  perform t.eq('그 뒤에 다시 등록한 토큰은 남긴다', (select count(*) from public.friend_push_tokens), 1::bigint);
  perform t.clean();
  -- 발송 뒤 계정을 바꾼 기기로 다시 보내지 않는다
  perform t.old(2, '온량', 37.5); p := t.pair(1, 2); perform t.push(2); perform t.put(1, '온량', 37.5); perform t.notice(1); perform t.member(3);
  perform t.at('2026-12-02 19:00'); ida := (public.friend_alert_claim(100) -> 0 ->> 'id')::uuid;
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', ida, 'status', 'retry')));
  perform t.login(3); perform public.friend_register_push(t.token(2), t.key(2));
  perform t.eq('계정이 바뀐 기기로 다시 보내지 않는다', public.friend_alert_claim(100), '[]'::jsonb);
  perform t.clean();
end $$;

-- 12. 역할로 직접 호출 ---------------------------------------------------------------------
grant execute on all functions in schema t to authenticated, service_role;
select t.member(1), t.member(2), t.login(1);
set role authenticated;
select t.eq('로그인 역할로 안내를 조회할 수 있다', public.friend_saved_overlaps(null), '{"notices": [], "pending": false}'::jsonb);
do $$ begin
  perform t.fails('로그인 역할은 발송 목록을 가져갈 수 없다', 'select public.friend_alert_claim(1)', '42501');
  perform t.fails('로그인 역할은 토큰을 읽을 수 없다', 'select * from public.friend_push_tokens', '42501');
  perform t.fails('로그인 역할은 비교를 대신 실행할 수 없다', format('select public.friend_compare_saves(%L, true)', t.uid(2)), '42501');
end $$;
reset role;
set role service_role;
select public.friend_alert_prepare(), public.friend_alert_claim(10), public.friend_alert_tickets();
do $$ begin perform t.fails('발송 역할도 토큰 표를 직접 읽을 수 없다', 'select * from public.friend_push_tokens', '42501'); end $$;
reset role;
select t.clean();
\o
\echo 알림 시나리오 통과
