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
  -- 하루 상한은 저장한 쪽만 센다. 남은 상한으로 친구의 저장을 알 수 없게 친구 쪽 수는 응답에 영향을 주지 않는다
  for k in 1..4 loop perform t.old(2, '가게' || k, 37 + k * 0.01); end loop;
  p := t.pair(1, 2); q := t.pair(3, 2);
  for k in 1..3 loop perform t.put(1, '가게' || k, 37 + k * 0.01); end loop; perform t.notice(1);
  perform t.put(3, '가게4', 37.04);
  perform t.eq('다른 친구가 같은 상대와 하루 상한을 다 써도 나에게 영향이 없다', t.notice(3), array['친구2:가게4']);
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
    -- 저장한 사람의 방문과 마감은 비교할 때의 값을 사용한다. 알림을 막을 수 없고 알림의 유무로 방문이 드러나지도 않는다
    perform t.eq('발송 직전 ' || k || case when k in ('visit_saver', 'ended') then ' → 그대로 보낸다' else ' → 보내지 않는다' end, t.evening(),
      case when k in ('visit_saver', 'ended') then array[t.token(2) || '=1'] else '{}'::text[] end);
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
  perform t.eq('남의 토큰이면 등록되지 않았다고 알린다', public.friend_register_push(t.token(1), t.key(2)), false);
  perform t.eq('등록 확인도 false', public.friend_push_registered(t.key(2)), false);
  perform t.eq('남의 토큰을 다른 기기 키로 가져갈 수 없다', (select user_id from public.friend_push_tokens where token = t.token(1)), t.uid(1));
  perform t.eq('내 기기로도 등록되지 않았다', (select count(*) from public.friend_push_tokens where user_id = t.uid(2)), 0::bigint);
  perform public.friend_unregister_push(t.key(2));
  perform public.friend_unregister_push(t.token(1)); perform public.friend_unregister_push(''); perform public.friend_unregister_push(null);
  perform t.eq('기기 키를 모르면 남의 기기를 해제할 수 없다', (select count(*) from public.friend_push_tokens where user_id = t.uid(1)), 1::bigint);
  perform public.friend_register_push(t.token(1), t.key(1));
  perform t.eq('같은 기기에서 계정을 바꾸면 옮긴다', (select array_agg(user_id) from public.friend_push_tokens), array[t.uid(2)]);
  perform t.eq('새 회원이 등록됐다', public.friend_push_registered(t.key(1)), true);
  perform t.login(1);
  perform t.eq('앞 회원은 등록되지 않은 것으로 본다', public.friend_push_registered(t.key(1)), false);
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
  perform t.fails('기기 키가 없으면 등록할 수 없다', format('select public.friend_register_push(%L, null)', t.token(1)), 'BAD_REQUEST');
  -- 등록 응답을 받지 못한 채 로그아웃하고 같은 기기에서 다른 회원이 켠다
  perform public.friend_register_push(t.token(1), t.key(1));
  perform set_config('request.jwt.claim.sub', '', false);
  perform public.friend_unregister_push(t.key(1));
  perform t.eq('로그아웃한 뒤 기기 키만으로 해제한다', (select count(*) from public.friend_push_tokens where token = t.token(1)), 0::bigint);
  perform t.login(1); perform public.friend_register_push(t.token(1), t.key(1));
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

