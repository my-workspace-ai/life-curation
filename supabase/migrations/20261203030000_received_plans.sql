-- 받은 약속을 내 코스로 담기 (명세 docs/api-contract.md "내 약속에 담기", 설계 docs/product/prompt-poll.md 13절)
-- 20261203020000 뒤에 적용한다. 링크에 공개된 내용만 복사해 담는 회원의 코스를 만든다. 만든 사람의 id·이름·장소 id·인원·후기는 저장하지 않고
-- 담은 사실도 알리지 않는다. 투표나 원래 코스를 지워도 담은 코스는 남는다. 토큰은 담은 회원의 행에만 있다 (courses RLS: 본인 조회).
-- 잠그는 순서: auth.users(key share) → drawer_rows_lock → courses → course_stops → places. 만든 사람의 행은 잠그지 않는다
-- 오류: 비로그인·익명·정지 42501, 없는·숨긴·끝난 링크 P0002 'NOT_FOUND', 정하지 않은 투표 22023 'NOT_DECIDED', 위치가 없는 장소 22023 'BAD_REQUEST',
--       다시 담을 수 없음 22023 'NOT_REPLACEABLE', 코스 200개·하루 20번 22023 'LIMIT_EXCEEDED'

alter table public.courses
  add column received_token text check (received_token ~ '^[0-9a-f]{32}$'),
  -- 담을 때의 내용 지문. 링크의 내용이 바뀌었는지 비교할 때만 사용한다
  add column received_mark text check (received_mark ~ '^[0-9a-f]{32}$'),
  add constraint courses_received_check check ((received_token is null) = (received_mark is null));
create unique index courses_received_token_idx on public.courses (user_id, received_token) where received_token is not null;

-- 링크에서 지금 볼 수 있는 약속. 코스가 보이면 그 칸, 아니면 정한 곳 한 칸. 정하지 않았으면 null
create or replace function public.poll_plan_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.decided_position is not null and public.poll_is_closed(p) then coalesce(
    public.poll_course_json(p),
    (select jsonb_build_object('date', public.poll_plan_date(p), 'transport', 'walk', 'total_distance_m', 0,
       'stops', jsonb_build_array(jsonb_build_object(
         'slot', case p.kind when 'meal' then 'lunch' when 'cafe' then 'cafe' when 'sight' then 'sight' when 'bar' then 'dinner'
                 else case when o.category ~ '카페|커피|디저트|베이커리' then 'cafe' else 'lunch' end end,
         'place_name', o.place_name, 'address', o.address, 'category', o.category, 'lat', o.lat, 'lng', o.lng, 'leg_distance_m', null)))
     from public.poll_options o where o.poll_id = p.id and o.position = p.decided_position)) end;
$$;

