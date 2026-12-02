-- 저장할 때 친구와 비교하고 저녁에 알린다 (설계 docs/product/friends-overlap.md 3-1절, API 명세 docs/api-contract.md "겹침 알림")
-- 1. 비교는 저장 트랜잭션과 따로 실행한다. 앱이 저장 결과를 받은 뒤(friend_saved_overlaps) 또는 저녁 발송 직전(friend_alert_compare).
-- 2. 새로 열린 곳은 저장한 사람에게 바로, 친구에게는 저녁 시각부터 보인다. 상한은 friend_limit, 기록은 friend_reveals.
-- 3. 발송은 서버(service_role)만 한다. pg_cron과 시크릿은 docs/setup.md에서 직접 등록한다. 등록하지 않으면 아무것도 보내지 않는다.

-- 1. 테이블 ------------------------------------------------------------------------
-- 저장할 때 비교한 수. 장소를 지워도 남는다
create table public.friend_save_usage (
  pair_id uuid not null references public.friend_pairs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  week date not null,
  compared integer not null default 0,
  primary key (pair_id, user_id, week)
);

-- 하루에 저장 비교를 시도한 수. 비교 결과를 기록하지 못해도 남는다
create table public.friend_compare_attempts (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  attempts integer not null default 0,
  primary key (user_id, day)
);

-- 기기 하나에 한 행. device_hash는 앱이 만든 기기 키의 해시(원문은 기기 키체인에만 있다). 토큰만 아는 사람이 옮기지 못한다
create table public.friend_push_tokens (
  token text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  device_hash bytea not null unique,
  updated_at timestamptz not null default now()
);
create index friend_push_tokens_user_idx on public.friend_push_tokens (user_id);

-- 그날 저녁에 비교할 회원. 시작 기록과 비교는 다른 트랜잭션이라 비교가 중단돼도 시도한 수가 남는다
create table public.friend_alert_runs (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  state text not null default 'pending' check (state in ('pending', 'running', 'failed', 'done')),
  attempts smallint not null default 0,
  started_at timestamptz,
  primary key (user_id, day)
);

-- 회원마다 하루 한 통
create table public.friend_alerts (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  primary key (user_id, day)
);

create table public.friend_alert_sends (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  day date not null,
  token text not null,
  status text not null default 'claimed' check (status in ('claimed', 'retry', 'sent', 'done', 'failed')),
  attempts smallint not null default 1,
  ticket text,
  updated_at timestamptz not null default now(),
  unique (user_id, day, token),
  foreign key (user_id, day) references public.friend_alerts (user_id, day) on delete cascade
);
create index friend_alert_sends_status_idx on public.friend_alert_sends (status, day);

-- 저녁 작업의 상태 한 행. 회원과 무관하며 저녁 알림을 켤 수 있는지 판단한다 (friend_alert_ready)
create table public.friend_alert_health (
  only_row boolean primary key default true check (only_row),
  prepared_at timestamptz,
  delivered_at timestamptz,
  rejected_at timestamptz
);
insert into public.friend_alert_health default values;