-- 12. 바로 보고 감추는 악용: 잠시 숨기기, 장소 숨기기, 연결 끊기, 가 봤어요, 부계정 -------------------------------
do $$
declare p uuid; q uuid; x uuid; k text; w integer; n integer; i integer; seen integer; pushed integer; days integer;
begin
  foreach k in array array['pause', 'hide', 'disconnect'] loop
    perform t.clean();
    perform t.old(2, '온량', 37.5); perform t.old(2, '난포', 37.6);
    p := t.pair(1, 2); x := t.put(1, '온량', 37.5);
    perform t.eq('먼저 바로 본다', t.notice(1), array['친구2:온량']);
    perform t.login(1);
    case k
      when 'pause' then perform public.friend_set_profile('친구1', true); perform public.friend_set_profile('친구1', false); update public.friend_profiles set hidden_until = null;
      when 'hide' then perform public.friend_set_place_excluded(x, true); delete from public.friend_hidden_places;
      when 'disconnect' then perform public.friend_disconnect(p); p := t.pair(1, 2);
    end case;
    perform t.at('2026-12-08 10:00'); perform t.put(1, '난포', 37.6);
    perform t.eq(k || ': 되돌려도 다음부터 바로 보이지 않는다', t.notice(1), '{}'::text[]);
    perform t.at('2026-12-08 19:00');
    perform t.prepare();
    perform t.eq(k || ': 저녁에는 친구와 함께 본다', '난포' = any (t.names(1, p)) and '난포' = any (t.names(2, p)), true);
  end loop;
  perform t.clean();
  perform t.old(2, '온량', 37.5); perform t.old(2, '난포', 37.6); p := t.pair(1, 2);
  perform t.put(1, '온량', 37.5); perform t.notice(1);
  perform t.login(2); perform public.friend_set_profile('친구2', true); perform public.friend_set_profile('친구2', false); update public.friend_profiles set hidden_until = null;
  perform t.put(1, '난포', 37.6);
  perform t.eq('친구가 숨긴 것은 저장한 사람의 벌칙이 아니다', t.notice(1), array['친구2:난포']);
  perform t.at('2026-12-02 19:00');
  perform t.login(1); perform public.friend_set_profile('친구1', true);
  perform t.eq('친구에게 보인 뒤에 숨긴 것은 벌칙이 아니다', (select count(*) from public.friend_reveals where evaded), 0::bigint);

  -- 8주 동안 매주 바로 보고 잠시 숨긴다
  perform t.clean();
  for i in 1..60 loop perform t.old(2, '가게' || i, 37 + i * 0.01); end loop;
  p := t.pair(1, 2); perform t.push(2); seen := 0; pushed := 0; n := 0;
  for w in 1..8 loop
    perform t.at('2026-12-06 12:00'); perform t.tick(make_interval(days => 7 * (w - 1)));
    for i in 1..3 loop n := n + 1; perform t.put(1, '가게' || n, 37 + n * 0.01); end loop;
    seen := seen + cardinality(t.notice(1));
    perform t.login(1); perform public.friend_set_profile('친구1', true);
    perform t.tick('7 hours'); pushed := pushed + cardinality(t.evening());
    perform t.login(1); perform public.friend_set_profile('친구1', false); update public.friend_profiles set hidden_until = null;
  end loop;
  perform t.eq('잠시 숨기기 반복: 8주에 바로 본 곳 6곳 이하', seen <= 6, true);

  -- 21일 동안 날마다 바로 보고 가 봤어요를 켰다 끈다
  perform t.clean();
  for i in 1..60 loop perform t.old(2, '가게' || i, 37 + i * 0.01); end loop;
  p := t.pair(1, 2); perform t.push(2); seen := 0; pushed := 0; n := 0; days := 0;
  for w in 0..20 loop
    perform t.at('2026-12-02 12:00'); perform t.tick(make_interval(days => w));
    for i in 1..2 loop n := n + 1; perform t.put(1, '가게' || n, 37 + n * 0.01); end loop;
    i := cardinality(t.notice(1)); seen := seen + i; days := days + (i > 0)::integer;
    update public.places set visited_at = now() where user_id = t.uid(1) and created_at > public.friend_now() - interval '1 hour';
    perform t.tick('8 hours'); pushed := pushed + cardinality(t.evening());
    update public.places set visited_at = null where user_id = t.uid(1);
  end loop;
  perform t.eq('가 봤어요 반복: 바로 본 날마다 친구에게 알린다', pushed, days);
  perform t.eq('가 봤어요 반복: 바로 본 곳은 모두 친구 목록에 있다', cardinality(t.names(2, p)) >= seen, true);

  -- A의 저장 수를 B가 부계정과의 하루 상한으로 세지 못한다
  for n in 0..3 loop
    perform t.clean();
    for i in 1..5 loop perform t.old(2, '비집' || i, 37 + i * 0.01); perform t.old(3, '씨집' || i, 38 + i * 0.01); end loop;
    p := t.pair(1, 2); q := t.pair(2, 3);
    for i in 1..n loop perform t.put(1, '비집' || i, 37 + i * 0.01); end loop; perform t.notice(1);
    perform t.tick('1 hour');
    for i in 1..3 loop perform t.put(2, '씨집' || i, 38 + i * 0.01); end loop;
    perform t.eq(format('상대가 %s곳을 저장해도 부계정과 겹쳐 보는 수가 같다', n), cardinality(t.notice(2)), 3);
  end loop;
  -- 받는 쪽: 이미 보이게 된 곳은 세고 알림에 적는 수는 3곳까지
  perform t.clean();
  for i in 1..9 loop perform t.old(1, '가게' || i, 37 + i * 0.01); end loop;
  perform t.old(2, '나중', 39);
  for i in 2..4 loop perform t.pair(1, i); end loop;
  perform t.push(1);
  for i in 1..3 loop
    for n in 1..3 loop perform t.put(i + 1, '가게' || ((i - 1) * 3 + n), 37 + ((i - 1) * 3 + n) * 0.01); end loop;
    perform t.notice(i + 1);
  end loop;
  perform t.at('2026-12-02 19:00');
  perform t.eq('친구 세 명이 아홉 곳을 저장해도 한 통, 3곳', t.evening(), array[t.token(1) || '=3']);
  perform t.put(1, '나중', 39);
  perform t.eq('오늘 이미 보이게 된 곳은 하루 상한에 센다', t.notice(1), '{}'::text[]);
  perform t.clean();
end $$;