-- 약속이 바뀌었는지 비교하는 값: 날짜, 이동수단, 칸의 순서·이름·주소·위치
create or replace function public.poll_plan_mark(p_plan jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select md5(jsonb_build_array(p_plan -> 'date', p_plan -> 'transport',
    (select jsonb_agg(jsonb_build_array(s -> 'slot', s -> 'place_name', s -> 'address', s -> 'lat', s -> 'lng') order by i)
     from jsonb_array_elements(p_plan -> 'stops') with ordinality t (s, i)))::text);
$$;

-- supabase/functions/_shared/maps.ts buildMapLinks 와 같은 지도 주소 (좌표가 있을 때). 원래 코스의 지도 주소는 앱이 보낸 값이라 복사하지 않는다
create or replace function public.poll_url_encode(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(string_agg(case when c ~ '^[A-Za-z0-9_.!~*''()-]$' then c
    else upper(regexp_replace(encode(convert_to(c, 'UTF8'), 'hex'), '(..)', '%\1', 'g')) end, '' order by i), '')
  from regexp_split_to_table(p_text, '') with ordinality t (c, i)
$$;

create or replace function public.poll_map_links(p_name text, p_address text, p_lat double precision, p_lng double precision, out naver text, out kakao text)
language sql
immutable
set search_path = ''
as $$
  with v as (
    select left(p_name, 100) as name, trim_scale(round(p_lat::numeric, 6)) as lat, trim_scale(round(p_lng::numeric, 6)) as lng,
      (select string_agg(x.t, ' ' order by x.i) from (
         select t, i from regexp_split_to_table(btrim(coalesce(p_address, '')), '\s+') with ordinality r (raw, i),
           lateral (select regexp_replace(raw, '^[,.]+|[,.]+$', '', 'g') as t) y
         where t <> '' and t !~ '^\d{5}$' order by i limit 2) x
       where strpos(p_name, x.t) = 0) as region
  )
  select 'https://map.naver.com/p/search/' || public.poll_url_encode(v.name || coalesce(' ' || left(v.region, 40), '')) || '?c=' || v.lng || ',' || v.lat || ',17,0,0,0,dh',
         'https://map.kakao.com/link/map/' || public.poll_url_encode(btrim(regexp_replace(replace(v.name, ',', ' '), '\s+', ' ', 'g'))) || ',' || v.lat || ',' || v.lng
  from v
$$;

-- 회원의 저장 장소 중 같은 가게가 한 곳만 있으면 그 id. 판정은 둘 다 찜한 곳과 같고, 친구 기능이 없는 DB면 잇지 않는다
create or replace function public.received_place(p_user_id uuid, p_stop jsonb)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lat double precision := (p_stop ->> 'lat')::double precision;
  v_lng double precision := (p_stop ->> 'lng')::double precision;
  v_ids uuid[];
begin
  if to_regprocedure('public.friend_same_place(text, text, double precision, double precision, text, text, double precision, double precision)') is null then
    return null;
  end if;
  select array_agg(pl.id) into v_ids from public.places pl
   where pl.user_id = p_user_id and pl.lat between v_lat - 0.001 and v_lat + 0.001 and pl.lng between v_lng - 0.0015 and v_lng + 0.0015
     and public.friend_same_place(p_stop ->> 'place_name', p_stop ->> 'address', v_lat, v_lng, pl.place_name, pl.address, pl.lat, pl.lng);
  return case when cardinality(v_ids) = 1 then v_ids[1] end;
end;
$$;

create or replace function public.save_received_course(p_token text, p_replace boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_poll record;
  v_course public.courses;
  v_stop jsonb;
  v_pos smallint := 0;
  v_place uuid;
  v_existing boolean;
begin
  -- 회원 행을 먼저 잠근다. 순서가 반대면 탈퇴와 교착이 생긴다
  perform 1 from auth.users u where u.id = v_uid and not coalesce(u.is_anonymous, false)
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now()) for key share;
  if not found then
    raise exception 'save_received_course: 로그인 필요' using errcode = '42501';
  end if;
  perform public.drawer_rows_lock(v_uid);
  -- 투표와 코스를 한 문장에서 읽어 떼거나 고치는 중인 값이 섞이지 않게 한다
  select p.id, p.user_id, p.region_label, public.poll_plan_json(p) as plan into v_poll
  from public.polls p where p.token = p_token and p.purge_at > now() and p.hidden_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.user_id = v_uid then
    return jsonb_build_object('own_poll_id', v_poll.id);
  end if;
  select * into v_course from public.courses c where c.user_id = v_uid and c.received_token = p_token for no key update;
  v_existing := found;
  if v_existing and p_replace is not true then
    return jsonb_build_object('course_id', v_course.id, 'created', false, 'replaced', false);
  end if;
  if v_poll.plan is null then
    raise exception 'NOT_DECIDED' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(v_poll.plan -> 'stops') s where jsonb_typeof(s -> 'lat') <> 'number' or jsonb_typeof(s -> 'lng') <> 'number') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if v_existing then
    -- 후기를 쓰는 중이면 기다렸다가 확인한다
    perform 1 from public.course_stops s where s.course_id = v_course.id order by s.position for update;
    if v_course.status <> 'planned' or exists (select 1 from public.reviews r join public.course_stops s on s.id = r.stop_id where s.course_id = v_course.id) then
      raise exception 'NOT_REPLACEABLE' using errcode = '22023';
    end if;
  elsif (select count(*) from public.courses c where c.user_id = v_uid) >= 200 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  if public.analyze_consume_quota(array['plan-receive:user:' || v_uid || ':d:' || to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD')], array[20], array[172800]) > 0 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if v_existing then
    -- 빠지는 장소는 서랍 여유 7일을 남긴다
    perform public.drawer_hold_ended(v_uid, (select array_agg(s.place_id) from public.course_stops s where s.course_id = v_course.id and s.place_id is not null), public.drawer_course_until(v_course));
    delete from public.course_stops s where s.course_id = v_course.id;
    update public.courses c
       set title = v_poll.region_label || ' 약속', region_label = v_poll.region_label, course_date = (v_poll.plan ->> 'date')::date,
           transport = v_poll.plan ->> 'transport', total_distance_m = (v_poll.plan ->> 'total_distance_m')::integer,
           received_mark = public.poll_plan_mark(v_poll.plan), updated_at = now()
     where c.id = v_course.id;
  else
    insert into public.courses (user_id, title, region_label, course_date, transport, total_distance_m, received_token, received_mark)
    values (v_uid, v_poll.region_label || ' 약속', v_poll.region_label, (v_poll.plan ->> 'date')::date, v_poll.plan ->> 'transport',
            (v_poll.plan ->> 'total_distance_m')::integer, p_token, public.poll_plan_mark(v_poll.plan))
    returning * into v_course;
  end if;
  for v_stop in select s from jsonb_array_elements(v_poll.plan -> 'stops') with ordinality t (s, i) order by i loop
    v_place := public.received_place(v_uid, v_stop);
    insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, leg_distance_m)
    select v_course.id, v_uid, v_pos, v_stop ->> 'slot', case when v_place is null then 'suggested' else 'saved' end, v_place,
           v_stop ->> 'place_name', v_stop ->> 'address', v_stop ->> 'category', (v_stop ->> 'lat')::double precision, (v_stop ->> 'lng')::double precision,
           m.naver, m.kakao, (v_stop ->> 'leg_distance_m')::integer
    from public.poll_map_links(v_stop ->> 'place_name', v_stop ->> 'address', (v_stop ->> 'lat')::double precision, (v_stop ->> 'lng')::double precision) m;
    v_pos := v_pos + 1;
  end loop;
  return jsonb_build_object('course_id', v_course.id, 'created', not v_existing, 'replaced', v_existing);
end;
$$;

-- 본인이 담은 약속. link: open(열림) / undecided(만든 사람이 정한 곳을 취소함) / closed(지움·숨김·만료를 구분하지 않음)
create or replace function public.received_plans()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'received_plans: 로그인 필요' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'course_id', c.id, 'token', c.received_token, 'title', c.title, 'date', c.course_date, 'status', c.status, 'created_at', c.created_at,
        'place_name', (select s.place_name from public.course_stops s where s.course_id = c.id order by s.position limit 1),
        'stop_count', (select count(*) from public.course_stops s where s.course_id = c.id),
        'link', case when x.id is null then 'closed' when x.plan is null then 'undecided' else 'open' end,
        'changed', x.plan is not null and public.poll_plan_mark(x.plan) <> c.received_mark,
        'replaceable', x.plan is not null and c.status = 'planned'
          and not exists (select 1 from public.reviews r join public.course_stops s on s.id = r.stop_id where s.course_id = c.id)
      ) order by c.created_at desc, c.id)
    from public.courses c
    left join lateral (
      select p.id, public.poll_plan_json(p) as plan from public.polls p
      where p.token = c.received_token and p.purge_at > now() and p.hidden_at is null) x on true
    where c.user_id = v_uid and c.received_token is not null), '[]'::jsonb);
