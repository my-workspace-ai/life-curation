-- 관리자 화면 (앱 /admin): 회원 역할 + 요청 기록 + 관리자 전용 조회 함수
-- 관리자 데이터는 security definer 함수(admin_*) 뒤에만 둔다. 함수는 첫 줄에서 is_super_admin()을 검사한다.
-- 일반 회원 토큰으로 부르면 42501(forbidden). analyze_events 테이블은 service_role만 읽고 쓴다.
-- 코드: supabase/functions/_shared/events.ts, app/src/lib/admin.ts, app/src/app/admin.tsx

-- 1. 회원 역할 ----------------------------------------------------------------
-- 회원마다 행 하나. 가입 트리거가 만들고 기존 회원은 아래 backfill이 채운다.
-- 역할 변경은 SQL Editor에서만 한다 (docs/setup.md "관리자 지정"). 앱에는 변경 경로가 없다.
create table public.user_profiles (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  role       text not null default 'user' check (role in ('user', 'super_admin')),
  created_at timestamptz not null default now()
);

alter table public.user_profiles enable row level security;
create policy "user_profiles: 본인 행 조회" on public.user_profiles for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on table public.user_profiles from anon, authenticated;
grant select on table public.user_profiles to authenticated;
grant select, insert, update, delete on table public.user_profiles to service_role;