-- 13. 일요일 저녁 저장, 나눠 실행하는 저녁 작업, 시도한 수 ------------------------------------------------
do $$
declare p uuid; u uuid; c jsonb; i integer;
begin
  perform t.clean(); perform t.old(2, '온량', 37.5); p := t.pair(1, 2); perform t.push(2);
  perform t.at('2026-12-06 21:00'); perform t.put(1, '온량', 37.5);
  perform t.at('2026-12-07 08:00');
  perform t.eq('월요일 조회가 일요일 저녁 저장을 먼저 열지 않는다', t.names(2, p), '{}'::text[]);
  perform t.eq('저장한 사람에게 안내한다', t.notice(1, null, false), array['친구2:온량']);
  perform t.eq('응답을 잃으면 다음에 다시 안내한다', t.notice(1), array['친구2:온량']);
  perform t.eq('본 것으로 남기면 나오지 않는다', t.notice(1), '{}'::text[]);
  perform t.at('2026-12-07 19:00');
  perform t.eq('월요일 저녁에 친구에게 알린다', t.evening(), array[t.token(2) || '=1']);
  perform t.login(2);
  update public.friend_matches set noticed_at = null;
  perform public.friend_ack_notices(array[p], array[(select id from public.places where user_id = t.uid(2))]);
  perform t.eq('친구가 내 안내를 본 것으로 바꿀 수 없다', (select count(*) from public.friend_matches where noticed_at is not null), 0::bigint);

  perform t.clean(); perform t.old(2, '온량', 37.5); perform t.old(2, '난포', 37.6);
  perform t.pair(1, 2); perform t.pair(2, 9); perform t.push(2);
  perform t.put(1, '온량', 37.5); perform t.put(9, '난포', 37.6);
  perform t.at('2026-12-02 19:00:10');
  u := public.friend_alert_prepare(); perform public.friend_alert_compare(u);
  perform t.eq('비교할 회원이 남았으면 아직 보내지 않는다', public.friend_alert_claim(100), '[]'::jsonb);
  u := public.friend_alert_prepare();
  perform t.eq('비교 중인 회원이 있어도 보내지 않는다', public.friend_alert_claim(100), '[]'::jsonb);
  perform t.eq('비교를 시작한 회원은 다시 나오지 않는다', public.friend_alert_prepare(), null::uuid);
  perform t.eq('대상이 아닌 회원은 비교하지 않는다', public.friend_alert_compare(t.uid(2)), false);
  perform public.friend_alert_compare(u); perform t.prepare();
  c := public.friend_alert_claim(100);
  perform t.eq('모두 비교한 뒤 한 통에 두 곳', c -> 0 ->> 'count', '2');

  -- 비교가 중단된 회원은 5분 뒤 한 번 더, 두 번까지. 다른 회원을 막지 않는다
  perform t.clean(); perform t.old(2, '온량', 37.5); perform t.pair(1, 2); perform t.put(1, '온량', 37.5); perform t.old(4, '난포', 37.6); perform t.pair(3, 4); perform t.put(3, '난포', 37.6); perform t.push(4); perform t.push(2);
  perform t.at('2026-12-02 19:00:10');
  u := public.friend_alert_prepare();   -- 비교하지 않고 멈춘다
  perform t.eq('멈춘 회원 다음 회원을 준다', public.friend_alert_prepare() <> u, true);
  perform t.tick('11 seconds'); update public.friend_alert_runs set state = 'done' where user_id <> u;
  perform t.eq('멈춘 회원은 10초 뒤 발송을 막지 않는다', public.friend_alert_claim(100), '[]'::jsonb);
  perform t.tick('6 minutes');
  perform t.eq('5분 뒤 한 번 더', public.friend_alert_prepare(), u);
  perform public.friend_alert_finish(u, false); perform t.tick('6 minutes');
  perform t.eq('두 번까지', public.friend_alert_prepare(), null::uuid);
  update public.friend_alert_runs set state = 'pending';
  perform t.eq('남은 회원이 있으면 40분 전에는 보내지 않는다', public.friend_alert_claim(100), '[]'::jsonb);
  perform t.login(1); perform public.friend_saved_overlaps(null); update public.friend_matches set shared_at = '2026-12-02 19:00+09';
  perform t.at('2026-12-02 19:40');
  perform t.eq('40분이 지나면 보낸다', jsonb_array_length(public.friend_alert_claim(100)), 1);

  -- 증거가 없으면 시도를 세지 않고 시도는 하루 100번까지
  perform t.clean(); perform t.old(2, '온량', 37.5); p := t.pair(1, 2);
  perform t.put(1, '가짜', 37.5, null, false); perform t.notice(1); perform t.notice(1);
  perform t.eq('분석 증거가 없으면 시도를 세지 않는다', (select count(*) from public.friend_compare_attempts), 0::bigint);
  perform t.put(1, '온량', 37.5);
  insert into public.friend_compare_attempts values (t.uid(1), '2026-12-02', 100);
  perform t.eq('하루 시도 상한을 넘으면 비교하지 않는다', t.notice(1), '{}'::text[]);
  perform t.at('2026-12-02 19:00'); perform t.push(2);
  perform t.eq('저녁 비교는 상한과 관계없다', t.evening(), array[t.token(2) || '=1']);
  -- 주변에 이름 키가 같은 저장이 너무 많으면 애매한 것으로 본다
  perform t.clean();
  for i in 1..21 loop perform t.old(2, '온량', 37.5 + i * 0.0000001); end loop;
  p := t.pair(1, 2); perform t.put(1, '온량', 37.5);
  perform t.eq('이름 키가 같은 주변 저장이 20곳을 넘으면 열지 않는다', t.notice(1), '{}'::text[]);
  perform t.clean();
end $$;

