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
-- 약속 날짜, 코스 붙이기, 담기. 만든 사람은 a1, a2·a3, 서로 담는다
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a2'), ('00000000-0000-0000-0000-0000000000a3');
create function public.lp_login2() returns uuid language plpgsql as $$ declare u uuid := ('00000000-0000-0000-0000-0000000000a' || (1 + floor(random() * 3)))::uuid; begin
  perform set_config('request.jwt.claim.sub', u::text, true); return u; end $$;
create function public.lp_plan(u uuid) returns uuid language plpgsql as $$
declare v uuid; a uuid[]; c uuid; begin
  insert into public.polls (user_id, region_label, request_id) values (u, '성수', gen_random_uuid()) returning id into v;
  insert into public.poll_options (poll_id, position, place_name, address, lat, lng) select v, i, '약속 장소' || i, '서울 성동구 연무장길 1', 37.5, 127 from generate_series(0, 2) i;
  update public.polls set closed_at = now(), decided_position = 0 where id = v;
  c := public.save_course('c', '성수', public.drawer_today() + 4, 'walk', null, '[{"slot":"lunch","source":"suggested","place_name":"l1","lat":37.5,"lng":127,"naver_map_url":"https://map.naver.com/x","kakao_map_url":"https://map.kakao.com/x"}]');
  perform public.set_poll_course(v, c);
  return v;
end $$;
create procedure public.load_plan_make() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  if (select count(*) from public.polls where user_id = u and decided_position is not null) < 12 then perform public.lp_plan(u); end if;
  delete from public.courses where user_id = u and id in (select id from public.courses where user_id = u and received_token is null order by random() limit (case when random() < 0.2 then 1 else 0 end));
exception when sqlstate '22023' or sqlstate 'P0002' then null;
end $$;
create procedure public.load_plan_date() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  perform public.set_poll_date(id, case when random() < 0.2 then null else public.drawer_today() + (random() * 60)::int end) from (select id from public.polls where user_id = u and decided_position is not null order by random() limit 1) x;
exception when sqlstate '22023' or sqlstate 'P0002' then null;
end $$;
create procedure public.load_plan_course_date() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  perform public.set_course_date(id, public.drawer_today() + (random() * 60)::int) from (select id from public.courses where user_id = u and title = 'c' order by random() limit 1) x;
exception when sqlstate '22023' or sqlstate 'P0002' then null;
end $$;
create procedure public.load_plan_attach() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  perform public.set_poll_course(p.id, case when random() < 0.2 then null else (select id from public.courses where user_id = u and received_token is null order by random() limit 1) end)
  from (select id from public.polls where user_id = u and decided_position is not null order by random() limit 1) p;
exception when sqlstate '22023' or sqlstate 'P0002' then null;
end $$;
create procedure public.load_plan_decide() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  perform public.close_poll(id, (random() * 2)::smallint) from (select id from public.polls where user_id = u and decided_position is not null order by random() limit 1) x;
exception when sqlstate '22023' or sqlstate 'P0002' then null;
end $$;
create procedure public.load_plan_delete() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  if random() < 0.0005 then perform public.delete_poll(id) from (select id from public.polls where user_id = u and decided_position is not null order by random() limit 1) x; end if;
exception when sqlstate 'P0002' then null;
end $$;
create procedure public.load_plan_receive() language plpgsql as $$ declare u uuid := public.lp_login2(); r jsonb; begin
  delete from public.analyze_rate_limits where key like 'plan-receive%';
  commit;
  perform set_config('request.jwt.claim.sub', u::text, true);
  begin
  r := public.save_received_course((select token from public.polls where user_id <> u and decided_position is not null order by random() limit 1), random() < 0.7);
  perform public.received_plans();
  exception when sqlstate '22023' or sqlstate 'P0002' then null;
  end;
