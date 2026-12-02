insert into auth.users (id) values ('11111111-1111-4111-8111-111111111111');
insert into public.posts (id, user_id, post_key, source_url, source_platform, caption) values
 ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111','youtube:a','https://www.youtube.com/shorts/aaaaaaaaaaa','youtube','성수 맛집 모음');
insert into public.places (post_id, user_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin, created_at) values
 ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',0,'성수 파스타집','서울 성동구 연무장길 1','양식',37.5446,127.056,'https://map.naver.com/p/search/a','https://map.kakao.com/link/search/a','ai', now() - interval '22 days'),
 ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',1,'<img src=x onerror=alert(1)>','서울 성동구 연무장길 2','한식',37.5447,127.057,'https://map.naver.com/p/search/a','https://map.kakao.com/link/search/a','user', now() - interval '60 days');