do $$
declare t text;
begin
  foreach t in array array['friend_save_usage', 'friend_compare_attempts', 'friend_push_tokens', 'friend_alert_runs', 'friend_alerts', 'friend_alert_sends', 'friend_alert_health'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

-- 2. 저녁 시각 ----------------------------------------------------------------------
-- 한국 시간 19시. 목요일은 서랍 묶음 알림(19시)과 겹치지 않게 20시
create function public.friend_evening_at(p_day date) returns timestamptz language sql immutable set search_path = '' as $$
  select (p_day + case when extract(isodow from p_day) = 4 then time '20:00' else time '19:00' end) at time zone 'Asia/Seoul'
$$;

create function public.friend_today() returns date language sql stable set search_path = '' as $$
  select (public.friend_now() at time zone 'Asia/Seoul')::date
$$;

create function public.friend_next_evening() returns timestamptz language sql stable set search_path = '' as $$
  select case when public.friend_now() < public.friend_evening_at(public.friend_today()) then public.friend_evening_at(public.friend_today())
              else public.friend_evening_at(public.friend_today() + 1) end
$$;

-- 3. 저장할 때의 비교 ------------------------------------------------------------------
-- 이 연결에서 이미 열린 적이 있는 가게인지. 지웠다 다시 저장하거나 끊었다 이어도 다시 알리지 않는다. 판정보다 넓다.
-- p_after가 있으면 그 뒤의 기록만 확인한다 (잠그기 전에 확인한 기록을 잠근 뒤 다시 읽지 않는다)
create function public.friend_was_revealed(p_pair uuid, p public.places, p_after bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friend_reveals r
                  where r.pair_id = p_pair and r.id > p_after and r.keys && (select coalesce(public.friend_reveal_keys(p_pair, p.place_name), '{}'))
                    and public.friend_distance_m(r.lat, r.lng, p.lat, p.lng) <= 400)
$$;

-- 바로 보고 저녁 전에 감추는 떠보기를 막는다: 최근에 바로 본 곳을 친구에게 보이기 전에 감추거나 지우거나 고쳤으면 저녁에 친구와 함께 본다
create function public.friend_instant_allowed(p_pair uuid, p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from public.friend_reveals r
     where r.pair_id = p_pair and r.kind = 'save' and r.saver = p_user and r.instant and r.evaded
       and r.day > public.friend_today() - public.friend_limit('instant_off_days'))
$$;

-- 친구의 저장으로 오늘 이미 보이게 된 내 장소. 아직 보이지 않는 친구의 저장은 넣지 않는다 (남은 상한으로 친구의 저장을 짐작하지 못하게)
create function public.friend_day_seen(p_user uuid) returns uuid[] language sql stable security definer set search_path = '' as $$
  select array(
    select distinct case when p.user_a = p_user then m.place_a else m.place_b end
      from public.friend_pairs p join public.friend_matches m on m.pair_id = p.id
     where p_user in (p.user_a, p.user_b) and m.source = 'save' and m.saver <> p_user
       and m.shared_at <= public.friend_now() and (m.shared_at at time zone 'Asia/Seoul')::date = public.friend_today()
       and exists (select 1 from public.friend_visible_matches(p.id, array[m.place_a]) v where v.place_a = m.place_a and v.place_b = m.place_b))
$$;

-- 오늘 이 회원이 저장해 열었거나 친구의 저장으로 보이게 된(p_seen) 장소 수
create function public.friend_day_used(p_user uuid, p_except uuid, p_seen uuid[]) returns integer language sql stable security definer set search_path = '' as $$
  select count(distinct x.place)::integer from (
    select r.saver_place as place
      from public.friend_pairs p join public.friend_reveals r on r.pair_id = p.id and r.week = public.friend_week()
     where p_user in (p.user_a, p.user_b) and r.kind = 'save' and r.saver = p_user and r.day = public.friend_today()
    union all
    select unnest(p_seen)) x
   where x.place <> p_except
$$;

-- 저장한 곳을 친구와 비교한다. 잠금 없이 계산하고 기록할 때만 연결 행을 잠근다. 상한은 잠근 뒤 다시 확인한다.
-- 시간이 부족하거나 다른 요청이 연결을 잠갔으면 나머지를 다음 시도에 맡기고 false. p_job이면 저녁 작업: 저녁 시각 전에 저장한 곳을 비교하고 그 시각에 공개한다
create function public.friend_compare_saves(p_user uuid, p_job boolean) returns boolean language plpgsql security definer set search_path = '' set lock_timeout = '500ms' as $$
declare
  v_now constant timestamptz := public.friend_now();
  v_today constant date := public.friend_today();
  v_since constant timestamptz := v_now - make_interval(days => public.friend_limit('save_days'));
  v_before constant timestamptz := case when p_job then public.friend_evening_at(v_today) else 'infinity' end;
  v_shared constant timestamptz := case when p_job then public.friend_evening_at(v_today) else public.friend_next_evening() end;
  v_deadline constant timestamptz := clock_timestamp() + interval '2 seconds';
  v_cap constant integer := public.friend_limit('candidates');
  v_ok boolean := true;
  v_tries integer;
  v_raw public.places[];
  v_new public.places[] := '{}';
  v_mine public.places[];
  v_items uuid[];
  v_near public.places[];
  v_hits public.places[];
  v_pairs uuid[] := '{}';     -- 계산 결과: 연결, 내 장소, 친구의 장소(겹치지 않으면 null)
  v_places uuid[] := '{}';
  v_others uuid[] := '{}';
  v_k text[] := '{}';         -- 내 장소와 친구의 장소의 이름 키
  v_b text[] := '{}';
  v_ek text[] := '{}';
  v_eb text[] := '{}';
  v_old boolean[] := '{}';    -- 이미 열린 적이 있다
  v_after bigint[] := '{}';   -- 그때까지의 열린 기록
  v_last bigint;
  v_seen uuid[];
  v_pair uuid;
  v_done boolean := false;    -- 비교할 곳이 있었다
  v_begun constant timestamptz := clock_timestamp();
  v_hit uuid;
  v_row record;
  p public.friend_pairs;
  r public.places;
  v_t public.places;
  e public.places;
  v_other uuid;
  v_used integer;
  v_a public.places;
  v_bb public.places;
  v_instant boolean;
  i integer;
begin
  -- 1. 비교할 저장. 증거가 없거나 이미 비교한 곳뿐이면 아무것도 잠그거나 세지 않는다 (시도는 계산한 뒤에 센다)
  if public.friend_is_paused(p_user) or not public.friend_is_active(p_user) then return true; end if;
  v_raw := array(
    with recent as materialized (
      select pl.* from public.places pl where pl.user_id = p_user and pl.created_at > v_since order by pl.created_at desc limit 300)
    select pl::public.places from recent pl
     where pl.origin = 'ai' and pl.visited_at is null and pl.created_at < v_before and (pl.ends_on is null or pl.ends_on >= v_today)
       and exists (select 1 from public.friend_pairs f where f.active and p_user in (f.user_a, f.user_b) and pl.created_at > f.connected_at
                      and not exists (select 1 from public.friend_compared c where c.pair_id = f.id and c.place_id = pl.id)
                      and not exists (select 1 from public.friend_save_usage u where u.pair_id = f.id and u.user_id = p_user and u.week = public.friend_week() and u.compared >= public.friend_limit('save_compare')))
       and public.friend_is_analyzed(pl::public.places)
     order by pl.created_at, pl.position, pl.id limit 60);
  if cardinality(v_raw) = 0 then return true; end if;
  -- 회원마다 동시에 한 번
  if not pg_try_advisory_xact_lock(hashtextextended('friend_compare:' || p_user::text, 0)) then return false; end if;
  if not p_job and (select coalesce(max(u.attempts), 0) from public.friend_compare_attempts u where u.user_id = p_user and u.day = v_today) >= public.friend_limit('day_attempts') then
    return false;
  end if;

  begin
    foreach r in array v_raw loop
      if clock_timestamp() > v_deadline then v_ok := false; exit; end if;
      if not public.friend_is_hidden(r) then v_new := v_new || r; end if;
    end loop;

    -- 2. 잠금 없이 계산
    <<pairs>>
    for p in select f.* from public.friend_pairs f where f.active and p_user in (f.user_a, f.user_b) order by f.id loop
      v_other := case when p.user_a = p_user then p.user_b else p.user_a end;
      continue when not public.friend_is_active(v_other) or public.friend_is_paused(v_other);
      select coalesce(max(u.compared), 0) into v_used from public.friend_save_usage u where u.pair_id = p.id and u.user_id = p_user and u.week = public.friend_week();
      v_items := array(
        select n.id from unnest(v_new) with ordinality as n
         where n.created_at > p.connected_at and not exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = n.id)
         order by n.ordinality limit greatest(0, public.friend_limit('save_compare') - v_used));
      continue when cardinality(v_items) = 0;
      v_done := true;
      select coalesce(max(x.id), 0) into v_last from public.friend_reveals x where x.pair_id = p.id;
      if clock_timestamp() > v_deadline then v_ok := false; exit pairs; end if;
      for v_row in
        with m as materialized (
               select n.id, n.ordinality as o, n.lat, n.lng, n.place_name from unnest(v_new) with ordinality as n where n.id = any (v_items)),
             mk as materialized (select m.*, public.friend_name_key(m.place_name) as k, public.friend_name_key(public.friend_base_name(m.place_name)) as b from m),
             t as materialized (
               select pl::public.places as row, pl.lat, pl.lng, pl.place_name, pl.created_at, pl.id from public.friend_pool(v_other) pl
                where pl.visited_at is null and (pl.ends_on is null or pl.ends_on >= v_today)
                  and exists (select 1 from m where abs(pl.lat - m.lat) < 0.0008 and abs(pl.lng - m.lng) < 0.0012)),
             tk as materialized (select t.*, public.friend_name_key(t.place_name) as k, public.friend_name_key(public.friend_base_name(t.place_name)) as b from t)
        select (select n from unnest(v_new) n where n.id = mk.id) as mine, mk.k, mk.b,
               array(select tk.row from tk where (tk.k = mk.k or tk.b = mk.b) and abs(tk.lat - mk.lat) < 0.0008 and abs(tk.lng - mk.lng) < 0.0012
                      order by tk.created_at, tk.id limit v_cap + 1) as near
          from mk order by mk.o
      loop
        if clock_timestamp() > v_deadline then v_ok := false; exit pairs; end if;
        r := v_row.mine;
        v_near := v_row.near;
        v_hit := null;
        v_hits := '{}';
        if cardinality(v_near) <= v_cap then
          foreach v_t in array v_near loop
            if public.friend_same_place(r.place_name, r.address, r.lat, r.lng, v_t.place_name, v_t.address, v_t.lat, v_t.lng) and not public.friend_is_hidden(v_t) then
              v_hits := v_hits || v_t;
            end if;
          end loop;
        end if;
        if cardinality(v_hits) > 0 then
          e := v_hits[1];
          v_hit := e.id;
          -- 상대의 서로 다른 곳이나 내 다른 저장과도 맞으면 애매하다. 같은 가게를 여러 번 저장한 것은 한 곳으로 본다
          if exists (select 1 from unnest(v_hits) h where not public.friend_same_place(e.place_name, e.address, e.lat, e.lng, h.place_name, h.address, h.lat, h.lng)) then
            v_hit := null;
          else
            if v_mine is null then v_mine := array(select pl from public.friend_pool(p_user) pl); end if;
            v_near := array(
              select n::public.places from unnest(v_mine) n
               where n.id <> r.id and abs(n.lat - e.lat) < 0.0008 and abs(n.lng - e.lng) < 0.0012
                 and (public.friend_name_key(n.place_name) = public.friend_name_key(e.place_name)
                   or public.friend_name_key(public.friend_base_name(n.place_name)) = public.friend_name_key(public.friend_base_name(e.place_name)))
               limit v_cap + 1);
            if cardinality(v_near) > v_cap or exists (
              select 1 from unnest(v_near) n
               where public.friend_same_place(n.place_name, n.address, n.lat, n.lng, e.place_name, e.address, e.lat, e.lng)
                 and not public.friend_same_place(n.place_name, n.address, n.lat, n.lng, r.place_name, r.address, r.lat, r.lng)) then
              v_hit := null;
            end if;
          end if;
        end if;
        v_pairs := v_pairs || p.id;
        v_places := v_places || r.id;
        v_others := v_others || v_hit;
        v_k := v_k || v_row.k;
        v_b := v_b || v_row.b;
        v_after := v_after || v_last;
        v_ek := v_ek || case when v_hit is not null then public.friend_name_key(e.place_name) end;
        v_eb := v_eb || case when v_hit is not null then public.friend_name_key(public.friend_base_name(e.place_name)) end;
        v_old := v_old || (v_hit is not null and (public.friend_was_revealed(p.id, r, 0) or public.friend_was_revealed(p.id, e, 0)));
      end loop;
    end loop;
    v_seen := public.friend_day_seen(p_user);
  exception when query_canceled or others then
    -- statement_timeout이나 계산 오류. 시도한 수를 기록하려고 여기서 멈추고 계산을 마친 곳까지 기록한다
    if sqlstate <> '57014' then raise warning 'friend_compare_saves: %', sqlstate; end if;
    v_ok := false;
  end;
  -- 비교할 곳이 없으면 세지 않는다. 시간 안에 끝나지 않은 시도는 열 번으로 센다
  if not p_job and (v_done or not v_ok or clock_timestamp() > v_begun + interval '500 milliseconds') then
    insert into public.friend_compare_attempts as u (user_id, day, attempts) values (p_user, v_today, case when v_ok then 1 else 10 end)
    on conflict (user_id, day) do update set attempts = u.attempts + excluded.attempts;
  end if;
  if v_seen is null then return false; end if;

  -- 3. 기록. 연결마다 따로 잠그고 잠긴 연결은 기다리지 않는다 (한 연결이 다른 친구의 결과를 버리지 않게).
  -- 회원 → 연결 순서이며 프로필은 잠그지 않아 잠시 숨기기를 막지 않는다
  <<record>>
  for v_pair in select distinct x from unnest(v_pairs) x order by x loop
    begin
      select * into p from public.friend_pairs f where f.id = v_pair and f.active;
      continue record when not found;
      if (select count(*) from (select 1 from auth.users u where u.id in (p.user_a, p.user_b) order by u.id for key share skip locked) y) < 2 then v_ok := false; continue record; end if;
      select * into p from public.friend_pairs f where f.id = v_pair for update skip locked;
      if not found then v_ok := false; continue record; end if;
      v_other := case when p.user_a = p_user then p.user_b else p.user_a end;
      continue record when not p.active or not public.friend_is_active(v_other) or public.friend_is_paused(v_other) or public.friend_is_paused(p_user);
      select coalesce(max(u.compared), 0) into v_used from public.friend_save_usage u where u.pair_id = p.id and u.user_id = p_user and u.week = public.friend_week();
      v_instant := public.friend_instant_allowed(p.id, p_user);
      for i in 1 .. cardinality(v_pairs) loop
        continue when v_pairs[i] <> p.id;
        exit when v_used >= public.friend_limit('save_compare');
        select x.* into r from public.places x where x.id = v_places[i] for key share skip locked;
        continue when not found;
        insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p.id, r.id, p_user, v_k[i], v_b[i]) on conflict do nothing;
        continue when not found;   -- 계산하는 동안 이미 비교했다
        v_used := v_used + 1;
        insert into public.friend_save_usage as u (pair_id, user_id, week, compared) values (p.id, p_user, public.friend_week(), 1)
        on conflict (pair_id, user_id, week) do update set compared = u.compared + 1;
        continue when v_others[i] is null;
        -- 상한 때문에 열지 않아도 주 1회 비교에서 조용히 따라잡을 수 있게 비교 목록에 넣는다
        select x.* into e from public.places x where x.id = v_others[i] for key share skip locked;
        continue when not found;
        insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p.id, e.id, v_other, v_ek[i], v_eb[i]) on conflict do nothing;
        if p.user_a = p_user then v_a := r; v_bb := e; else v_a := e; v_bb := r; end if;
        -- 상한은 마지막에 확인한다 (걸린 시간으로 상한 때문인지 알 수 없게). 계산하는 동안 숨기거나 고친 곳은 열지 않는다
        continue when v_old[i] or public.friend_was_revealed(p.id, r, v_after[i]) or public.friend_was_revealed(p.id, e, v_after[i])
          or public.friend_is_hidden(r) or public.friend_is_hidden(e) or not public.friend_is_analyzed(r) or not public.friend_is_analyzed(e)
          or exists (select 1 from public.friend_matches x join public.places pa on pa.id = x.place_a join public.places pb on pb.id = x.place_b
                      where x.pair_id = p.id and (x.place_a = v_a.id or x.place_b = v_bb.id))
          or public.friend_week_room(p.id) <= 0
          or public.friend_day_used(p_user, r.id, v_seen) >= public.friend_limit('day_reveal');
        insert into public.friend_matches (pair_id, place_a, place_b, week, source, saver, instant, shared_at)
        values (p.id, v_a.id, v_bb.id, public.friend_week(), 'save', p_user, v_instant, v_shared);
        perform public.friend_add_reveal(p.id, 'save', v_a, v_bb, p_user, v_instant, v_shared);
      end loop;
    exception
      when query_canceled then return false;   -- 여기까지 기록한 연결은 남는다
      when others then
        if sqlstate <> '55P03' then raise warning 'friend_compare_saves: %', sqlstate; end if;
        v_ok := false;
    end;
  end loop;
  return v_ok;