end $$;
create procedure public.load_plan_activate() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  if random() < 0.5 then perform public.set_course_status(id, case when random() < 0.7 then 'planned' else 'done' end) from (select id from public.courses where user_id = u order by random() limit 1) x;
  else perform public.save_stop_review(id, 5::smallint, 'x') from (select id from public.course_stops where user_id = u order by random() limit 1) x; end if;
exception when sqlstate '22023' or sqlstate 'P0002' or foreign_key_violation then null;
end $$;
-- 담는 중인 회원의 탈퇴와 만든 사람의 탈퇴
create procedure public.load_plan_withdraw() language plpgsql as $$
declare a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); v uuid; t text; begin
  insert into auth.users (id) values (a), (b);
  commit;
  perform set_config('request.jwt.claim.sub', a::text, true);
  v := public.lp_plan(a);
  commit;
  perform set_config('request.jwt.claim.sub', b::text, true);
  perform public.save_received_course((select token from public.polls where id = v), false);
  commit;
  delete from auth.users where id = case when random() < 0.5 then a else b end;
  commit;
  delete from auth.users where id in (a, b);
end $$;
-- 탈퇴와 담기를 같은 회원에 동시에
create procedure public.load_plan_race() language plpgsql as $$
declare u uuid; begin
  select id into u from auth.users where id::text like 'dddddddd-%' order by random() limit 1;
  if random() < 0.3 and u is not null then
    delete from auth.users where id = u;
  elsif u is null or random() < 0.2 then
    insert into auth.users (id) values (('dddddddd' || substr(gen_random_uuid()::text, 9))::uuid);
  else
    perform set_config('request.jwt.claim.sub', u::text, true);
    if random() < 0.3 then perform public.lp_plan(u);
    else perform public.save_received_course((select token from public.polls where user_id <> u and decided_position is not null order by random() limit 1), true); end if;
  end if;
exception when sqlstate '22023' or sqlstate 'P0002' or foreign_key_violation or insufficient_privilege then null;
end $$;
-- 친구에게 보내기: 보내기, 취소, 닫기, 본 것, 알림 가져가기, 끊기와 다시 잇기, 투표·연결 정리, 보낸 사람과 받는 사람의 탈퇴
create function public.ls_join(a uuid, b uuid) returns uuid language plpgsql as $$ declare v uuid; begin
  insert into public.friend_profiles (user_id, nickname) values (a, '가'), (b, '나') on conflict do nothing;
  insert into public.friend_pairs (user_a, user_b, requested_at, accepted_at) values (least(a, b), greatest(a, b), now(), now())
    on conflict (user_a, user_b) do update set active = true, ended_at = null, connected_at = now() returning id into v;
  return v;
end $$;
select public.ls_join(('00000000-0000-0000-0000-0000000000a' || a)::uuid, ('00000000-0000-0000-0000-0000000000a' || b)::uuid) from (values (1, 2), (1, 3), (2, 3)) t (a, b);
insert into public.friend_push_tokens (token, user_id, device_hash) select 'ExponentPushToken[load' || n || 'xxxxxxxxxx]', ('00000000-0000-0000-0000-0000000000a' || n)::uuid, sha256(n::text::bytea) from generate_series(1, 3) n;
create procedure public.load_share_send() language plpgsql as $$ declare u uuid := public.lp_login2(); v uuid; f uuid[]; begin
  delete from public.analyze_rate_limits where key like 'plan-send%' and random() < 0.5;
  commit;
  perform set_config('request.jwt.claim.sub', u::text, true);
  select id into v from public.polls where user_id = u and decided_position is not null order by random() limit 1;
  select array_agg(id order by random()) into f from public.friend_pairs where u in (user_a, user_b);
  begin
    if random() < 0.3 then perform public.plan_unsend(v, f[1:10]); else perform public.plan_send(v, f[1:10]); end if;
  exception when sqlstate '22023' or sqlstate 'P0002' then null;
  end;
  commit;
  perform public.plan_push_claim(u, v, f);
