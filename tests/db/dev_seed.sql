insert into auth.users (id) values ('11111111-1111-4111-8111-111111111111');
insert into public.posts (id, user_id, post_key, source_url, source_platform, caption) values
 ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111','youtube:a','https://www.youtube.com/shorts/aaaaaaaaaaa','youtube','성수 맛집 모음');
insert into public.places (post_id, user_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin, created_at) values
 ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',0,'성수 파스타집','서울 성동구 연무장길 1','양식',37.5446,127.056,'https://map.naver.com/p/search/a','https://map.kakao.com/link/search/a','ai', now() - interval '22 days'),
 ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',1,'<img src=x onerror=alert(1)>','서울 성동구 연무장길 2','한식',37.5447,127.057,'https://map.naver.com/p/search/a','https://map.kakao.com/link/search/a','user', now() - interval '60 days');

-- 두 번째 회원과 친구 흐름 확인용 장소. 앞의 두 곳만 겹친다 (서버 분석 증거는 analyze_cache 트리거가 남긴다)
insert into auth.users (id) values ('22222222-2222-4222-8222-222222222222');
create function pg_temp.seed(p_user uuid, p_key text, p_places jsonb) returns void language plpgsql as $$
declare v_post uuid; v_places jsonb;
begin
  select jsonb_agg(e || jsonb_build_object('naver_map_url', 'https://map.naver.com/p/search/a', 'kakao_map_url', 'https://map.kakao.com/link/search/a')) into v_places from jsonb_array_elements(p_places) e;
  insert into public.analyze_cache (key, platform, version, payload, expires_at)
  values (p_key, 'youtube', '1', jsonb_build_object('caption', '성수 나들이', 'thumbnailUrl', null, 'places', v_places), now() + interval '30 days');
  perform set_config('request.jwt.claim.sub', p_user::text, false);
  select s.post_id into v_post from public.save_analysis(p_key, 'https://www.youtube.com/shorts/bbbbbbbbbbb', 'youtube', '성수 나들이', null, null, v_places) s;
  update public.posts set created_at = now() - interval '20 days' where id = v_post;
  update public.places set created_at = now() - interval '20 days' where post_id = v_post;
end $$;
select pg_temp.seed('11111111-1111-4111-8111-111111111111', 'youtube:friends-a', '[
 {"place_name":"연무장 곳간","address":"서울 성동구 연무장길 21","category":"한식","lat":37.5441,"lng":127.0561},
 {"place_name":"서울숲 온실커피","address":"서울 성동구 서울숲길 8","category":"카페","lat":37.5461,"lng":127.0431},
 {"place_name":"망원 달빛소금","address":"서울 마포구 망원로 3","category":"베이커리","lat":37.5561,"lng":126.9051}]');
select pg_temp.seed('22222222-2222-4222-8222-222222222222', 'youtube:friends-b', '[
 {"place_name":"연무장 곳간","address":"서울 성동구 연무장길 21","category":"한식","lat":37.5441,"lng":127.0561},
 {"place_name":"서울숲 온실커피","address":"서울 성동구 서울숲길 8","category":"카페","lat":37.5461,"lng":127.0431},
 {"place_name":"익선 한옥다방","address":"서울 종로구 익선동 12","category":"카페","lat":37.5741,"lng":126.9891}]');