-- 14. 공개된 뒤의 변경은 벌칙이 아니다, 시도 수, 실패한 회원을 기다리는 발송, 첫 비교 -----------------------------
do $$
declare p uuid; x uuid; k text; i integer; u uuid; v jsonb; c jsonb;
begin
  foreach k in array array['before_delete', 'before_edit', 'delete', 'hide', 'visit', 'edit', 'pause', 'disconnect'] loop
    perform t.clean();
    perform t.old(2, '온량', 37.5); perform t.old(2, '난포', 37.6);
    p := t.pair(1, 2); x := t.put(1, '온량', 37.5); perform t.notice(1);
    perform t.at('2026-12-02 19:00');
    if k like 'before%' then perform t.at('2026-12-02 18:59'); else perform t.evening(); perform t.at('2026-12-10 12:00'); end if;
    perform t.login(1);
    case k
      when 'before_delete', 'delete' then delete from public.posts where user_id = t.uid(1);
      when 'hide' then perform public.friend_set_place_excluded(x, true);
      when 'visit' then update public.places set visited_at = now() where id = x;
      when 'before_edit', 'edit' then perform public.update_place(x, '{"place_name": "새 이름", "lat": 37.5, "lng": 127}', 'https://map.naver.com/x', 'https://map.kakao.com/x');
      when 'pause' then perform public.friend_set_profile('친구1', true); perform public.friend_set_profile('친구1', false); update public.friend_profiles set hidden_until = null;
      when 'disconnect' then perform public.friend_disconnect(p); p := t.pair(1, 2);
    end case;
    perform t.at(case when k like 'before%' then '2026-12-04 12:00' else '2026-12-28 12:00' end); perform t.put(1, '난포', 37.6);
    perform t.eq(k || case when k like 'before%' then ': 공개 전이면 다음부터 바로 보이지 않는다' else ': 공개된 뒤면 벌칙이 아니다' end, t.notice(1),
      case when k like 'before%' then '{}' else array['친구2:난포'] end::text[]);
  end loop;

  perform t.clean(); perform t.old(2, '온량', 37.5); perform t.old(3, '난포', 37.6); perform t.pair(1, 2); perform t.pair(1, 3);
  perform t.login(2); perform public.friend_set_profile('친구2', true);
  x := t.put(1, '아무곳', 37.9); for i in 1..120 loop perform t.notice(1); end loop;
  perform t.eq('숨긴 친구만 남은 호출은 세지 않는다', (select sum(attempts) from public.friend_compare_attempts) <= 5, true);
  x := t.put(1, '숨긴곳', 37.95); perform public.friend_set_place_excluded(x, true); for i in 1..120 loop perform t.notice(1); end loop;
  perform t.eq('숨긴 저장만 남은 호출은 세지 않는다', (select sum(attempts) from public.friend_compare_attempts) <= 10, true);
  perform t.put(1, '난포', 37.6);
  perform t.eq('다른 친구와의 비교는 그대로다', t.notice(1), array['친구3:난포']);

  perform t.clean(); perform t.old(2, '온량', 37.5); perform t.old(2, '난포', 37.6); perform t.pair(1, 2); perform t.pair(2, 9); perform t.push(2);
  perform t.put(1, '온량', 37.5); perform t.put(9, '난포', 37.6);
  perform t.at('2026-12-02 19:00:10');
  loop
    u := public.friend_alert_prepare(); exit when u is null;
    if u = t.uid(9) then perform public.friend_alert_finish(u, false); else perform public.friend_alert_compare(u); end if;
  end loop;
  perform t.eq('다시 시도할 회원이 있으면 기다린다', public.friend_alert_claim(100), '[]'::jsonb);
  perform t.at('2026-12-02 19:20:10');
  perform t.eq('다시 시도한 뒤 한 통에 두 곳', t.evening(), array[t.token(2) || '=2']);
  perform t.clean(); perform t.old(2, '온량', 37.5); perform t.pair(1, 2); perform t.push(2); perform t.put(1, '온량', 37.5); perform t.pair(8, 9); perform t.put(9, '난포', 37.6);
  perform t.at('2026-12-02 19:00:10');
  loop u := public.friend_alert_prepare(); exit when u is null; if u = t.uid(9) then perform public.friend_alert_finish(u, false); else perform public.friend_alert_compare(u); end if; end loop;
  perform t.at('2026-12-02 19:20:10'); u := public.friend_alert_prepare(); perform public.friend_alert_finish(u, false);
  perform t.eq('두 번 실패한 회원은 기다리지 않는다', jsonb_array_length(public.friend_alert_claim(100)), 1);

  -- 확정은 연결만 한다. 첫 비교는 처음 조회할 때
  perform t.clean(); perform t.old(1, '온량', 37.5); perform t.old(2, '온량', 37.5);
  perform t.login(1); perform public.friend_set_profile('친구1', false); v := public.friend_create_invite();
  perform t.login(2); c := public.friend_accept_invite(v ->> 'code', '친구2');
  perform t.login(1); p := (public.friend_confirm_invite((v ->> 'id')::uuid, c ->> 'check_code') ->> 'pair_id')::uuid;
  perform t.eq('확정은 비교하지 않는다', (select count(*) from public.friend_compared) + (select count(*) from public.friend_matches), 0::bigint);
  perform t.eq('처음 조회할 때 첫 비교를 한다', t.names(2, p), array['온량']);
  perform t.eq('상대도 같은 곳을 본다', t.names(1, p), array['온량']);

  -- 같은 가게를 다시 저장한 행이 많아도 새 이름이 밀리지 않고, 한 주에 살펴보는 수가 정해져 있다
  perform t.clean(); perform t.old(1, '온량', 37.5); perform t.old(1, '난포', 37.6); perform t.old(2, '난포', 37.6); p := t.pair(1, 2);
  delete from public.friend_compared; delete from public.friend_matches; delete from public.friend_reveals;
  insert into public.friend_compared (pair_id, place_id, user_id) select p, id, user_id from public.places where place_name = '온량';
  for i in 1..30 loop x := t.old(1, '온량', 37.5 + i * 1e-7); update public.places set created_at = created_at - interval '10 days' where id = x; end loop;
  update public.friend_pairs set last_batch_week = last_batch_week - 7;
  perform t.eq('같은 가게를 다시 저장한 행 뒤의 새 이름도 비교한다', t.names(1, p), array['난포']);
  perform t.eq('같은 가게를 다시 저장한 행은 비교에 넣지 않는다', (select count(*) from public.friend_compared where user_id = t.uid(1)), 2::bigint);
  perform t.eq('비교 기록에 이름 키가 있다', (select count(*) from public.friend_compared c where c.k in ('온량', '난포') and c.b = c.k), 3::bigint);
  perform t.clean();
