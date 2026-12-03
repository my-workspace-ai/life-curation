\set VERBOSITY terse
set client_min_messages = notice;
\o /dev/null
-- 초대에 붙이는 장소 (20261203140000) --------------------------------------------------------
create function t.invite_with(n integer, ids uuid[]) returns jsonb language plpgsql as $$
begin perform t.member(n); perform t.login(n); perform public.friend_set_profile('친구' || n, false); return public.friend_create_direct_invite(ids); end $$;
create function t.join_save(n integer, i jsonb, pos integer[], p_name text default '나') returns jsonb language plpgsql as $$
begin perform t.member(n); perform t.login(n); return public.friend_join_invite(i ->> 'code', p_name, pos); end $$;
create function t.shown(i jsonb) returns text[] language sql as $$
  select array(select (e ->> 'place_name') collate "C" from jsonb_array_elements(public.friend_public_invite(i ->> 'code') -> 'places') e order by 1) $$;

-- 1. 공개하는 값
do $$
begin
  perform t.eq('동네까지만', public.friend_area('서울특별시 성동구 성수동2가 300-1 101호'), '서울특별시 성동구 성수동2가');
  perform t.eq('도로명은 뺀다', public.friend_area('서울 성동구 아차산로9길 8'), '서울 성동구');
  perform t.eq('동 이름은 그대로', array(select public.friend_area('서울 강남구 ' || x) from unnest(array['역삼1동', '종로3가', '성수동2가', '성수1가1동', '남대문로5가', '영등포동8가', '답십리1동', '본동', '대학동', '가락본동', '삼성2동']) x),
    array(select '서울 강남구 ' || x from unnest(array['역삼1동', '종로3가', '성수동2가', '성수1가1동', '남대문로5가', '영등포동8가', '답십리1동', '본동', '대학동', '가락본동', '삼성2동']) x));
  perform t.eq('읍·면과 시·군·구는 그대로', array[public.friend_area('제주특별자치도 제주시 애월읍 1'), public.friend_area('강원특별자치도 양양군 현남면 2'), public.friend_area('세종특별자치시 한솔동 3')],
    array['제주특별자치도 제주시 애월읍', '강원특별자치도 양양군 현남면', '세종특별자치시 한솔동']);
  perform t.eq('건물 이름은 동네가 아니다', array(select public.friend_area('서울 강남구 ' || x || ' 101호') from unnest(array['현대아파트3동', '갤러리아상가', '갤러리아상가2동', '주공3동', '현대2동', '압구정현대3동', '래미안1동', '가동', '나동', '관리동', '지하상가', '행복빌라2동', '자이3동', '은마상가', '평양냉면']) x),
    array(select '서울 강남구' from generate_series(1, 15)));
  perform t.eq('동 뒤의 건물 이름은 넣지 않는다', public.friend_area('제주시 연동 현대빌라2동'), '제주시 연동');
  perform t.eq('나라 이름은 건너뛴다', public.friend_area('대한민국 경기도 수원시 팔달구 행궁동 1'), '경기도 수원시 팔달구');
  perform t.eq('동네를 모르면 없다', public.friend_area('건물 2층 203호'), null);
  perform t.eq('주소가 없으면 없다', public.friend_area(null), null);
  perform t.eq('지도 링크는 maps.ts와 같다', public.friend_map_links('어니언, 성수 (본점)!', '서울 성동구 아차산로9길 8', 37.5446001, 127.05),
    '{"naver_map_url":"https://map.naver.com/p/search/%EC%96%B4%EB%8B%88%EC%96%B8%2C%20%EC%84%B1%EC%88%98%20(%EB%B3%B8%EC%A0%90)!%20%EC%84%9C%EC%9A%B8%20%EC%84%B1%EB%8F%99%EA%B5%AC?c=127.05,37.5446,17,0,0,0,dh","kakao_map_url":"https://map.kakao.com/link/map/%EC%96%B4%EB%8B%88%EC%96%B8%20%EC%84%B1%EC%88%98%20(%EB%B3%B8%EC%A0%90)!,37.5446,127.05"}'::jsonb);
  perform t.eq('지도 링크: 이름에 지역, 우편번호, 음수', public.friend_map_links('Café O''Hara & 서울', '04794 서울, 성동구', -1.5, 100),
    '{"naver_map_url":"https://map.naver.com/p/search/Caf%C3%A9%20O''Hara%20%26%20%EC%84%9C%EC%9A%B8%20%EC%84%B1%EB%8F%99%EA%B5%AC?c=100,-1.5,17,0,0,0,dh","kakao_map_url":"https://map.kakao.com/link/map/Caf%C3%A9%20O''Hara%20%26%20%EC%84%9C%EC%9A%B8,-1.5,100"}'::jsonb);
  perform t.eq('지도 링크: 주소 없음, 아주 작은 좌표', public.friend_map_links('곳', null, 0.0000001, 12),
    '{"naver_map_url":"https://map.naver.com/p/search/%EA%B3%B3?c=12,0,17,0,0,0,dh","kakao_map_url":"https://map.kakao.com/link/map/%EA%B3%B3,0,12"}'::jsonb);
  perform t.eq('종류는 짧은 낱말만', array[public.friend_invite_category('카페/디저트'), public.friend_invite_category('전화 010-1234-5678'), public.friend_invite_category('<b>'), public.friend_invite_category(null)], array['카페/디저트', null, null, null]);