create or replace function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_profiles (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user_profile() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.handle_new_user_profile();

insert into public.user_profiles (user_id)
select id from auth.users
on conflict (user_id) do nothing;

-- 2. 요청 기록 ----------------------------------------------------------------
-- analyze 요청 1건 = 1행 (BAD_REQUEST·UNSUPPORTED_URL은 외부 호출이 없어 기록하지 않는다).
-- URL·캡션·IP는 저장하지 않는다. 비용 추정 근거(토큰·외부 호출 수)만 남긴다. 180일 뒤 정리.
create table public.analyze_events (
  id                   bigint generated always as identity primary key,
  created_at           timestamptz not null default now(),
  user_id              uuid references auth.users (id) on delete set null,  -- 비로그인 null
  platform             text check (platform in ('youtube', 'tiktok', 'instagram')),
  cache                text not null check (cache in ('hit', 'miss', 'off', 'saved')),
  outcome              text not null check (length(outcome) between 1 and 40),  -- ok 또는 계약 오류 코드
  places_count         smallint check (places_count between 0 and 10),
  claude_input_tokens  integer not null default 0 check (claude_input_tokens >= 0),
  claude_output_tokens integer not null default 0 check (claude_output_tokens >= 0),
  hikerapi_calls       smallint not null default 0 check (hikerapi_calls >= 0),
  youtube_units        smallint not null default 0 check (youtube_units >= 0),
  duration_ms          integer check (duration_ms >= 0)
);

create index analyze_events_created_idx on public.analyze_events (created_at);
create index analyze_events_user_created_idx on public.analyze_events (user_id, created_at) where user_id is not null;

alter table public.analyze_events enable row level security;
-- 정책 없음 → anon/authenticated는 행이 보이지 않는다. 권한도 회수한다.
revoke all on table public.analyze_events from anon, authenticated;
grant select, insert, delete on table public.analyze_events to service_role;

-- 기존 정리 구간(요청 50번에 한 번꼴)에 analyze_events 180일 정리를 더한다. 나머지는 090000과 같다.
create or replace function public.analyze_consume_quota(
  p_keys        text[],
  p_limits      integer[],
  p_ttl_seconds integer[]
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n      integer := coalesce(array_length(p_keys, 1), 0);
  failed integer := 0;
  i      integer;
begin
  if n <> coalesce(array_length(p_limits, 1), 0) or n <> coalesce(array_length(p_ttl_seconds, 1), 0) then
    raise exception 'analyze_consume_quota: 배열 길이가 다릅니다';
  end if;

  if random() < 0.02 then
    delete from public.analyze_rate_limits where expires_at < now();
    delete from public.analyze_cache where expires_at < now();
    delete from public.analyze_events where created_at < now() - interval '180 days';
  end if;

  begin
    for i in 1 .. n loop
      if p_limits[i] is null or p_limits[i] < 1 then
        failed := i;
        raise exception using errcode = 'P0001', message = 'quota exceeded';
      end if;
      insert into public.analyze_rate_limits as r (key, count, expires_at)
      values (p_keys[i], 1, now() + make_interval(secs => p_ttl_seconds[i]))
      on conflict (key) do update
        set count = r.count + 1
        where r.count < p_limits[i];
      if not found then
        failed := i;
        raise exception using errcode = 'P0001', message = 'quota exceeded';
      end if;
    end loop;
  exception
    when sqlstate 'P0001' then
      return failed;
  end;

  return 0;
end;
$$;

revoke all on function public.analyze_consume_quota(text[], integer[], integer[]) from public, anon, authenticated;
grant execute on function public.analyze_consume_quota(text[], integer[], integer[]) to service_role;

-- 3. 관리자 판별 -------------------------------------------------------------
create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_profiles
    where user_id = auth.uid() and role = 'super_admin'
  );
$$;

revoke all on function public.is_super_admin() from public, anon;
grant execute on function public.is_super_admin() to authenticated;

-- 이메일 마스킹: 앞 2글자 + *** + @도메인 (ki***@kakao.com). 없으면 null
create or replace function public.admin_mask_email(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_email is null or position('@' in p_email) = 0 then null
    else left(split_part(p_email, '@', 1), 2) || '***@' || split_part(p_email, '@', 2)
  end;
$$;

revoke all on function public.admin_mask_email(text) from public, anon, authenticated;

-- 4. 관리자 조회 함수 ---------------------------------------------------------
-- 회원 목록: 마지막 로그인 순, 한 번에 최대 200명
create or replace function public.admin_list_users(p_limit integer default 50, p_offset integer default 0)
returns table (
  user_id uuid,
  nickname text,
  email_masked text,
  role text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  post_count bigint,
  place_count bigint,
  analyses_30d bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select
    u.id,
    coalesce(u.raw_user_meta_data ->> 'name', u.raw_user_meta_data ->> 'nickname', u.raw_user_meta_data ->> 'full_name'),
    public.admin_mask_email(u.email::text),
    coalesce(p.role, 'user'),
    u.created_at,
    u.last_sign_in_at,
    (select count(*) from public.posts po where po.user_id = u.id),
    (select count(*) from public.places pl where pl.user_id = u.id),
    (select count(*) from public.analyze_events e where e.user_id = u.id and e.created_at > now() - interval '30 days')
  from auth.users u
  left join public.user_profiles p on p.user_id = u.id
  order by u.last_sign_in_at desc nulls last, u.created_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 200))
  offset greatest(0, coalesce(p_offset, 0));
end;
$$;

-- 요약 숫자 (회원 탭·사용 탭·수입 기준 회원 수). 날짜 경계는 KST
create or replace function public.admin_overview()
returns table (
  total_users bigint,
  active_users_30d bigint,
  new_users_7d bigint,
  total_posts bigint,
  total_places bigint,
  requests_today bigint,
  global_quota_used_today integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select
    (select count(*) from auth.users),
    (select count(distinct e.user_id) from public.analyze_events e
      where e.user_id is not null and e.created_at > now() - interval '30 days'),
    (select count(*) from auth.users u where u.created_at > now() - interval '7 days'),
    (select count(*) from public.posts),
    (select count(*) from public.places),
    (select count(*) from public.analyze_events e where (e.created_at at time zone 'Asia/Seoul')::date = v_today),
    (select r.count from public.analyze_rate_limits r where r.key = 'global:d:' || to_char(v_today, 'YYYY-MM-DD'));
end;
$$;

-- 일별 사용량·비용 근거 (KST 날짜, 최근 p_days일, 최대 92일). 요청이 없는 날도 0으로 채운다
create or replace function public.admin_daily_usage(p_days integer default 14)
returns table (
  day date,
  requests bigint,
  fresh bigint,
  cached bigint,
  failed bigint,
  rate_limited bigint,
  youtube bigint,
  instagram bigint,
  tiktok bigint,
  claude_input_tokens bigint,
  claude_output_tokens bigint,
  hikerapi_calls bigint,
  youtube_units bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days integer := greatest(1, least(coalesce(p_days, 14), 92));
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  with days as (
    select (v_today - g)::date as d from generate_series(0, v_days - 1) g
  ), ev as (
    select (e.created_at at time zone 'Asia/Seoul')::date as d, e.*
    from public.analyze_events e
    where e.created_at >= ((v_today - (v_days - 1))::timestamp at time zone 'Asia/Seoul')
  )
  select
    days.d,
    count(ev.id),
    count(ev.id) filter (where ev.cache in ('miss', 'off') and ev.outcome <> 'RATE_LIMITED'),
    count(ev.id) filter (where ev.cache in ('hit', 'saved')),
    count(ev.id) filter (where ev.outcome not in ('ok', 'RATE_LIMITED')),
    count(ev.id) filter (where ev.outcome = 'RATE_LIMITED'),
    count(ev.id) filter (where ev.platform = 'youtube'),
    count(ev.id) filter (where ev.platform = 'instagram'),
    count(ev.id) filter (where ev.platform = 'tiktok'),
    coalesce(sum(ev.claude_input_tokens), 0)::bigint,
    coalesce(sum(ev.claude_output_tokens), 0)::bigint,
    coalesce(sum(ev.hikerapi_calls), 0)::bigint,
    coalesce(sum(ev.youtube_units), 0)::bigint
  from days
  left join ev on ev.d = days.d
  group by days.d
  order by days.d;
end;
$$;

-- 이번 달(KST) 누적 비용 근거 + HikerAPI 전체 누적 (무료 100회 차감용)
create or replace function public.admin_month_usage()
returns table (
  month_start date,
  requests bigint,
  claude_input_tokens bigint,
  claude_output_tokens bigint,
  hikerapi_calls bigint,
  hikerapi_calls_all_time bigint,
  youtube_units_max_day bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_month date := date_trunc('month', now() at time zone 'Asia/Seoul')::date;
  v_from timestamptz := v_month::timestamp at time zone 'Asia/Seoul';
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select
    v_month,
    (select count(*) from public.analyze_events e where e.created_at >= v_from),
    (select coalesce(sum(e.claude_input_tokens), 0)::bigint from public.analyze_events e where e.created_at >= v_from),
    (select coalesce(sum(e.claude_output_tokens), 0)::bigint from public.analyze_events e where e.created_at >= v_from),
    (select coalesce(sum(e.hikerapi_calls), 0)::bigint from public.analyze_events e where e.created_at >= v_from),
    (select coalesce(sum(e.hikerapi_calls), 0)::bigint from public.analyze_events e),
    (select coalesce(max(t.units), 0)::bigint from (
       select sum(e.youtube_units) as units from public.analyze_events e
       where e.created_at >= v_from
       group by (e.created_at at time zone 'Asia/Seoul')::date
     ) t);
end;
$$;

revoke all on function public.admin_list_users(integer, integer) from public, anon;
revoke all on function public.admin_overview() from public, anon;
revoke all on function public.admin_daily_usage(integer) from public, anon;
revoke all on function public.admin_month_usage() from public, anon;
grant execute on function public.admin_list_users(integer, integer) to authenticated;
grant execute on function public.admin_overview() to authenticated;
grant execute on function public.admin_daily_usage(integer) to authenticated;
grant execute on function public.admin_month_usage() to authenticated;