end $$;

-- 14-1. 저녁 작업이 실행된 기록이 있어야 켤 수 있다 ------------------------------------------------------
do $$
declare a uuid; b uuid; r boolean;
begin
  perform t.clean(); perform t.member(1); perform t.member(2);
  update public.friend_alert_health set prepared_at = null;
  perform t.login(1);
  perform t.eq('작업이 실행된 적이 없으면 켤 수 없다', public.friend_register_push(t.token(1), t.key(1)), false);
  perform t.eq('켤 수 없으면 토큰을 저장하지 않는다', (select count(*) from public.friend_push_tokens), 0::bigint);
  perform t.fails('켤 수 없어도 형식 오류는 거절한다', format('select public.friend_register_push(%L, %L)', 'x', t.key(1)), 'BAD_REQUEST');
  -- 최초 설정: 등록한 기기와 연결이 없어도, 저녁 시각이 아니어도 작업을 한 번 실행하면 켤 수 있다
  perform t.eq('대상이 없으면 비교할 회원이 없다', public.friend_alert_prepare(), null::uuid);
  perform t.eq('비교할 회원을 고르는 것만으로는 켤 수 없다', public.friend_alert_ready(), false);
  perform public.friend_alert_ran(null);
  perform t.eq('첫 실행 뒤에는 켤 수 있다', public.friend_register_push(t.token(1), t.key(1)), true);
  perform t.eq('등록 확인 true', public.friend_push_registered(t.key(1)), true);
  -- 하루 쉬어도 유지, 48시간이 지나면 꺼진 것으로 보인다
  perform t.at('2026-12-02 19:00'); perform public.friend_alert_ran(true);
  perform t.at('2026-12-04 18:59:59');
  perform t.eq('하루 쉬어도 켜진 것으로 본다', public.friend_push_registered(t.key(1)), true);
  perform t.at('2026-12-04 19:00:01');
  perform t.eq('48시간 동안 실행되지 않으면 꺼진 것으로 본다', public.friend_push_registered(t.key(1)), false);
  perform t.eq('새로 고침도 false', public.friend_register_push(t.token(1), t.key(1)), false);
  perform t.eq('앞서 켠 등록은 남는다', (select count(*) from public.friend_push_tokens), 1::bigint);
  perform t.login(2);
  perform t.eq('준비 중에는 같은 기기의 다른 회원에게 옮기지 않는다', public.friend_register_push(t.token(1), t.key(1)), false);
  perform t.eq('등록한 회원이 그대로다', (select user_id from public.friend_push_tokens), t.uid(1));
  perform t.at('2026-12-04 19:20'); perform public.friend_alert_ran(null); perform t.login(1);
  perform t.eq('작업이 다시 실행되면 켜진 것으로 본다', public.friend_push_registered(t.key(1)), true);
  -- 해제는 준비 상태와 관계없다
  update public.friend_alert_health set prepared_at = null;
  perform set_config('request.jwt.claim.sub', '', false);
  perform public.friend_unregister_push(t.key(1));
  perform t.eq('준비되지 않아도 해제한다', (select count(*) from public.friend_push_tokens), 0::bigint);
  -- 자격 증명 오류와 인증 거절
  perform t.push(1); perform t.push(2);
  insert into public.friend_alerts (user_id, day) values (t.uid(1), '2026-12-04'), (t.uid(2), '2026-12-04');
  insert into public.friend_alert_sends (user_id, day, token) values (t.uid(1), '2026-12-04', t.token(1)) returning id into a;
  insert into public.friend_alert_sends (user_id, day, token) values (t.uid(2), '2026-12-04', t.token(2)) returning id into b;
  -- 발송 결과와 영수증은 회원이 만들 수 있다 (다른 프로젝트의 토큰 등록). 회원이 둘이어도 준비 상태를 바꾸지 않는다
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', a, 'status', 'failed', 'reason', 'credentials'), jsonb_build_object('id', b, 'status', 'sent', 'ticket', 'x')));
  perform t.eq('티켓의 자격 증명 오류로 꺼지지 않는다', public.friend_alert_ready(), true);
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', b, 'status', 'failed', 'reason', 'credentials')));
  perform t.eq('영수증의 자격 증명 오류로 꺼지지 않는다', public.friend_alert_ready(), true);
  -- 인증 거절은 도착으로 가릴 수 없다
  perform public.friend_alert_ran(false);
  perform t.login(1);
  perform t.eq('인증이 거절되면 꺼진 것으로 본다', public.friend_push_registered(t.key(1)), false);
  update public.friend_alert_sends set status = 'sent' where id = a;
  perform public.friend_alert_result(jsonb_build_array(jsonb_build_object('id', a, 'status', 'done')));
  perform t.eq('다른 프로젝트 토큰의 도착이 거절을 가리지 않는다', public.friend_alert_ready(), false);
  -- 다음 실행에서 받아들이면 발송이나 영수증을 기다리지 않고 바로 켠다
  perform t.tick('20 minutes'); perform public.friend_alert_ran(null);
  perform t.eq('확인하지 못한 실행은 거절을 유지한다', public.friend_alert_ready(), false);
  perform public.friend_alert_ran(true);
  perform t.eq('받아들이면 바로 켜진 것으로 본다', public.friend_alert_ready(), true);
  perform public.friend_alert_ran(false);
  perform t.tick('47 hours'); perform public.friend_alert_ran(null);
  perform t.eq('거절 47시간 뒤', public.friend_alert_ready(), false);
  perform t.tick('1 hour');
  perform t.eq('48시간이 지나면 다시 켜 볼 수 있다', public.friend_alert_ready(), true);
  perform t.clean();