end $$;
create procedure public.load_share_inbox() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  perform public.plan_inbox(random() < 0.7);
  perform public.my_polls();
  if random() < 0.3 then perform public.plan_dismiss(id) from (select id from public.plan_shares where recipient_id = u order by random() limit 1) x; end if;
exception when sqlstate 'P0002' then null;
end $$;
create procedure public.load_share_pair() language plpgsql as $$ declare u uuid := public.lp_login2(); begin
  begin
    if random() < 0.5 then
      perform public.friend_disconnect(id) from (select id from public.friend_pairs where u in (user_a, user_b) order by random() limit 1) x;
    else
      update public.friend_pairs set active = true, ended_at = null, connected_at = now() where id = (select id from public.friend_pairs where u in (user_a, user_b) order by random() limit 1);
    end if;
  exception when sqlstate 'P0002' then null;
  end;
  commit;
  -- 끊은 지 오래된 연결의 정리
  update public.friend_pairs set ended_at = now() - interval '181 days' where not active and random() < 0.1;
  commit;
  perform public.friend_purge(100);
  commit;
  if random() < 0.2 then perform public.ls_join('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2'); end if;
end $$;
create procedure public.load_share_purge() language plpgsql as $$ begin
  update public.polls set purge_at = now() where id in (select id from public.polls where user_id::text like '00000000-%' and decided_position is not null and random() < 0.02 order by id limit 2 for update skip locked);
  commit;
  perform public.purge_expired_polls();
  perform public.plan_share_sweep();
end $$;
-- 서로 보낸 두 회원과 고정 회원. 보내는 중에 어느 쪽이든 탈퇴한다
create procedure public.load_share_withdraw() language plpgsql as $$
declare a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); v uuid; w uuid; f uuid; begin
  insert into auth.users (id) values (a), (b);
  f := public.ls_join(a, b);
  perform public.ls_join(a, '00000000-0000-0000-0000-0000000000a1');
  perform set_config('request.jwt.claim.sub', a::text, true); v := public.lp_plan(a);
  perform set_config('request.jwt.claim.sub', b::text, true); w := public.lp_plan(b);
  commit;
  perform set_config('request.jwt.claim.sub', a::text, true);
  perform public.plan_send(v, array(select id from public.friend_pairs where a in (user_a, user_b)));
  commit;
  perform set_config('request.jwt.claim.sub', b::text, true);
  perform public.plan_send(w, array[f]);
  commit;
  perform set_config('request.jwt.claim.sub', '', true);
  if random() < 0.5 then delete from auth.users where id in (a, b);
  else delete from auth.users where id = case when random() < 0.5 then a else b end; commit; delete from auth.users where id in (a, b); end if;
end $$;
create procedure public.load_share_race() language plpgsql as $$
declare u uuid; o uuid; begin
  select id into u from auth.users where id::text like 'eeeeeeee-%' order by random() limit 1;
  select id into o from auth.users where id::text like 'eeeeeeee-%' and id <> u order by random() limit 1;
  if u is null or o is null or random() < 0.2 then
    insert into auth.users (id) values (('eeeeeeee' || substr(gen_random_uuid()::text, 9))::uuid);
  elsif random() < 0.2 then
    delete from auth.users where id = u;
  else
    perform set_config('request.jwt.claim.sub', u::text, true);
    if random() < 0.2 then perform public.ls_join(u, o); perform public.lp_plan(u);
    elsif random() < 0.5 then perform public.plan_send((select id from public.polls where user_id = u and decided_position is not null order by random() limit 1), array(select id from public.friend_pairs where u in (user_a, user_b) limit 10));
    else perform public.plan_inbox(true); perform public.plan_dismiss((select id from public.plan_shares where recipient_id = u limit 1)); end if;
  end if;
exception when sqlstate '22023' or sqlstate 'P0002' or foreign_key_violation or insufficient_privilege then null;
end $$;