end $$;

-- 2. 후보와 붙이기
do $$
declare ids uuid[]; i jsonb; j jsonb; other uuid; manual uuid; fake uuid; hidden uuid; visited uuid; ended uuid; bad uuid; k integer;
begin
  for k in 1..7 loop ids := ids || t.save(1, '가게' || k, 37.5 + k * 0.01, 127, make_interval(days => 20 + k), true, null, '서울 성동구 왕십리로 ' || k); end loop;
  perform t.save(1, '가게1', 37.51, 127, '60 days', true, 'youtube:again');
  other := t.save(3, '남의 곳', 37.9, 127);
  manual := t.save(1, '우리 집', 37.8, 127, '1 day'); update public.places set origin = 'user' where id = manual;
  fake := t.save(1, '지어낸 곳', 37.81, 127, '1 day', false);
  hidden := t.save(1, '숨긴 곳', 37.82, 127, '1 day');
  visited := t.save(1, '가 본 곳', 37.83, 127, '1 day'); update public.places set visited_at = now() where id = visited;
  ended := t.save(1, '끝난 팝업', 37.84, 127, '1 day'); update public.places set ends_on = current_date - 2 where id = ended;
  bad := t.save(1, E'속이는‮이름', 37.85, 127, '1 day');
  perform t.member(1); perform t.login(1); perform public.friend_set_profile('친구1', false); perform public.friend_set_place_excluded(hidden, true);
  j := public.friend_invite_candidates();
  perform t.eq('후보는 최근 저장 순서이고 쓸 수 없는 곳과 중복이 없다', array(select e ->> 'place_name' from jsonb_array_elements(j) e), array['가게1', '가게2', '가게3', '가게4', '가게5', '가게6', '가게7']);
  perform t.eq('후보의 열', array(select jsonb_object_keys(j -> 0) order by 1), array['area', 'category', 'place_id', 'place_name']);
  perform t.eq('후보의 동네', j -> 0 ->> 'area', '서울 성동구');
  i := t.invite_with(1, array[ids[2], ids[1], other, manual, fake]);
  perform t.eq('붙일 수 없는 곳은 빼고 이름순', array(select e ->> 'place_name' from jsonb_array_elements(i -> 'places') e), array['가게1', '가게2']);
  perform t.eq('응답의 열', array(select jsonb_object_keys(i -> 'places' -> 0) order by 1), array['area', 'category', 'kakao_map_url', 'naver_map_url', 'place_name', 'position']);
  perform t.fails('여섯 곳은 거절', format('select public.friend_create_direct_invite(%L)', ids[1:6]), 'BAD_REQUEST');
  perform t.fails('null이 섞이면 거절', 'select public.friend_create_direct_invite(array[null]::uuid[])', 'BAD_REQUEST');
  perform t.eq('숨긴 곳·가 본 곳·끝난 곳·속이는 글자는 붙지 않는다', public.friend_create_direct_invite(array[hidden, visited, ended, bad]) -> 'places', '[]'::jsonb);
  perform t.eq('같은 곳을 두 번 보내도 한 번', jsonb_array_length(public.friend_create_direct_invite(array[ids[1], ids[1]]) -> 'places'), 1);
  perform public.friend_cancel_invite(x.id) from public.friend_invites x where x.status = 'open';
  perform t.eq('장소 없이 만들면 전과 같은 응답', public.friend_create_direct_invite() - array['id', 'code', 'expires_at'], '{"direct": true}'::jsonb);
  perform public.friend_set_profile('친구1', true);
  perform t.eq('잠시 숨기는 중에는 후보가 없다', public.friend_invite_candidates(), '[]'::jsonb);
  perform t.eq('잠시 숨기는 중에는 붙지 않는다', public.friend_create_direct_invite(ids[1:2]) -> 'places', '[]'::jsonb);
  perform t.reset();