end $$;

-- 15. 역할로 직접 호출 ---------------------------------------------------------------------
grant execute on all functions in schema t to anon, authenticated, service_role;
select t.member(1), t.member(2), t.login(1);
set role authenticated;
select public.friend_push_registered(t.key(1));
do $$ begin
  perform t.fails('로그인 역할은 저녁 비교를 실행할 수 없다', format('select public.friend_alert_compare(%L)', t.uid(2)), '42501');
  perform t.fails('로그인 역할은 감춘 기록을 바꿀 수 없다', format('select public.friend_mark_evaded(%L, null, true)', t.uid(2)), '42501');
  perform t.fails('빈 확인 거절', 'select public.friend_ack_notices(''{}'', ''{}'')', 'BAD_REQUEST');
  perform t.fails('길이가 다른 확인 거절', format('select public.friend_ack_notices(array[%L]::uuid[], ''{}'')', t.uid(2)), 'BAD_REQUEST');
end $$;
select t.eq('로그인 역할로 안내를 조회할 수 있다', public.friend_saved_overlaps(null), '{"notices": [], "pending": false}'::jsonb);
do $$ begin
  perform t.fails('로그인 역할은 발송 목록을 가져갈 수 없다', 'select public.friend_alert_claim(1)', '42501');
  perform t.fails('로그인 역할은 작업 상태를 읽을 수 없다', 'select public.friend_alert_ready()', '42501');
  perform t.fails('로그인 역할은 실행 기록을 바꿀 수 없다', 'select public.friend_alert_ran(false)', '42501');
  perform t.fails('로그인 역할은 토큰을 읽을 수 없다', 'select * from public.friend_push_tokens', '42501');
  perform t.fails('로그인 역할은 비교를 대신 실행할 수 없다', format('select public.friend_compare_saves(%L, true)', t.uid(2)), '42501');
end $$;
reset role;
set role anon;
select public.friend_unregister_push(t.key(1));
do $$ begin
  perform t.fails('비로그인은 등록할 수 없다', format('select public.friend_register_push(%L, %L)', t.token(1), t.key(1)), '42501');
  perform t.fails('비로그인은 등록 여부를 볼 수 없다', format('select public.friend_push_registered(%L)', t.key(1)), '42501');