end;
$$;

-- 저장한 사람의 안내. p_post_id가 있으면 그 게시물만, 없으면 아직 보지 않은 것. 응답의 장소는 모두 본인의 저장이다.
-- 비교가 실패하거나 멈춰도 저장에는 영향이 없다. 본 것은 따로 기록한다: friend_ack_notices
create function public.friend_saved_overlaps(p_post_id uuid) returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '7s' as $$
declare
  v_uid uuid := public.friend_me();
  v jsonb;
  v_pending boolean;
  v_all text[];     -- 연결을 잠그기 전에 있던 안내와 그중 지금 보이는 것 ('연결/내 장소')
  v_seen text[];
begin
  with mine as materialized (
    select m.pair_id, m.place_a, m.place_b, pl.id as place_id
      from public.friend_matches m
      join public.friend_pairs p on p.id = m.pair_id and p.active and v_uid in (p.user_a, p.user_b)
      join public.places pl on pl.id = case when p.user_a = v_uid then m.place_a else m.place_b end and pl.user_id = v_uid
     where m.source = 'save' and m.saver = v_uid and (pl.post_id = p_post_id or (p_post_id is null and m.noticed_at is null and pl.created_at > public.friend_now() - interval '7 days')))
  select coalesce(array_agg(mine.pair_id || '/' || mine.place_id), '{}'),
         coalesce(array_agg(mine.pair_id || '/' || mine.place_id) filter (where exists (
           select 1 from public.friend_visible_matches(mine.pair_id, array[mine.place_id]) x where x.place_a = mine.place_a and x.place_b = mine.place_b)), '{}')
    into v_all, v_seen from mine;
  -- 분석 증거는 응답 뒤에 저장되므로 방금 저장한 게시물이면 앱이 잠시 뒤 다시 부른다
  v_pending := p_post_id is not null and exists (
    select 1 from public.places pl where pl.post_id = p_post_id and pl.user_id = v_uid and pl.origin = 'ai'
       and pl.created_at > public.friend_now() - interval '2 minutes' and public.friend_valid_point(pl.lat, pl.lng)
       and char_length(normalize(pl.place_name, NFKC)) <= public.friend_limit('name_length') and not public.friend_is_analyzed(pl));
  begin
    perform public.friend_compare_saves(v_uid, false);
  exception when others then
    raise warning 'friend_compare_saves: %', sqlstate;
  end;
  -- 새로 열린 곳은 비교에서 확인했다
  with shown as (
    select m.pair_id, f.nickname, pl.id as place_id, pl.place_name, pl.post_id, pl.position
      from public.friend_matches m
      join public.friend_pairs p on p.id = m.pair_id and p.active and v_uid in (p.user_a, p.user_b)
      join public.friend_profiles f on f.user_id = case when p.user_a = v_uid then p.user_b else p.user_a end
      join public.places pl on pl.id = case when p.user_a = v_uid then m.place_a else m.place_b end and pl.user_id = v_uid and pl.visited_at is null
     where m.source = 'save' and m.saver = v_uid and (m.instant or m.shared_at <= public.friend_now())
       and not (case when p.user_a = v_uid then p.alert_off_a else p.alert_off_b end)
       and (pl.post_id = p_post_id or (p_post_id is null and m.noticed_at is null and pl.created_at > public.friend_now() - interval '7 days'))
       and (m.pair_id || '/' || pl.id = any (v_seen) or m.pair_id || '/' || pl.id <> all (v_all)))
  select coalesce(jsonb_agg(x.one order by x.post_id, x.nickname, x.pair_id), '[]') into v
    from (select s.pair_id, s.nickname, s.post_id, jsonb_build_object('pair_id', s.pair_id, 'nickname', s.nickname, 'post_id', s.post_id,
                 'places', jsonb_agg(jsonb_build_object('place_id', s.place_id, 'place_name', s.place_name) order by s.position, s.place_id)) as one
            from shown s group by s.pair_id, s.nickname, s.post_id) x;
  return jsonb_build_object('notices', v, 'pending', v_pending);
