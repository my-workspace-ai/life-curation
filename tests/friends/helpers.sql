\set VERBOSITY terse
create schema t;
grant usage on schema t to public;
create function t.uid(n integer) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function t.member(n integer) returns uuid language plpgsql as $$
begin
  insert into auth.users (id, created_at) values (t.uid(n), now() - interval '90 days') on conflict do nothing;
  return t.uid(n);
end $$;
create function t.login(n integer) returns void language sql as $$ select set_config('request.jwt.claim.sub', t.uid(n)::text, false); select null::void $$;
-- 서버가 분석한 장소처럼 저장한다 (캐시 기록 + 저장). p_real = false면 save_analysis를 직접 부른 가짜
create function t.save(n integer, p_name text, p_lat double precision, p_lng double precision, p_age interval default '30 days', p_real boolean default true, p_key text default null, p_addr text default null)
returns uuid language plpgsql as $$
declare v_key text := coalesce(p_key, 'youtube:' || md5(p_name || p_lat || p_lng || n)); v_place jsonb; v_post uuid; v_id uuid;
begin
  perform t.member(n);
  v_place := jsonb_build_object('place_name', p_name, 'address', p_addr, 'lat', p_lat, 'lng', p_lng,
    'naver_map_url', 'https://map.naver.com/p/search/x', 'kakao_map_url', 'https://map.kakao.com/link/search/x');
  if p_real then
    insert into public.analyze_cache (key, platform, version, payload, expires_at)
    values (v_key, 'youtube', '1', jsonb_build_object('caption', 'c', 'thumbnailUrl', null, 'places', jsonb_build_array(v_place)), now() + interval '30 days')
    on conflict (key) do update set payload = excluded.payload;
  end if;
  perform t.login(n);
  select s.post_id into v_post from public.save_analysis(v_key, 'https://youtu.be/x', 'youtube', 'c', null, null, jsonb_build_array(v_place)) s;
  update public.posts set created_at = now() - p_age where id = v_post;
  update public.places set created_at = now() - p_age where post_id = v_post returning id into v_id;
  return v_id;
end $$;
create function t.connect(a integer, b integer) returns uuid language plpgsql as $$
declare i jsonb; c jsonb; r jsonb;
begin
  perform t.member(a); perform t.member(b);
  perform t.login(a); perform public.friend_set_profile('친구' || a, false);
  i := public.friend_create_invite();
  perform t.login(b);
  c := public.friend_accept_invite(i ->> 'code', '친구' || b);
  perform t.login(a);
  r := public.friend_confirm_invite((i ->> 'id')::uuid, c ->> 'check_code');
  -- 앱은 연결한 뒤 바로 겹친 곳을 불러 첫 비교를 실행한다
  perform public.friend_overlaps((r ->> 'pair_id')::uuid);
  return (r ->> 'pair_id')::uuid;
end $$;
-- 다음 주 공개를 흉내 낸다
create function t.next_week(p uuid) returns void language sql as $$ update public.friend_pairs set last_batch_week = last_batch_week - 7 where id = p; update public.friend_reveals set week = week - 7, day = day - 7 where pair_id = p $$;
create function t.names(n integer, p uuid) returns text[] language plpgsql as $$
begin
  perform t.login(n);
  return (select coalesce(array_agg(e ->> 'place_name' order by e ->> 'place_name'), '{}') from jsonb_array_elements(public.friend_overlaps(p) -> 'places') e);
end $$;
create function t.eq(p_name text, got anyelement, want anyelement) returns void language plpgsql as $$
begin
  if got is distinct from want then raise exception '% 실패: got=% want=%', p_name, got, want; end if;
  raise notice 'ok %', p_name;
end $$;
-- p_sql이 p_want 메시지(또는 errcode)로 실패해야 한다
create function t.fails(p_name text, p_sql text, p_want text) returns void language plpgsql as $$
declare v_state text; v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if p_want not in (v_state, v_msg) then raise exception '% 실패: got=% % want=%', p_name, v_state, v_msg, p_want; end if;
    raise notice 'ok %', p_name;
    return;
  end;
  raise exception '% 실패: 오류 없이 통과', p_name;
end $$;
create function t.reset() returns void language plpgsql as $$
begin delete from auth.users; delete from public.analyze_cache; delete from public.friend_place_evidence; end $$;
-- 비교 기록을 직접 넣는 시험에서 이름 키를 채운다
create function t.fill_keys() returns trigger language plpgsql as $$
begin
  select public.friend_name_key(pl.place_name), public.friend_name_key(public.friend_base_name(pl.place_name)) into new.k, new.b from public.places pl where pl.id = new.place_id;
  return new;
end $$;
create trigger fill_keys before insert on public.friend_compared for each row when (new.k is null) execute function t.fill_keys();