end;
$$;

-- 담은 코스에는 만든 사람이 링크에만 공개한 장소(집 주소일 수 있음)가 들어갈 수 있다. 다른 사람의 코스로 공개하거나 다른 투표 링크에 붙이지 못하게 한다
create or replace function public.received_course_private()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'polls' then
    if not exists (select 1 from public.courses c where c.id = new.course_id and c.received_token is not null) then
      return new;
    end if;
  end if;
  raise exception 'BAD_REQUEST' using errcode = '22023';
end;
$$;

create trigger courses_received_private before insert or update on public.courses
  for each row when (new.is_public and new.received_token is not null) execute function public.received_course_private();
create trigger polls_received_private before update on public.polls
  for each row when (new.course_id is not null and new.course_id is distinct from old.course_id) execute function public.received_course_private();

-- 권한
revoke all on function public.poll_plan_json(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.poll_plan_mark(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.poll_url_encode(text) from public, anon, authenticated, service_role;
revoke all on function public.poll_map_links(text, text, double precision, double precision) from public, anon, authenticated, service_role;
revoke all on function public.received_place(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.received_course_private() from public, anon, authenticated, service_role;
revoke all on function public.save_received_course(text, boolean) from public, anon, service_role;
revoke all on function public.received_plans() from public, anon, service_role;
grant execute on function public.save_received_course(text, boolean) to authenticated;
grant execute on function public.received_plans() to authenticated;