end;
$$;

-- 앱이 안내를 그린 뒤 본 것으로 기록한다. 응답을 받지 못하면 다음에 다시 안내한다. 두 배열은 같은 순서의 연결 id와 내 장소 id
create function public.friend_ack_notices(p_pair_ids uuid[], p_place_ids uuid[]) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  if coalesce(cardinality(p_pair_ids), 0) not between 1 and 100 or cardinality(p_pair_ids) is distinct from cardinality(p_place_ids) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.friend_matches m set noticed_at = public.friend_now()
    from unnest(p_pair_ids, p_place_ids) x (pair_id, place_id)
   where m.pair_id = x.pair_id and x.place_id in (m.place_a, m.place_b) and m.saver = v_uid and m.noticed_at is null
     and (m.instant or m.shared_at <= public.friend_now())
     and exists (select 1 from public.places pl where pl.id = x.place_id and pl.user_id = v_uid);
end;
$$;

-- 친구별 알림 끄기 (본인이 받는 안내와 저녁 알림만. 상대에게 보이지 않는다)
create function public.friend_set_alert(p_pair_id uuid, p_on boolean) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  if p_on is null then raise exception 'BAD_REQUEST' using errcode = '22023'; end if;
  update public.friend_pairs p
     set alert_off_a = case when p.user_a = v_uid then not p_on else p.alert_off_a end,
         alert_off_b = case when p.user_b = v_uid then not p_on else p.alert_off_b end
   where p.id = p_pair_id and p.active and v_uid in (p.user_a, p.user_b)
     and public.friend_is_active(case when p.user_a = v_uid then p.user_b else p.user_a end);
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
end;
$$;