end $$;

-- 3. 공개 조회와 미리보기
do $$
declare a uuid; b uuid; c uuid; i jsonb; r jsonb; s jsonb;
begin
  a := t.save(1, '어니언', 37.5446, 127.0587, '3 days', true, null, '서울 성동구 아차산로9길 8');
  update public.places set naver_map_url = 'https://map.naver.com/evil', kakao_map_url = 'https://map.kakao.com/evil', category = '카페', mood = '비밀', visit_note = null where id = a;
  b := t.save(1, '밥집', 37.6, 127.1); c := t.save(1, '책방거리', 37.7, 127.1);
  i := t.invite_with(1, array[a, b, c]);
  r := public.friend_public_invite(i ->> 'code');
  perform t.eq('공개 조회의 열', array(select jsonb_object_keys(r) order by 1), array['nickname', 'places']);
  perform t.eq('공개 장소의 열', array(select jsonb_object_keys(r -> 'places' -> 0) order by 1), array['area', 'category', 'kakao_map_url', 'naver_map_url', 'place_name', 'position']);
  perform t.eq('id·도로명·저장된 링크·게시물이 없다', r::text ~ (a::text || '|아차산로|evil|youtu|비밀|00000000-'), false);
  perform t.eq('코드를 소문자와 줄표로 적어도 같다', public.friend_public_invite(lower(regexp_replace(i ->> 'code', '(.{4})', '\1-', 'g'))), r);
  perform t.member(2); perform t.login(2);
  perform t.eq('앱 미리보기도 같은 장소', public.friend_peek_invite(i ->> 'code') -> 'places', r -> 'places');
  perform t.eq('앱 미리보기의 나머지 값은 그대로', array(select jsonb_object_keys(public.friend_peek_invite(i ->> 'code')) order by 1), array['direct', 'expires_at', 'nickname', 'places']);
  perform t.eq('조회해도 초대와 상대의 응답이 바뀌지 않는다', (select row(x.status, x.attempts, x.acceptor_id)::text from public.friend_invites x), '(open,0,)');
  update public.places set visited_at = now() where id = b;
  perform t.eq('다녀와도 그대로다', t.shown(i), array['밥집', '어니언', '책방거리']);
  -- 빼는 변경은 바로
  update public.places set place_name = '밥집2', origin = 'user' where id = b;
  perform t.eq('고치면 빠진다', t.shown(i), array['어니언', '책방거리']);
  delete from public.places where id = c;
  perform t.eq('지우면 빠진다', t.shown(i), array['어니언']);
  perform t.eq('남은 곳의 번호는 그대로다', public.friend_public_invite(i ->> 'code') #> '{places,0,position}', r #> '{places,1,position}');
  perform t.login(1); perform public.friend_set_place_excluded(a, true);
  perform t.eq('모두 빠지면 없는 초대와 같다', public.friend_public_invite(i ->> 'code'), null);
  perform t.login(2); perform t.eq('앱 미리보기는 빈 목록', public.friend_peek_invite(i ->> 'code') -> 'places', '[]'::jsonb);
  delete from public.friend_hidden_places where true;
  perform t.login(1); perform public.friend_set_profile('친구1', true);
  perform t.eq('잠시 숨기면 없는 초대와 같다', public.friend_public_invite(i ->> 'code'), null);
  update public.friend_profiles set paused = false where true;
  perform t.eq('다시 보인다', t.shown(i), array['어니언']);
  update auth.users set banned_until = now() + interval '1 day' where id = t.uid(1);
  perform t.eq('정지', public.friend_public_invite(i ->> 'code'), null);
  update auth.users set banned_until = null, deleted_at = now() where id = t.uid(1);
  perform t.eq('소프트 삭제', public.friend_public_invite(i ->> 'code'), null);
  update auth.users set deleted_at = null where id = t.uid(1);
  update public.friend_invites set expires_at = now() where true;
  perform t.eq('만료', public.friend_public_invite(i ->> 'code'), null);
  update public.friend_invites set expires_at = now() + interval '1 hour', direct = false where true;
  perform t.eq('빌드 8의 초대', public.friend_public_invite(i ->> 'code'), null);
  update public.friend_invites set direct = true where true;
  perform t.eq('없는 코드', public.friend_public_invite('0000000000000000'), null);
  perform t.eq('null 코드', public.friend_public_invite(null), null);
  -- 빌드 8로 수락하면(확인 숫자 대기) 닫힌다
  perform t.login(2); s := public.friend_accept_invite(i ->> 'code', '나');
  perform t.eq('수락됨', public.friend_public_invite(i ->> 'code'), null);
  perform t.login(1); perform public.friend_cancel_invite((i ->> 'id')::uuid);
  perform t.eq('거절', public.friend_public_invite(i ->> 'code'), null);
  i := t.invite_with(1, array[a]); perform public.friend_cancel_invite((i ->> 'id')::uuid);
  perform t.eq('취소', public.friend_public_invite(i ->> 'code'), null);
  i := t.invite_with(1, array[a]); perform t.join_save(3, i, null);
  perform t.eq('연결에 쓴 초대', public.friend_public_invite(i ->> 'code'), null);
  perform t.login(1); perform public.friend_block((select id from public.friend_pairs), null);
  i := t.invite_with(1, array[a]); perform t.login(3);
  perform t.fails('차단당한 회원의 앱 미리보기는 NOT_FOUND', format('select public.friend_peek_invite(%L)', i ->> 'code'), 'NOT_FOUND');
  delete from auth.users where id = t.uid(1);
  perform t.eq('탈퇴', public.friend_public_invite(i ->> 'code'), null);
  perform t.eq('탈퇴하면 붙인 장소도 지워진다', (select count(*) from public.friend_invite_places), 0::bigint);
  perform t.reset();
end $$;

-- 4. 수락하면서 저장
do $$
declare a uuid; b uuid; i jsonb; r jsonb; p uuid; m uuid; before bigint;
begin
  a := t.save(1, '어니언', 37.5446, 127.0587, '3 days', true, null, '서울 성동구 아차산로9길 8');
  update public.places set category = '카페', recommended_menu = '["비밀 메뉴"]', mood = '비밀', ends_on = current_date + 30 where id = a;
  b := t.save(1, '밥집', 37.6, 127.1);
  i := t.invite_with(1, array[a, b]);
  perform t.member(2); perform t.login(2);
  perform t.fails('없는 번호', format('select public.friend_join_invite(%L, %L, array[5])', i ->> 'code', '나'), 'BAD_REQUEST');
  perform t.fails('음수 번호', format('select public.friend_join_invite(%L, %L, array[-1])', i ->> 'code', '나'), 'BAD_REQUEST');
  perform t.fails('null 번호', format('select public.friend_join_invite(%L, %L, array[null]::integer[])', i ->> 'code', '나'), 'BAD_REQUEST');
  perform t.fails('여섯 개', format('select public.friend_join_invite(%L, %L, array[0,0,0,0,0,0])', i ->> 'code', '나'), 'BAD_REQUEST');
  perform t.fails('이름이 없으면 저장도 없다', format('select public.friend_join_invite(%L, null, array[0])', i ->> 'code'), 'NICKNAME_REQUIRED');
  perform t.eq('실패한 수락은 저장하지 않는다', (select count(*) from public.places where user_id = t.uid(2)), 0::bigint);
  r := t.join_save(2, i, array[1]); p := (r ->> 'pair_id')::uuid; m := (r #>> '{places,0,place_id}')::uuid;
  perform t.eq('고른 곳만 저장한다', r -> 'places', jsonb_build_array(jsonb_build_object('position', 1, 'place_id', m, 'post_id', (select post_id from public.places where id = m), 'place_name', '어니언', 'already', false)));
  perform t.eq('저장한 값: 메뉴, 분위기, 마감은 없다', (select row(place_name, address, category, lat, lng, recommended_menu, mood, ends_on, origin, visited_at, is_public)::text from public.places where user_id = t.uid(2)),
    '(어니언,"서울 성동구 아차산로9길 8",카페,37.5446,127.0587,[],,,ai,,f)');
  perform t.eq('지도 링크는 다시 만든다', (select naver_map_url ~ '^https://map.naver.com/p/search/%EC' from public.places where id = m), true);
  perform t.eq('게시물: 원본 영상과 캡션이 없다', (select row(source_platform, source_url, caption, thumbnail_path)::text from public.posts where user_id = t.uid(2)), '(friend,"","",)');
  perform t.eq('바로 둘 다 찜한 곳', t.names(2, p), array['어니언']);
  perform t.eq('초대한 사람에게도', t.names(1, p), array['어니언']);
  perform t.eq('초대한 사람에게는 본인의 행이다', public.friend_overlaps(p) #>> '{places,0,place_id}', a::text);
  perform t.eq('겹친 수', public.friend_state() #>> '{friends,0,overlap_count}', '1');
  perform t.eq('초대한 사람에게 고르지 않은 곳이나 저장한 사람의 id가 없다', public.friend_state()::text like '%' || t.uid(2) || '%', false);
  r := t.join_save(2, i, array[1], null);
  perform t.eq('다시 불러도 같은 결과', r #>> '{places,0,place_id}', m::text);
  perform t.eq('다시 불러도 already는 그대로', r #> '{places,0,already}', 'false'::jsonb);
  perform t.eq('다시 부를 때 고른 새 번호는 저장하지 않는다', jsonb_array_length(t.join_save(2, i, array[0, 1], null) -> 'places'), 1);
  perform t.eq('장소는 하나', (select count(*) from public.places where user_id = t.uid(2)), 1::bigint);
  update public.friend_pairs set connected_at = now() - interval '11 minutes' where true;
  perform t.eq('10분이 지나면 초대의 장소를 다시 알려 주지 않는다', t.join_save(2, i, array[0, 1], null) -> 'places', '[]'::jsonb);
  -- 다른 사람이 저장했다고 다시 알리지 않는다
  perform t.login(2); perform t.eq('저장할 때의 안내가 없다', public.friend_saved_overlaps(null) -> 'notices', '[]'::jsonb);
  -- 초대한 사람이 원본을 지우면 겹친 곳에서는 빠지고 저장한 곳은 남는다
  delete from public.places where id = a;
  perform t.eq('원본을 지우면 겹친 곳에서 빠진다', t.names(2, p), '{}'::text[]);
  perform t.eq('저장한 곳은 남는다', (select count(*) from public.places where id = m), 1::bigint);
  perform t.login(1); perform public.friend_disconnect(p);
  perform t.eq('끊어도 남는다', (select count(*) from public.places where id = m), 1::bigint);
  perform t.reset();
end $$;

-- 5. 이미 저장한 곳, 숨긴 곳, 고친 곳, 잠시 숨기기, 그사이 바뀐 곳
do $$
declare a uuid; b uuid; c uuid; d uuid; e uuid; mine uuid; i jsonb; r jsonb; p uuid;
begin
  a := t.save(1, '어니언', 37.5446, 127.0587); b := t.save(1, '밥집나무', 37.6, 127.1); c := t.save(1, '책방거리', 37.7, 127.1); d := t.save(1, '하늘찻집', 37.8, 127.1); e := t.save(1, '지울곳', 37.9, 127.1);
  mine := t.save(2, '어니언', 37.5447, 127.0588);
  perform t.save(2, '밥집나무', 37.6, 127.1); update public.places set origin = 'user' where user_id = t.uid(2) and place_name = '밥집나무';
  perform t.login(2); perform public.friend_set_profile('나', false);
  insert into public.friend_hidden_places (user_id, key, lat, lng) values (t.uid(2), public.friend_name_key('책방거리'), 37.7, 127.1);
  i := t.invite_with(1, array[a, b, c, d, e]);
  delete from public.places where id = e;
  r := t.join_save(2, i, array[0, 1, 2, 3, 4]); p := (r ->> 'pair_id')::uuid;
  perform t.eq('지운 곳은 빠지고 이미 저장한 곳은 already', array(select (x ->> 'place_name' || (x ->> 'already')) collate "C" from jsonb_array_elements(r -> 'places') x order by 1), array['밥집나무true', '어니언true', '책방거리false', '하늘찻집false']);
  perform t.eq('이미 저장한 곳은 기존 행', (select x ->> 'place_id' from jsonb_array_elements(r -> 'places') x where x ->> 'place_name' = '어니언'), mine::text);
  perform t.eq('중복 저장하지 않는다', (select count(*) from public.places where user_id = t.uid(2)), 4::bigint);
  perform t.eq('직접 고친 곳과 숨긴 곳은 열지 않는다', t.names(1, p), array['어니언', '하늘찻집']);
  perform t.reset();
  a := t.save(1, '어니언', 37.5446, 127.0587); i := t.invite_with(1, array[a]);
  perform t.member(2); perform t.login(2); perform public.friend_set_profile('나', true);
  r := t.join_save(2, i, array[0], null); p := (r ->> 'pair_id')::uuid;
  perform t.eq('잠시 숨기는 회원은 저장만 한다', row(jsonb_array_length(r -> 'places'), (select count(*) from public.friend_matches))::text, '(1,0)');
  update public.friend_profiles set paused = false where true;
  perform t.eq('켜도 바로 열리지 않는다', t.names(1, p), '{}'::text[]);
  perform t.reset();
  -- 초대한 사람이 잠시 숨기면 저장하지 않는다
  a := t.save(1, '어니언', 37.5446, 127.0587); i := t.invite_with(1, array[a]); perform t.login(1); perform public.friend_set_profile('친구1', true);
  r := t.join_save(2, i, array[0]);
  perform t.eq('숨긴 초대에서는 저장하지 않고 연결만', row(r ->> 'result', r -> 'places')::text, '(connected,[])');
  perform t.reset();
  -- 빌드 8의 초대
  perform t.member(1); perform t.login(1); perform public.friend_set_profile('가', false); i := public.friend_create_invite();
  perform t.eq('빌드 8의 초대는 번호를 보내도 숫자 확인', t.join_save(2, i, array[0]) ->> 'result', 'check');
  perform t.eq('저장하지 않는다', (select count(*) from public.places), 0::bigint);
  -- 저장 중 실패하면 연결도 되돌린다
  perform t.reset();
  a := t.save(1, '어니언', 37.5446, 127.0587); i := t.invite_with(1, array[a]); perform t.member(2); perform t.login(2);
  alter table public.places add constraint t_fail check (user_id <> '00000000-0000-4000-8000-000000000002');
  perform t.fails('저장이 실패하면 수락도 실패', format('select public.friend_join_invite(%L, %L, array[0])', i ->> 'code', '나'), '23514');
  alter table public.places drop constraint t_fail;
  perform t.eq('연결도 저장도 없다', (select count(*) from public.friend_pairs) + (select count(*) from public.posts where user_id = t.uid(2)), 0::bigint);
  perform t.eq('초대는 열려 있다', t.join_save(2, i, array[0]) ->> 'result', 'connected');
  perform t.reset();
end $$;

-- 6. 상한과 떠보기 방어: 초대한 사람이 공개한 곳만 상한 밖에서 연다
do $$
declare ids uuid[]; i jsonb; p uuid; k integer; n integer;
begin
  for k in 1..20 loop perform t.save(1, '공통' || k || '호집', 37.5 + k * 0.01, 127); perform t.save(2, '공통' || k || '호집', 37.5 + k * 0.01, 127); end loop;
  for k in 1..5 loop ids := ids || t.save(1, '초대' || k || '호집', 38 + k * 0.01, 127, '2 days'); end loop;
  i := t.invite_with(1, ids);
  p := (t.join_save(2, i, array[0, 1, 2, 3, 4]) ->> 'pair_id')::uuid;
  perform t.eq('첫 조회: 공개한 5곳과 첫 공개 10곳', cardinality(t.names(2, p)), 15);
  perform t.eq('첫 공개의 기록은 10곳', (select count(*) from public.friend_reveals where kind = 'first'), 10::bigint);
  perform t.eq('초대로 연 곳의 기록은 5곳', (select count(*) from public.friend_reveals where kind = 'invite'), 5::bigint);
  perform t.next_week(p);
  perform t.eq('다음 주는 2곳', cardinality(t.names(2, p)), 17);
  -- 공개하지 않은 곳은 저장해도 초대로 열리지 않는다
  perform t.eq('초대에 없는 번호로 열 수 없다', (select count(*) from public.friend_reveals where kind = 'invite'), 5::bigint);
  -- 다시 연결해도 첫 비교를 주지 않고, 초대로 저장했던 곳을 지우고 다시 저장해도 다시 알리지 않는다
  perform t.login(2); perform public.friend_disconnect(p);
  i := t.invite_with(1, ids[1:1]);
  perform t.join_save(2, i, array[0], null);
  perform t.eq('다시 연결: 공개한 곳만', t.names(2, p), array['초대1호집']);
  delete from public.places where user_id = t.uid(2) and place_name = '초대2호집';
  perform t.save(2, '초대2호집', 38.02, 127, '-1 minute');
  perform t.login(2); perform public.friend_saved_overlaps(null);
  perform t.eq('다시 저장해도 저장할 때의 비교로 열지 않는다', (select count(*) from public.friend_matches where source = 'save'), 0::bigint);
  perform t.reset();
  -- 바로 보고 감춘 벌칙은 그대로다
  perform t.member(1); perform t.member(2);
  p := t.connect(1, 2); perform t.save(1, '벌칙집', 37.5, 127, '1 hour');
  update public.friend_pairs set connected_at = now() - interval '2 hours' where true;
  perform t.save(2, '벌칙집', 37.5, 127, '10 minutes'); perform t.login(2); perform public.friend_saved_overlaps(null);
  delete from public.places where user_id = t.uid(2);
  perform t.eq('벌칙 기록', (select bool_or(evaded) from public.friend_reveals), true);
  perform t.login(2); perform public.friend_disconnect(p);
  perform t.join_save(2, t.invite_with(1, array[t.save(1, '새곳집', 37.9, 127)]), array[0], null);
  perform t.eq('초대로 다시 연결해도 벌칙이 남는다', public.friend_instant_allowed(p, t.uid(2)), false);
  perform t.reset();
end $$;

-- 6-1. 친구가 보낸 게시물(source_platform = 'friend')은 초대를 수락할 때만 만든다
do $$
declare v_places jsonb := '[{"place_name":"가짜","lat":37.5,"lng":127,"naver_map_url":"https://map.naver.com/a","kakao_map_url":"https://map.kakao.com/a"}]';
begin
  perform t.member(1); perform t.login(1);
  perform t.fails('회원은 friend 게시물을 만들 수 없다', format('select public.save_analysis(%L, %L, %L, %L, null, null, %L)', 'friend:evil', 'https://evil.example/x', 'friend', '지어낸 글', v_places), '23514');
  perform t.fails('글이 비어도 주소가 있으면 만들 수 없다', format('select public.save_analysis(%L, %L, %L, %L, null, null, %L)', 'friend:evil', 'https://evil.example/x', 'friend', '', v_places), '23514');
  perform t.fails('주소가 비면 만들 수 없다', format('select public.save_analysis(%L, %L, %L, %L, null, null, %L)', 'friend:evil', '', 'friend', '', v_places), '22023');
  perform t.fails('null은 거절', format('select public.save_analysis(%L, %L, %L, null, null, null, %L)', 'friend:evil', 'https://evil.example/x', 'friend', v_places), '22023');
  perform t.fails('플랫폼이 null이면 거절', format('select public.save_analysis(%L, %L, null, %L, null, null, %L)', 'x:1', 'https://youtu.be/x', 'c', v_places), '23502');
  perform t.eq('만들어진 게시물이 없다', (select count(*) from public.posts), 0::bigint);
  perform t.eq('영상 게시물은 그대로 저장한다', (select count(*) from public.save_analysis('youtube:ok', 'https://youtu.be/ok', 'youtube', '', null, null, v_places)), 1::bigint);
  perform t.reset();
end $$;

-- 7. 권한과 실제 역할
do $$
begin
  perform t.eq('anon은 공개 조회를 직접 부르지 못한다', has_function_privilege('anon', 'public.friend_public_invite(text)', 'execute'), false);
  perform t.eq('로그인한 회원도 부르지 못한다', has_function_privilege('authenticated', 'public.friend_public_invite(text)', 'execute'), false);
  perform t.eq('서버는 부른다', has_function_privilege('service_role', 'public.friend_public_invite(text)', 'execute'), true);
  perform t.eq('예전 서명이 남지 않았다', (select count(*) from pg_proc where proname in ('friend_create_direct_invite', 'friend_join_invite')), 2::bigint);
end $$;
select t.save(1, '어니언', 37.5446, 127.0587);
select t.invite(1);
select set_config('t.code', public.friend_create_direct_invite(array[(public.friend_invite_candidates() #>> '{0,place_id}')::uuid]) ->> 'code', false);
grant execute on all functions in schema t to authenticated, service_role;
set role service_role;
select t.eq('서버 역할로 읽는다', public.friend_public_invite(current_setting('t.code')) #>> '{places,0,place_name}', '어니언');
select t.fails('서버 역할도 테이블은 읽지 못한다', 'select * from public.friend_invite_places', '42501');
reset role;
select t.member(2); select t.login(2);
set role authenticated;
select t.fails('로그인 역할은 붙인 장소를 읽지 못한다', 'select * from public.friend_invite_places', '42501');
select t.eq('로그인 역할로 수락하며 저장한다', jsonb_array_length(public.friend_join_invite(current_setting('t.code'), '나', array[0]) -> 'places'), 1);
reset role;
select t.reset();
\o
\echo 초대 장소 시나리오 통과
