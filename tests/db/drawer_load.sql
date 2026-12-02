-- 교착 부하용 프로시저 (tests/db/drawer.sh --load). pgbench 가 load_* 를 연결 2개씩 20초 동안 동시에 부른다.
-- 장소가 없거나 이미 지워진 경우처럼 예상한 오류만 넘긴다. 교착(40P01)은 다시 던진다.
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a1');
insert into public.user_profiles (user_id, drawer_started_at) values ('00000000-0000-0000-0000-0000000000a1', now())
  on conflict (user_id) do update set drawer_started_at = now();
create function public.lp_post() returns void language plpgsql as $$
declare v uuid; begin
  insert into public.posts (user_id, post_key, source_url, source_platform, caption)
  values ('00000000-0000-0000-0000-0000000000a1', gen_random_uuid()::text, 'https://youtu.be/l', 'youtube', 'c') returning id into v;
  insert into public.places (post_id, user_id, position, place_name, category, naver_map_url, kakao_map_url, lat, lng)
  select v, '00000000-0000-0000-0000-0000000000a1', i, 'l' || i, 'a', 'https://map.naver.com/x', 'https://map.kakao.com/x', 37.5, 127.0 from generate_series(0, 4) i;
end $$;
select public.lp_post() from generate_series(1, 4);
create function public.lp_login() returns void language sql as $$ select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true) $$;
create function public.lp_places(n int) returns uuid[] language sql volatile as $$
  select array_agg(id) from (select id from public.places where user_id = '00000000-0000-0000-0000-0000000000a1' order by random() limit n) x $$;

create procedure public.load_poll_make() language plpgsql as $$
declare v uuid; a uuid[] := public.lp_places(4); r uuid; begin
  insert into public.polls (user_id, region_label, request_id, poll_date, closes_at, purge_at)
  values ('00000000-0000-0000-0000-0000000000a1', '성수', gen_random_uuid(), public.drawer_today() + 5, now() + interval '3 days',
          case when random() < 0.5 then now() else now() + interval '9 days' end) returning id into v;
  foreach r in array coalesce(a, '{}') loop
    perform 1 from public.places p where p.id = r for share;
    if found then
      insert into public.poll_options (poll_id, position, place_id, place_name, category) select v, coalesce(max(position), -1) + 1, r, 'x', 'a' from public.poll_options where poll_id = v;
    end if;
  end loop;
end $$;
create procedure public.load_poll_delete() language plpgsql as $$ begin
  perform public.lp_login();
  perform public.delete_poll(id) from (select id from public.polls order by random() limit 1) x;
exception when no_data_found or sqlstate 'P0002' then null;
end $$;
create procedure public.load_poll_close() language plpgsql as $$ begin
  perform public.lp_login();
  perform public.close_poll(id, null) from (select id from public.polls where purge_at > now() order by random() limit 1) x;
exception when sqlstate 'P0002' then null;
end $$;
create procedure public.load_purge() language plpgsql as $$ begin perform public.purge_expired_polls(); end $$;
create procedure public.load_take_out() language plpgsql as $$ begin
  perform public.lp_login();
  perform public.take_out_places(public.lp_places(12));
exception when sqlstate '22023' then null;
end $$;
create procedure public.load_start() language plpgsql as $$
declare v uuid := (public.lp_places(1))[1]; begin
  update public.places set drawer_on = null where id = v;
  commit;
  perform public.lp_login();
  perform public.start_drawer();
end $$;
create procedure public.load_place_edit() language plpgsql as $$
declare v uuid := (public.lp_places(1))[1]; begin
  perform public.lp_login();
  update public.places set place_name = 'e' || random(), category = case when random() < 0.5 then 'a' else 'b' end where id = v;
end $$;
create procedure public.load_place_delete() language plpgsql as $$
declare v uuid := (public.lp_places(1))[1]; begin
  perform public.lp_login();
  delete from public.places where id = v;
end $$;
create procedure public.load_post_delete() language plpgsql as $$
declare v uuid := (select id from public.posts where user_id = '00000000-0000-0000-0000-0000000000a1' order by random() limit 1); begin
  perform public.lp_post();
  commit;
  perform public.lp_login();
  delete from public.posts where id = v;
end $$;
create procedure public.load_visit() language plpgsql as $$ begin
  perform public.lp_login();
  perform public.set_place_visit((public.lp_places(1))[1], random() < 0.5, null);
exception when sqlstate 'P0002' then null;
end $$;
create procedure public.load_later() language plpgsql as $$ begin
  perform public.lp_login();
  perform public.set_place_later((public.lp_places(1))[1], random() < 0.5);
exception when sqlstate 'P0002' or sqlstate '22023' then null;
end $$;
create procedure public.load_holds() language plpgsql as $$ begin
  perform public.lp_login();
  perform public.drawer_holds();
end $$;
create procedure public.load_course() language plpgsql as $$
declare v uuid; a uuid[] := public.lp_places(3); begin
  perform public.lp_login();
  begin
  insert into public.courses (user_id, title, transport, course_date) values ('00000000-0000-0000-0000-0000000000a1', 'c', 'walk', public.drawer_today() + 2) returning id into v;
  insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, lat, lng, naver_map_url, kakao_map_url)
  select v, '00000000-0000-0000-0000-0000000000a1', row_number() over () - 1, 'lunch', 'saved', x, 'x', 37, 127, 'https://map.naver.com/x', 'https://map.kakao.com/x' from unnest(a) x;
  exception when foreign_key_violation then null;
  end;
  commit;
  delete from public.courses where id = v;
end $$;
-- 만료된 투표가 있는 회원의 탈퇴와 정리를 동시에 실행한다
create procedure public.load_account() language plpgsql as $$
declare u uuid := gen_random_uuid(); v uuid; p uuid; begin
  insert into auth.users (id) values (u);
  for i in 1 .. 3 loop
    insert into public.posts (user_id, post_key, source_url, source_platform, caption) values (u, i::text, 'https://youtu.be/l', 'youtube', 'c') returning id into v;
    insert into public.places (post_id, user_id, position, place_name, naver_map_url, kakao_map_url, lat, lng)
    select v, u, k, 'l' || k, 'https://map.naver.com/x', 'https://map.kakao.com/x', 37.5, 127.0 from generate_series(0, 4) k;
  end loop;
  for i in 1 .. 4 loop
    insert into public.polls (user_id, region_label, request_id, purge_at) values (u, '성수', gen_random_uuid(), now()) returning id into p;
    insert into public.poll_options (poll_id, position, place_id, place_name)
    select p, row_number() over () - 1, x.id, 'x' from (select id from public.places where user_id = u order by random() limit 5) x;
  end loop;
  commit;
  delete from auth.users where id = u;
end $$;