-- 4. 푸시 토큰 -----------------------------------------------------------------------
-- 저녁 알림을 보낼 수 있는지: 최근 48시간에 저녁 작업이 실행됐고(하루 쉬어도 유지), 같은 기간의 발송이 전부 자격 증명 오류가 아니다.
-- 자격 증명 오류 기록도 48시간이 지나면 세지 않아, 등록한 기기가 없어 다시 보내 보지 못하는 상태로 남지 않는다
create function public.friend_alert_ready() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.friend_alert_health h
     where h.prepared_at > public.friend_now() - interval '48 hours'
       and (coalesce(h.rejected_at, '-infinity') <= public.friend_now() - interval '48 hours' or h.delivered_at > public.friend_now() - interval '48 hours'))
$$;

-- 이 기기가 이 회원에게 등록됐고 저녁 알림을 보낼 수 있으면 true. 보낼 수 없으면 등록을 바꾸지 않고 false (앞서 켠 기기는 그대로 두어 작업이 다시 실행되면 이어서 받는다).
-- 같은 기기(기기 키가 같음)면 마지막에 등록한 회원에게 옮긴다.
-- 토큰만 알고 기기 키를 모르면 아무것도 바꾸지 않고 false
create function public.friend_register_push(p_token text, p_device_key text) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v_hash bytea;
begin
  if coalesce(p_token, '') !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$' or coalesce(p_device_key, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if not public.friend_alert_ready() then return false; end if;
  v_hash := sha256(convert_to(p_device_key, 'UTF8'));
  -- 회원 하나의 동시 등록이 기기 상한을 넘지 않게
  perform pg_advisory_xact_lock(hashtextextended('friend_push:' || v_uid::text, 0));
  delete from public.friend_push_tokens t where t.updated_at < public.friend_now() - interval '60 days';
  if exists (select 1 from public.friend_push_tokens t where t.token = p_token and t.user_id <> v_uid and t.device_hash <> v_hash) then return false; end if;
  delete from public.friend_push_tokens t where t.device_hash = v_hash and t.token <> p_token;
  insert into public.friend_push_tokens as t (token, user_id, device_hash, updated_at) values (p_token, v_uid, v_hash, public.friend_now())
  on conflict (token) do update set user_id = excluded.user_id, device_hash = excluded.device_hash, updated_at = excluded.updated_at
   where t.user_id = excluded.user_id or t.device_hash = excluded.device_hash;
  delete from public.friend_push_tokens t where t.user_id = v_uid and t.token not in (
    select x.token from public.friend_push_tokens x where x.user_id = v_uid order by x.updated_at desc, (x.token = p_token) desc, x.token limit 5);
  return exists (select 1 from public.friend_push_tokens t where t.token = p_token and t.user_id = v_uid and t.device_hash = v_hash);