end $$;
reset role;
set role service_role;
select public.friend_alert_prepare(), public.friend_alert_claim(10), public.friend_alert_tickets(), public.friend_alert_ran(null);
do $$ begin perform t.fails('발송 역할도 토큰 표를 직접 읽을 수 없다', 'select * from public.friend_push_tokens', '42501'); end $$;
reset role;
-- 건너뛴 삭제로 남은 기록: 보이지 않고, 새 공개를 막지 않고, 지워진다
do $$
declare p uuid; q uuid; v uuid;
begin
  perform t.clean();
  p := t.pair(1, 2);
  perform t.old(2, '온량', 37.5);
  v := t.put(1, '온량', 37.5);
  insert into public.friend_matches (pair_id, place_a, place_b, week, shared_at) values (p, v, t.uid(901), public.friend_week(), public.friend_now());
  insert into public.friend_judged (pair_id, place_a, place_b, same) values (p, v, t.uid(901), true);
  insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p, t.uid(901), t.uid(2), '온량', '온량');
  perform t.eq('지운 장소의 남은 겹친 곳은 보이지 않는다', t.names(1, p), '{}'::text[]);
  perform t.eq('지운 장소의 남은 겹친 곳은 수에 세지 않는다', (public.friend_state() #>> '{friends,0,overlap_count}')::integer, 0);
  perform t.eq('지운 장소의 남은 겹친 곳이 새 안내를 막지 않는다', t.notice(1), array['친구2:온량']);
  perform public.friend_sweep(p, 1000);
  perform t.eq('지운 장소의 남은 기록을 지운다', (select count(*) from public.friend_matches where place_b = t.uid(901)) + (select count(*) from public.friend_judged where place_b = t.uid(901)) + (select count(*) from public.friend_compared where place_id = t.uid(901)), 0::bigint);
  perform t.eq('살아 있는 겹친 곳은 남긴다', (select count(*) from public.friend_matches), 1::bigint);
  update public.friend_pairs set active = false, ended_at = now();
  perform public.friend_sweep(p, 1000);
  perform t.eq('끊긴 연결에 남은 기록을 지운다', (select count(*) from public.friend_matches) + (select count(*) from public.friend_judged) + (select count(*) from public.friend_compared), 0::bigint);
  update public.friend_pairs set active = true, ended_at = null;
  insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p, t.uid(901), t.uid(2), '온량', '온량');
  perform t.at('2026-12-08 10:00'); perform t.names(1, p);
  perform t.eq('주 1회 비교가 그 연결에 남은 기록을 지운다', (select count(*) from public.friend_compared where place_id = t.uid(901)), 0::bigint);
  delete from auth.users where id = t.uid(2);
  perform t.eq('탈퇴하면 판정 기록까지 지워진다', (select count(*) from public.friend_judged) + (select count(*) from public.friend_compared) + (select count(*) from public.friend_reveals), 0::bigint);
  perform t.eq('서버 역할도 판정 기록을 읽지 못한다', has_table_privilege('service_role', 'public.friend_judged', 'select'), false);
  perform t.eq('정리 함수를 부를 수 없다', has_function_privilege('authenticated', 'public.friend_sweep(uuid, integer)', 'execute'), false);
end $$;
-- 16. 첫 공개 10곳은 한 주에만, 비교를 끝내지 못했을 때의 공개와 끝, 남은 겹친 곳, 기한 정리 -----------------------------
do $$
declare p uuid; i integer; w integer; v uuid; j jsonb;
begin
  -- 첫 공개가 여러 주에 나뉘어도 10곳은 처음 열린 주 하나뿐이다
  perform t.clean(); p := t.pair(1, 2);
  delete from public.friend_reveals;
  update public.friend_pairs set last_batch_week = null;
  perform t.eq('첫 공개 전에는 저장으로 5곳까지', public.friend_week_room(p), 5);
  perform t.eq('첫 비교가 처음 열리는 주는 10곳', public.friend_week_room(p, true), 10);
  insert into public.friend_reveals (pair_id, kind, day, week, place_a, place_b, keys, lat, lng)
  select p, x.kind, x.week, x.week, t.uid(900), t.uid(901), '{}', 0, 0 from (values ('first', public.friend_week(), 2), ('save', public.friend_week(), 3)) x (kind, week, n), generate_series(1, x.n);
  perform t.eq('처음 열린 주는 모두 더해 10곳', public.friend_week_room(p) = 5 and public.friend_week_room(p, true) = 5, true);
  perform t.at('2026-12-08 10:00');
  perform t.eq('다음 주 첫 비교는 주 5곳까지', public.friend_week_room(p, true), 5);
  insert into public.friend_reveals (pair_id, kind, day, week, place_a, place_b, keys, lat, lng)
  select p, x.kind, public.friend_today(), public.friend_week(), t.uid(900), t.uid(901), '{}', 0, 0 from (values ('first', 2), ('save', 2)) x (kind, n), generate_series(1, x.n);
  perform t.eq('다음 주에 또 첫 비교가 열려도 주 5곳', public.friend_week_room(p) = 1 and public.friend_week_room(p, true) = 1, true);
  perform t.at('2026-12-15 10:00');
  insert into public.friend_reveals (pair_id, kind, day, week, place_a, place_b, keys, lat, lng)
  select p, 'first', public.friend_today() - 7, public.friend_week() - 7, t.uid(900), t.uid(901), '{}', 0, 0 from generate_series(1, 4);
  perform t.eq('첫 비교의 남은 몫을 넘지 않는다', public.friend_week_room(p, true), 2);

  -- 첫 조회를 다음 주로 미뤄도 10곳은 한 주뿐이다. 두 주를 더하면 바로 조회한 것과 같다
  perform t.clean();
  for i in 1..30 loop perform t.old(1, '가게' || i, 37 + i * 0.01); perform t.old(2, '가게' || i, 37 + i * 0.01); end loop;
  p := t.pair(1, 2); perform t.at('2026-12-08 10:00'); perform t.names(1, p); perform t.at('2026-12-15 10:00'); perform t.names(1, p);
  perform t.eq('열린 주마다 10곳을 다시 주지 않는다', (select count(*) from (select r.week from public.friend_reveals r group by r.week having count(*) > 5) x), 1::bigint);

  -- 지운 장소의 남은 겹친 곳이 첫 비교의 공개를 막지 않는다
  perform t.clean(); v := t.old(1, '온량', 37.5); perform t.old(2, '온량', 37.5);
  insert into public.friend_profiles (user_id, nickname) values (t.uid(1), '가'), (t.uid(2), '나');
  insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) values (t.uid(1), t.uid(2), public.friend_now(), public.friend_now()) returning id into p;
  insert into public.friend_matches (pair_id, place_a, place_b, week, shared_at) select p, v, t.uid(1000 + n), public.friend_week(), public.friend_now() from generate_series(1, 1500) n;
  perform t.eq('남은 겹친 곳이 첫 비교를 소모하지 않는다', t.names(1, p), array['온량']);

  -- 비교 중 표시: 끝나면 false, 잠시 숨기는 중에도 false
  perform t.login(1); j := public.friend_overlaps(p);
  perform t.eq('끝난 비교는 pending이 아니다', j -> 'pending', 'false'::jsonb);
  perform t.at('2026-12-02 10:00');
  update public.friend_pairs set last_batch_week = null, batch_tries = 1, batch_try_week = public.friend_week(), batch_tried_at = public.friend_now() - interval '30 seconds';
  perform t.eq('끝내지 못한 비교는 pending', public.friend_overlaps(p) -> 'pending', 'true'::jsonb);
  perform t.login(2); perform public.friend_set_profile('나', true); perform t.login(1);
  perform t.eq('상대가 잠시 숨겨도 pending으로 드러나지 않는다', public.friend_overlaps(p) -> 'pending', 'false'::jsonb);
  perform t.login(2); perform public.friend_set_profile('나', false); update public.friend_profiles set hidden_until = null; perform t.login(1);
  perform t.tick('31 seconds');
  perform t.eq('첫 비교는 1분 뒤 이어서 한다', public.friend_overlaps(p) -> 'pending', 'false'::jsonb);

  -- 긴 이름은 비교하지 않는다. NFKC로 늘어나는 이름도 같다
  perform t.clean(); perform t.old(1, repeat('가', 60), 37.5); perform t.old(1, repeat('가', 61), 37.6); perform t.old(1, repeat('㌀', 16), 37.7);
  perform t.eq('이름이 긴 곳은 비교하지 않는다', (select array_agg(x.place_name) from public.friend_pool(t.uid(1)) x), array[repeat('가', 60)]);

  -- 기한 정리: 예약 작업 없이 앱 요청에서 조금씩 지운다
  perform t.clean(); p := t.pair(1, 2);
  perform t.member(3);
  insert into public.friend_invites (inviter_id, code_hash, created_at, expires_at) select t.uid(3), sha256(n::text::bytea), now() - interval '40 days', now() from generate_series(1, 150) n;
  insert into public.friend_pairs (user_a, user_b, active, requested_at, accepted_at, ended_at) values (t.uid(1), t.uid(3), false, now(), now(), now() - interval '190 days');
  insert into public.friend_alerts values (t.uid(1), public.friend_today() - 8), (t.uid(1), public.friend_today() - 7);
  insert into public.friend_alert_runs (user_id, day) values (t.uid(1), public.friend_today() - 8);
  insert into public.friend_save_usage values (p, t.uid(1), public.friend_week() - 7, 3), (p, t.uid(1), public.friend_week(), 3);
  insert into public.friend_compare_attempts values (t.uid(1), public.friend_today() - 2, 3), (t.uid(1), public.friend_today(), 3);
  insert into public.friend_push_tokens values (t.token(1), t.uid(1), sha256('x'), public.friend_now() - interval '61 days');
  update public.friend_pairs set seen_a = seen_a - 7 where id = p;
  perform t.login(1); perform public.friend_overlaps(p);
  perform t.eq('겹친 곳을 그 주 처음 열면 한 번에 100행까지 지운다', (select count(*) from public.friend_invites where created_at < now() - interval '30 days'), 50::bigint);
  perform t.eq('기한이 지난 기록을 지운다', (select count(*) from public.friend_pairs) + (select count(*) from public.friend_alerts) + (select count(*) from public.friend_alert_runs)
    + (select count(*) from public.friend_save_usage) + (select count(*) from public.friend_compare_attempts) + (select count(*) from public.friend_push_tokens), 4::bigint);
  perform public.friend_overlaps(p);
  perform t.eq('같은 주에 다시 열어도 또 지우지 않는다', (select count(*) from public.friend_invites where created_at < now() - interval '30 days'), 50::bigint);
  perform public.friend_create_invite();
  perform t.eq('초대를 만들 때도 지운다', (select count(*) from public.friend_invites where created_at < now() - interval '30 days'), 0::bigint);
  perform t.eq('정리 함수는 앱과 서버 역할이 부를 수 없다', has_function_privilege('authenticated', 'public.friend_purge(integer)', 'execute') or has_function_privilege('service_role', 'public.friend_purge(integer)', 'execute'), false);

  -- 저녁 작업의 정리는 연결 200개까지
  insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p, t.uid(901), t.uid(2), '온량', '온량');
  perform t.at('2026-12-02 19:00'); perform public.friend_alert_prepare();
  perform t.eq('저녁 작업이 지운 장소의 남은 기록을 지운다', (select count(*) from public.friend_compared), 0::bigint);
end $$;
select t.clean();
\o
\echo 알림 시나리오 통과