end;
$$;

-- 이 기기가 지금 이 회원에게 등록돼 있고 저녁 알림을 보낼 수 있는지
create function public.friend_push_registered(p_device_key text) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  return public.friend_alert_ready()
     and exists (select 1 from public.friend_push_tokens t where t.user_id = v_uid and t.device_hash = sha256(convert_to(coalesce(p_device_key, ''), 'UTF8')));
end;
$$;

-- 로그아웃한 뒤에도 기기 키(무작위 256비트)만으로 이 기기의 등록을 지운다
create function public.friend_unregister_push(p_device_key text) returns void language sql security definer set search_path = '' as $$
  delete from public.friend_push_tokens t where p_device_key ~ '^[0-9a-f]{64}$' and t.device_hash = sha256(convert_to(p_device_key, 'UTF8'))
$$;

-- 기한이 지난 기록 정리에 알림 테이블을 더한다 (20261202220000의 friend_purge)
create or replace function public.friend_purge(p_limit integer) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_today constant date := public.friend_today();
begin
  if not pg_try_advisory_xact_lock(hashtextextended('friend_withdraw', 0)) then return; end if;
  delete from public.friend_invites f where f.id in (select x.id from public.friend_invites x where x.created_at < now() - interval '30 days' limit p_limit for update skip locked);
  delete from public.friend_pairs f where f.id in (select x.id from public.friend_pairs x where not x.active and x.ended_at < now() - interval '180 days' limit p_limit for update skip locked);
  delete from public.friend_alerts a where (a.user_id, a.day) in (select x.user_id, x.day from public.friend_alerts x where x.day < v_today - 7 limit p_limit for update skip locked);
  delete from public.friend_alert_runs a where (a.user_id, a.day) in (select x.user_id, x.day from public.friend_alert_runs x where x.day < v_today - 7 limit p_limit for update skip locked);
  delete from public.friend_save_usage u where (u.pair_id, u.user_id, u.week) in (select x.pair_id, x.user_id, x.week from public.friend_save_usage x where x.week < public.friend_week() limit p_limit for update skip locked);
  delete from public.friend_compare_attempts u where (u.user_id, u.day) in (select x.user_id, x.day from public.friend_compare_attempts x where x.day < v_today - 1 limit p_limit for update skip locked);
  delete from public.friend_push_tokens t where t.token in (select x.token from public.friend_push_tokens x where x.updated_at < public.friend_now() - interval '60 days' limit p_limit for update skip locked);
exception when others then
  raise warning 'friend_purge: %', sqlstate;
end;
$$;

-- 5. 저녁 발송 (service_role만) --------------------------------------------------------
-- 보낼 수 있는 시간: 저녁 시각부터 2시간. 밖이면 null
create function public.friend_alert_day() returns date language sql stable set search_path = '' as $$
  select case when public.friend_now() >= public.friend_evening_at(public.friend_today())
                and public.friend_now() < public.friend_evening_at(public.friend_today()) + interval '2 hours' then public.friend_today() end
$$;

-- 지금 이 회원에게 알릴 곳. 부를 때마다 연결·숨기기·정지·삭제를 다시 확인한다.
-- 저장한 사람의 방문과 마감은 비교할 때의 값만 사용한다 (바로 본 뒤 가 봤어요로 알림을 막지 못하게). 받는 사람의 방문은 본인 값이라 다시 확인한다
create function public.friend_alert_items(p_user uuid, p_day date) returns table (pair_id uuid, place_id uuid) language sql stable security definer set search_path = '' as $$
  select p.id, mine.id
    from public.friend_pairs p
    join public.friend_matches m on m.pair_id = p.id and m.source = 'save' and m.saver <> p_user and m.shared_at = public.friend_evening_at(p_day)
    join public.places mine on mine.id = case when p.user_a = p_user then m.place_a else m.place_b end and mine.user_id = p_user
   where p.active and p_user in (p.user_a, p.user_b)
     and not (case when p.user_a = p_user then p.alert_off_a else p.alert_off_b end)
     and mine.visited_at is null and (mine.ends_on is null or mine.ends_on >= p_day)
     and exists (select 1 from public.friend_visible_matches(p.id, array[m.place_a]) v where v.place_a = m.place_a and v.place_b = m.place_b)
$$;

-- 앱을 열지 않은 회원의 저장(공유 확장)을 비교할 다음 회원. 없으면 null. 비교(friend_alert_compare)와 다른 트랜잭션으로 부른다.
-- 순서는 날마다 다르게 섞고 다른 실행이 가져가는 중인 회원은 건너뛴다
create function public.friend_alert_prepare() returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_day date := public.friend_alert_day();
  v_begun constant timestamptz := clock_timestamp();
  v_user uuid;
  v_pair uuid;
begin
  -- 대상이나 시각과 관계없이 작업이 실행된 것을 남긴다. 동시에 실행 중인 다른 호출이 적고 있으면 기다리지 않는다
  update public.friend_alert_health h set prepared_at = public.friend_now()
   where h.only_row = (select x.only_row from public.friend_alert_health x
                        where x.prepared_at is null or x.prepared_at < public.friend_now() - interval '1 minute' for update skip locked);
  if v_day is null then return null; end if;
  -- 대상은 저녁 시각 전의 저장이라 하루에 한 번 만든다
  if not exists (select 1 from public.friend_alert_runs r where r.day = v_day) then
    insert into public.friend_alert_runs (user_id, day)
    select u.user_id, v_day
      from (select f.user_a as user_id from public.friend_pairs f where f.active union select f.user_b from public.friend_pairs f where f.active) u
     where public.friend_is_active(u.user_id)
       and exists (select 1 from public.places pl where pl.user_id = u.user_id and pl.origin = 'ai'
                      and pl.created_at > public.friend_now() - make_interval(days => public.friend_limit('save_days')) and pl.created_at < public.friend_evening_at(v_day))
     order by u.user_id
    on conflict do nothing;
    -- 남은 기록은 연결 200개씩 날마다 바꿔 가며 1초까지만 정리한다
    for v_pair in select f.id from public.friend_pairs f order by md5(f.id::text || v_day::text) limit 200 loop
      exit when clock_timestamp() > v_begun + interval '1 second';
      perform public.friend_sweep(v_pair, 1000);
    end loop;
  end if;
  update public.friend_alert_runs r set state = 'running', attempts = r.attempts + 1, started_at = public.friend_now()
   where r.day = v_day and r.user_id = (
     select x.user_id from public.friend_alert_runs x
      where x.day = v_day and (x.state = 'pending' or (x.state in ('running', 'failed') and x.attempts < 2 and x.started_at < public.friend_now() - interval '5 minutes'))
      order by x.attempts, md5(x.user_id::text || v_day::text) limit 1 for update skip locked)
  returning r.user_id into v_user;
  return v_user;
end;
$$;

-- 회원 한 명의 저녁 비교
create function public.friend_alert_compare(p_user uuid) returns boolean language plpgsql security definer set search_path = '' set statement_timeout = '5s' as $$
declare
  v_day date := public.friend_alert_day();
  v_ok boolean := false;
begin
  if not exists (select 1 from public.friend_alert_runs r where r.user_id = p_user and r.day = v_day and r.state = 'running') then return false; end if;
  begin
    v_ok := public.friend_compare_saves(p_user, true);
  exception when others then
    raise warning 'friend_alert_compare: %', sqlstate;
  end;
  perform public.friend_alert_finish(p_user, v_ok);
  return v_ok;
end;
$$;

-- 비교 호출이 중단됐을 때도 발송 서버가 부른다. 실패한 회원은 5분 뒤 한 번 더 시도한다
create function public.friend_alert_finish(p_user uuid, p_ok boolean) returns void language sql security definer set search_path = '' as $$
  update public.friend_alert_runs r set state = case when p_ok then 'done' else 'failed' end
   where r.user_id = p_user and r.day = public.friend_alert_day() and r.state = 'running'
$$;

-- 보낼 것을 가져간다. 가져간 뒤 결과를 기록하지 못하면 다시 보내지 않는다 (두 번 보내는 것보다 빠뜨리는 것을 고른다)
create function public.friend_alert_claim(p_limit integer) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_day date := public.friend_alert_day();
  v_out jsonb := '[]';
  v_limit integer := least(greatest(coalesce(p_limit, 0), 0), 100);
  v_count integer;
  v_pairs uuid[];
  v_user uuid;
  v_total integer := 0;
  v_todo jsonb := '[]';   -- 계산한 뒤에 한꺼번에 기록한다 (회원 행을 잠근 채 계산하지 않게)
  s record;
begin
  if v_day is null or v_limit = 0 then return v_out; end if;
  -- 1. 이번 저녁에 다시 보낼 것
  for s in
    select x.* from public.friend_alert_sends x where x.status = 'retry' and x.day = v_day order by x.updated_at, x.id limit v_limit
  loop
    select least(count(distinct i.place_id), public.friend_limit('day_reveal')), array_agg(distinct i.pair_id) into v_count, v_pairs from public.friend_alert_items(s.user_id, v_day) i;
    if v_count = 0 or not public.friend_is_active(s.user_id)
       or not exists (select 1 from public.friend_push_tokens t where t.token = s.token and t.user_id = s.user_id) then v_count := 0; end if;
    v_todo := v_todo || jsonb_build_object('send', s.id, 'count', v_count, 'pair', case when cardinality(v_pairs) = 1 then v_pairs[1] end);
    v_total := v_total + 1;
  end loop;

  -- 비교할 회원이 남았으면 새로 보내지 않는다 (하루 한 통이라 뒤에 열린 곳이 빠진다). 실패해 다시 시도할 회원도 기다린다.
  -- 40분이 지나면 남은 회원이 있어도 보낸다
  if not (public.friend_now() < public.friend_evening_at(v_day) + interval '40 minutes' and exists (
    select 1 from public.friend_alert_runs r
     where r.day = v_day and (r.state = 'pending' or (r.state = 'running' and r.started_at > public.friend_now() - interval '10 seconds')
                              or (r.state in ('running', 'failed') and r.attempts < 2)))) then
    -- 2. 아직 보내지 않은 회원
    for v_user in
      select distinct u.user_id
        from public.friend_matches m
        join public.friend_pairs p on p.id = m.pair_id and p.active
       cross join lateral (values (p.user_a), (p.user_b)) u (user_id)
       where m.source = 'save' and m.shared_at = public.friend_evening_at(v_day) and m.saver <> u.user_id
         and not exists (select 1 from public.friend_alerts a where a.user_id = u.user_id and a.day = v_day)
         and exists (select 1 from public.friend_push_tokens t where t.user_id = u.user_id)
       order by u.user_id
    loop
      exit when v_total >= v_limit;
      continue when not public.friend_is_active(v_user);
      select least(count(distinct i.place_id), public.friend_limit('day_reveal')), array_agg(distinct i.pair_id) into v_count, v_pairs from public.friend_alert_items(v_user, v_day) i;
      continue when v_count = 0;
      v_todo := v_todo || jsonb_build_object('user', v_user, 'count', v_count, 'pair', case when cardinality(v_pairs) = 1 then v_pairs[1] end);
      v_total := v_total + (select count(*)::integer from public.friend_push_tokens t where t.user_id = v_user);
    end loop;
  end if;

  -- 3. 기록. 상태 확인과 회원·날짜 기본 키가 동시 실행에서 한 번만 가져가게 한다
  for s in select (x ->> 'send')::uuid as send, (x ->> 'user')::uuid as usr, (x ->> 'count')::integer as n, (x ->> 'pair')::uuid as pair from jsonb_array_elements(v_todo) x loop
    if s.send is not null then
      with done as (
        update public.friend_alert_sends x set status = case when s.n = 0 then 'failed' else 'claimed' end, attempts = x.attempts + (s.n > 0)::integer, updated_at = public.friend_now()
         where x.id = s.send and x.status = 'retry' returning x.id, x.token)
      select v_out || coalesce(jsonb_agg(jsonb_build_object('id', done.id, 'token', done.token, 'count', s.n, 'pair_id', s.pair)), '[]') into v_out from done where s.n > 0;
      continue;
    end if;
    continue when not exists (select 1 from auth.users u where u.id = s.usr for key share skip locked);   -- 지우는 중인 회원
    insert into public.friend_alerts (user_id, day) values (s.usr, v_day) on conflict do nothing;
    continue when not found;
    with sent as (
      insert into public.friend_alert_sends (user_id, day, token, updated_at)
      select s.usr, v_day, t.token, public.friend_now() from public.friend_push_tokens t where t.user_id = s.usr
      on conflict do nothing returning id, token)
    select v_out || coalesce(jsonb_agg(jsonb_build_object('id', sent.id, 'token', sent.token, 'count', s.n, 'pair_id', s.pair)), '[]')
      into v_out from sent;
  end loop;
  perform public.friend_purge(1000);
  return v_out;
end;
$$;

-- 결과 [{ id, status: sent | retry | failed | done | gone, ticket, reason }]. reason이 credentials면 APNs 키나 Expo 토큰 때문에 거절된 것이다. gone이면 그 뒤에 다시 등록하지 않은 토큰을 지운다. 세 번까지 보낸다
create function public.friend_alert_result(p_results jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_delivered boolean := false;
  v_rejected boolean := false;
begin
  for r in select x.id, x.status, x.ticket, x.reason from jsonb_to_recordset(p_results) x (id uuid, status text, ticket text, reason text) loop
    continue when r.status is null or r.status not in ('sent', 'retry', 'failed', 'done', 'gone');
    if r.status = 'gone' then
      delete from public.friend_push_tokens t using public.friend_alert_sends s
       where s.id = r.id and s.status in ('claimed', 'sent') and t.token = s.token and t.user_id = s.user_id and t.updated_at <= s.updated_at;
    end if;
    update public.friend_alert_sends s
       set status = case when r.status = 'gone' or (r.status = 'retry' and s.attempts >= 3) then 'failed' else r.status end,
           ticket = coalesce(r.ticket, s.ticket), updated_at = public.friend_now()
     where s.id = r.id and ((s.status = 'claimed' and r.status <> 'done') or (s.status = 'sent' and r.status in ('done', 'gone', 'failed')));
    if found then
      v_delivered := v_delivered or r.status = 'done';
      v_rejected := v_rejected or (r.status = 'failed' and r.reason = 'credentials');
    end if;
  end loop;
  -- 발송 행을 잠근 뒤 마지막에 잠근다
  if v_delivered or v_rejected then
    update public.friend_alert_health h set delivered_at = case when v_delivered then public.friend_now() else h.delivered_at end,
                                            rejected_at = case when v_rejected then public.friend_now() else h.rejected_at end;
  end if;
end;
$$;

-- 보낸 지 15분이 지나 영수증을 확인할 것
create function public.friend_alert_tickets() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'ticket', x.ticket)), '[]')
    from (select s.id, s.ticket from public.friend_alert_sends s
           where s.status = 'sent' and s.ticket is not null and s.updated_at between public.friend_now() - interval '23 hours' and public.friend_now() - interval '15 minutes'
           order by s.updated_at limit 300) x
$$;

-- 6. 권한 ----------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any (array['friend_evening_at', 'friend_today', 'friend_next_evening', 'friend_was_revealed', 'friend_instant_allowed',
              'friend_day_seen', 'friend_day_used', 'friend_compare_saves', 'friend_saved_overlaps', 'friend_ack_notices', 'friend_set_alert', 'friend_alert_ready', 'friend_register_push', 'friend_push_registered',
              'friend_unregister_push', 'friend_alert_day', 'friend_alert_items', 'friend_alert_prepare', 'friend_alert_compare', 'friend_alert_finish', 'friend_alert_claim',
              'friend_alert_result', 'friend_alert_tickets']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    if r.proname = any (array['friend_saved_overlaps', 'friend_ack_notices', 'friend_set_alert', 'friend_register_push', 'friend_push_registered', 'friend_unregister_push']) then
      execute format('grant execute on function %s to authenticated', r.sig);
      if r.proname = 'friend_unregister_push' then execute format('grant execute on function %s to anon', r.sig); end if;
    elsif r.proname = any (array['friend_alert_prepare', 'friend_alert_compare', 'friend_alert_finish', 'friend_alert_claim', 'friend_alert_result', 'friend_alert_tickets']) then
      execute format('grant execute on function %s to service_role', r.sig);
    end if;
  end loop;
end $$;
