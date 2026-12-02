-- 관리자 화면 고도화: 핵심 지표 · 한도·비용 제어 · 분석 실패 들여다보기 (설계 docs/product/admin.md)
-- 1) app_settings: 호출 한도 값. Edge Function이 service_role로 읽고(60초 캐시), 관리자는 admin_* RPC로만 보고 바꾼다.
-- 2) reminder_events: 잊은 곳 리마인드 노출·코스 도착 알림 열람 기록. 앱이 본인 것만 security definer RPC로 남긴다.
-- 3) 관리자 조회 RPC: admin_core_metrics, admin_failure_insights, admin_list_settings, admin_setting_history, admin_set_setting.
-- 모든 관리자 RPC는 첫 줄에서 is_super_admin()을 검사한다 (일반 회원 42501).
-- 이 프로젝트는 새 테이블에 API 역할 기본 권한이 없다 → GRANT를 직접 적는다.

-- 1. 운영 설정 (호출 한도) ------------------------------------------------------
-- 키와 허용 범위. supabase/functions/_shared/settings.ts SETTING_SPECS, app/src/lib/adminSettings.ts 와 같아야 한다 (테스트가 비교).
-- 범위 밖 값은 저장하지 않는다: 0(=제한 없음)이나 터무니없이 큰 값으로 비용 상한이 사라지지 않게.
create or replace function public.app_setting_specs()
returns table (key text, default_value integer, min_value integer, max_value integer)
language sql
immutable
set search_path = ''
as $$
  values
    ('analyze.global_per_day', 150, 1, 500),
    ('analyze.ip_per_hour',     10, 1, 200),
    ('analyze.ip_per_day',      30, 1, 1000),
    ('taste.global_per_day',   100, 1, 2000),
    ('taste.user_per_day',      10, 1, 100),
    ('places.search_per_hour',  60, 1, 600),
    ('places.search_per_day',  300, 1, 5000),
    ('places.course_per_hour',  10, 1, 100),
    ('places.course_per_day',   30, 1, 500)
$$;

revoke all on function public.app_setting_specs() from public, anon, authenticated;


create or replace function public.app_setting_is_valid(p_key text, p_value integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1 from public.app_setting_specs() s
    where s.key = p_key and p_value between s.min_value and s.max_value
  );
$$;

revoke all on function public.app_setting_is_valid(text, integer) from public, anon, authenticated;

-- 행이 없는 키 = 코드 기본값(또는 함수 환경변수 값). 행 = 관리자가 바꾼 값
create table public.app_settings (
  key        text primary key,
  value      integer not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  constraint app_settings_valid check (public.app_setting_is_valid(key, value))
);

-- 변경 이력 (누가·언제·무엇을). old/new null = 기본값
create table public.app_settings_history (
  id         bigint generated always as identity primary key,
  key        text not null,
  old_value  integer,
  new_value  integer,
  changed_at timestamptz not null default now(),
  changed_by uuid references auth.users (id) on delete set null
);

create index app_settings_history_changed_idx on public.app_settings_history (changed_at desc);

alter table public.app_settings enable row level security;
alter table public.app_settings_history enable row level security;
-- 정책 없음 → anon/authenticated는 행이 보이지 않는다. Edge Function(service_role)만 읽는다.
revoke all on table public.app_settings from anon, authenticated;
revoke all on table public.app_settings_history from anon, authenticated;
grant select on table public.app_settings to service_role;
grant select on table public.app_settings_history to service_role;

-- 2. 리마인드·도착 알림 기록 ------------------------------------------------------
-- 한 행 = (회원, 경로, 대상, KST 날짜) 한 번. 같은 날 같은 대상을 여러 번 보여도 한 행 (테이블이 커지지 않게).
-- channel: result = 결과 화면 리마인드 카드, notification = 공유 완료 알림에 붙은 리마인드 (확장이 소비한 기록을 앱이 옮김),
--          course_arrival = 코스 도착 알림을 눌러 연 경우 (발송 자체는 기기 안에서 일어나 서버가 알 수 없다).
-- 장소·코스 칸을 지우면 기록도 함께 지운다. 180일 지나면 정리. 위치·URL·캡션은 담지 않는다.
create table public.reminder_events (
  id       bigint generated always as identity primary key,
  user_id  uuid not null references auth.users (id) on delete cascade,
  channel  text not null check (channel in ('result', 'notification', 'course_arrival')),
  place_id uuid references public.places (id) on delete cascade,
  stop_id  uuid references public.course_stops (id) on delete cascade,
  shown_at timestamptz not null,
  shown_on date not null,
  created_at timestamptz not null default now(),
  check (
    (channel in ('result', 'notification') and place_id is not null and stop_id is null)
    or (channel = 'course_arrival' and stop_id is not null and place_id is null)
  )
);

create unique index reminder_events_once_a_day_idx
  on public.reminder_events (user_id, channel, coalesce(place_id, stop_id), shown_on);
create index reminder_events_shown_idx on public.reminder_events (shown_at);
create index reminder_events_place_idx on public.reminder_events (place_id) where place_id is not null;
create index reminder_events_stop_idx on public.reminder_events (stop_id) where stop_id is not null;

alter table public.reminder_events enable row level security;
-- 정책 없음: 앱은 아래 RPC로만 기록하고, 관리자 집계 RPC만 읽는다
revoke all on table public.reminder_events from anon, authenticated;
grant select, delete on table public.reminder_events to service_role;

-- 리마인드 노출 기록. 본인 장소가 아니면 아무것도 하지 않고 false (존재 여부를 알려 주지 않는다).
-- p_shown_at: notification 만 사용한다 (공유 확장이 알림을 보낸 시각). 7일보다 오래됐거나 미래면 지금 시각으로 기록한다.
-- result 는 화면에 보일 때 바로 기록하므로 항상 서버 시각을 사용한다.
create or replace function public.log_reminder_shown(p_place_id uuid, p_channel text, p_shown_at timestamptz default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_at timestamptz;
begin
  if v_uid is null then
    raise exception 'log_reminder_shown: 로그인 필요' using errcode = '42501';
  end if;
  if p_channel is null or p_channel not in ('result', 'notification') or p_place_id is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if not exists (select 1 from public.places pl where pl.id = p_place_id and pl.user_id = v_uid) then
    return false;
  end if;
  v_at := case
    when p_channel <> 'notification' or p_shown_at is null or p_shown_at > now() + interval '5 minutes' or p_shown_at < now() - interval '7 days' then now()
    else p_shown_at
  end;

  if random() < 0.02 then
    delete from public.reminder_events where shown_at < now() - interval '180 days';
  end if;

  insert into public.reminder_events (user_id, channel, place_id, shown_at, shown_on)
  values (v_uid, p_channel, p_place_id, v_at, (v_at at time zone 'Asia/Seoul')::date)
  on conflict (user_id, channel, (coalesce(place_id, stop_id)), shown_on) do nothing;
  return true;
end;
$$;

-- 코스 도착 알림을 눌러 연 기록. 본인 코스 칸이 아니면 false
create or replace function public.log_course_arrival_opened(p_stop_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'log_course_arrival_opened: 로그인 필요' using errcode = '42501';
  end if;
  if p_stop_id is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if not exists (select 1 from public.course_stops s where s.id = p_stop_id and s.user_id = v_uid) then
    return false;
  end if;
  insert into public.reminder_events (user_id, channel, stop_id, shown_at, shown_on)
  values (v_uid, 'course_arrival', p_stop_id, now(), (now() at time zone 'Asia/Seoul')::date)
  on conflict (user_id, channel, (coalesce(place_id, stop_id)), shown_on) do nothing;
  return true;
end;
$$;

revoke all on function public.log_reminder_shown(uuid, text, timestamptz) from public, anon;
revoke all on function public.log_course_arrival_opened(uuid) from public, anon;
grant execute on function public.log_reminder_shown(uuid, text, timestamptz) to authenticated;
grant execute on function public.log_course_arrival_opened(uuid) to authenticated;

-- 코스를 처음 시작한 시각. activated_at 은 완료·취소 때 지워지므로 퍼널 "시작"은 이 컬럼을 집계한다.
-- 한 번 채우면 바꾸지 않는다. 이 마이그레이션 전에 끝난 코스는 시작 시각이 남아 있지 않아 채울 수 없다.
alter table public.courses add column first_activated_at timestamptz;
update public.courses set first_activated_at = activated_at where activated_at is not null;

create or replace function public.courses_keep_first_activated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.first_activated_at is not null then
    new.first_activated_at := old.first_activated_at;
  elsif new.activated_at is not null then
    new.first_activated_at := new.activated_at;
  end if;
  return new;
end;
$$;

revoke all on function public.courses_keep_first_activated_at() from public, anon, authenticated;

create trigger courses_keep_first_activated_at
  before insert or update on public.courses
  for each row execute function public.courses_keep_first_activated_at();

-- 3. 관리자: 한도 설정 ------------------------------------------------------------
-- 키별 현재 값·기본값·범위와 지금 창의 사용량. used_scope: global = 서비스 전체 카운터,
-- max_subject = 가장 많이 쓴 IP(analyze) 또는 회원(취향 문장·검색·코스) 한 명의 카운터
create or replace function public.admin_list_settings()
returns table (
  key text,
  value integer,
  default_value integer,
  min_value integer,
  max_value integer,
  updated_at timestamptz,
  used_now integer,
  used_scope text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamp := now() at time zone 'Asia/Seoul';
  v_day text := to_char(v_now, 'YYYY-MM-DD');
  v_hour text := to_char(v_now, 'YYYY-MM-DD"T"HH24');
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  with pat as (
    select * from (values
      ('analyze.global_per_day', 'global:d:' || v_day, 'global'),
      ('analyze.ip_per_hour',    'ip:%:h:' || v_hour, 'max_subject'),
      ('analyze.ip_per_day',     'ip:%:d:' || v_day, 'max_subject'),
      ('taste.global_per_day',   'course-taste:global:d:' || v_day, 'global'),
      ('taste.user_per_day',     'course-taste:user:%:d:' || v_day, 'max_subject'),
      ('places.search_per_hour', 'places-search:user:%:h:' || v_hour, 'max_subject'),
      ('places.search_per_day',  'places-search:user:%:d:' || v_day, 'max_subject'),
      ('places.course_per_hour', 'places-course:user:%:h:' || v_hour, 'max_subject'),
      ('places.course_per_day',  'places-course:user:%:d:' || v_day, 'max_subject')
    ) t (key, pattern, scope)
  )
  select
    s.key,
    a.value,
    s.default_value,
    s.min_value,
    s.max_value,
    a.updated_at,
    coalesce((select max(r.count) from public.analyze_rate_limits r where r.key like p.pattern), 0)::integer,
    p.scope
  from public.app_setting_specs() s
  join pat p on p.key = s.key
  left join public.app_settings a on a.key = s.key
  order by s.key;
end;
$$;

-- 값 변경. p_value null = 기본값으로 되돌리기(행 삭제). 모르는 키 = 22023 UNKNOWN_KEY, 범위 밖 = 22023 OUT_OF_RANGE
create or replace function public.admin_set_setting(p_key text, p_value integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_old integer;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.app_setting_specs() s where s.key = p_key) then
    raise exception 'UNKNOWN_KEY' using errcode = '22023';
  end if;
  if p_value is not null and not public.app_setting_is_valid(p_key, p_value) then
    raise exception 'OUT_OF_RANGE' using errcode = '22023';
  end if;

  select a.value into v_old from public.app_settings a where a.key = p_key for update;
  if v_old is not distinct from p_value then
    return;
  end if;
  if p_value is null then
    delete from public.app_settings a where a.key = p_key;
  else
    insert into public.app_settings as a (key, value, updated_at, updated_by)
    values (p_key, p_value, now(), v_uid)
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  end if;
  insert into public.app_settings_history (key, old_value, new_value, changed_by)
  values (p_key, v_old, p_value, v_uid);
end;
$$;

-- 최근 변경 이력 (최대 100건). 바꾼 사람은 닉네임만
create or replace function public.admin_setting_history(p_limit integer default 30)
returns table (key text, old_value integer, new_value integer, changed_at timestamptz, changed_by_name text)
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
  select h.key, h.old_value, h.new_value, h.changed_at,
         coalesce(u.raw_user_meta_data ->> 'name', u.raw_user_meta_data ->> 'nickname')
  from public.app_settings_history h
  left join auth.users u on u.id = h.changed_by
  order by h.changed_at desc, h.id desc
  limit greatest(1, least(coalesce(p_limit, 30), 100));
end;
$$;

-- 4. 관리자: 핵심 지표 (북극성: 저장한 곳이 실제 방문으로 이어지는가) ---------------------------
-- 최고 관리자 본인의 데이터는 뺀다 (테스트 데이터가 지표를 흔들지 않게). 정의는 docs/product/admin.md 2절.
create or replace function public.admin_core_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admins uuid[];
  v_week date := date_trunc('week', now() at time zone 'Asia/Seoul')::date;
  v_from timestamptz := (date_trunc('week', now() at time zone 'Asia/Seoul') - interval '7 weeks') at time zone 'Asia/Seoul';
  v_visit jsonb;
  v_days jsonb;
  v_wau jsonb;
  v_wau_now bigint;
  v_reminders jsonb;
  v_course jsonb;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_admins := array(select p.user_id from public.user_profiles p where p.role = 'super_admin');

  -- 저장 → 가 봤어요
  select jsonb_build_object(
    'places', count(*),
    'visited', count(*) filter (where pl.visited_at is not null),
    'recent_places', count(*) filter (where pl.created_at >= now() - interval '30 days'),
    'recent_visited', count(*) filter (where pl.created_at >= now() - interval '30 days' and pl.visited_at is not null),
    'matured_places', count(*) filter (where pl.created_at < now() - interval '30 days' and pl.created_at >= now() - interval '90 days'),
    'matured_visited_30d', count(*) filter (
      where pl.created_at < now() - interval '30 days' and pl.created_at >= now() - interval '90 days'
        and pl.visited_at is not null and pl.visited_at < pl.created_at + interval '30 days')
  ) into v_visit
  from public.places pl
  where not (pl.user_id = any (v_admins));

  -- 저장 후 방문까지 걸린 일수 (방문한 장소만)
  with d as (
    select floor(greatest(0, extract(epoch from (pl.visited_at - pl.created_at))) / 86400)::integer as days
    from public.places pl
    where pl.visited_at is not null and not (pl.user_id = any (v_admins))
  ), b as (
    select * from (values (0, '당일', 0, 0), (1, '1~3일', 1, 3), (2, '4~7일', 4, 7), (3, '8~14일', 8, 14),
                          (4, '15~30일', 15, 30), (5, '31~90일', 31, 90), (6, '91일 이상', 91, 2147483647)) t (ord, label, lo, hi)
  )
  select jsonb_build_object(
    'buckets', (select jsonb_agg(jsonb_build_object('label', b.label, 'count',
                  (select count(*) from d where d.days between b.lo and b.hi)) order by b.ord) from b),
    'median_days', (select percentile_cont(0.5) within group (order by d.days) from d)
  ) into v_days;

  -- 주간 활성 회원 (KST 월요일 시작 8주). 활동 = 분석·장소 저장·가 봤어요·리마인드 노출·코스 만들기·후기
  with act as (
    select e.user_id, e.created_at as at from public.analyze_events e where e.user_id is not null and e.created_at >= v_from
    union all select pl.user_id, pl.created_at from public.places pl where pl.created_at >= v_from
    union all select pl.user_id, pl.visited_at from public.places pl where pl.visited_at >= v_from
    union all select r.user_id, r.shown_at from public.reminder_events r where r.shown_at >= v_from
    union all select c.user_id, c.created_at from public.courses c where c.created_at >= v_from
    union all select rv.user_id, rv.created_at from public.reviews rv where rv.created_at >= v_from
  ), a as (
    select act.user_id, date_trunc('week', act.at at time zone 'Asia/Seoul')::date as w, act.at
    from act where not (act.user_id = any (v_admins))
  ), weeks as (
    select (v_week - 7 * g)::date as w from generate_series(0, 7) g
  )
  select
    (select jsonb_agg(jsonb_build_object('week_start', weeks.w,
        'users', (select count(distinct a.user_id) from a where a.w = weeks.w)) order by weeks.w) from weeks),
    (select count(distinct a.user_id) from a where a.at >= now() - interval '7 days')
  into v_wau, v_wau_now;

  -- 리마인드 노출 → 방문 (최근 90일 노출, 노출 뒤 14일 안 가 봤어요). 장소 단위 중복 제거.
  -- matured = 14일이 지난 노출이 있는 장소 (전환율 분모), matured_visited = 그 노출 뒤 14일 안 방문 (분자),
  -- in_progress = 아직 14일이 지나지 않은 노출만 있는 장소
  select coalesce(jsonb_agg(jsonb_build_object('channel', t.channel, 'shown', t.shown, 'matured', t.matured,
           'matured_visited', t.matured_visited, 'in_progress', t.shown - t.matured)
           order by t.channel), '[]'::jsonb)
  into v_reminders
  from (
    select r.channel,
           count(distinct r.place_id) as shown,
           count(distinct r.place_id) filter (where r.shown_at < now() - interval '14 days'
             and pl.visited_at >= r.shown_at and pl.visited_at < r.shown_at + interval '14 days') as matured_visited,
           count(distinct r.place_id) filter (where r.shown_at < now() - interval '14 days') as matured
    from public.reminder_events r
    join public.places pl on pl.id = r.place_id
    where r.channel in ('result', 'notification') and r.shown_at >= now() - interval '90 days'
      and not (r.user_id = any (v_admins))
    group by r.channel
  ) t;

  -- 코스 퍼널 (최근 90일에 만든 코스): 생성 → 시작 → 도착 알림 열람 → 후기 1개 이상
  select jsonb_build_object(
    'created', count(*),
    'activated', count(*) filter (where c.first_activated_at is not null),
    'arrival_opened', count(*) filter (where exists (
        select 1 from public.reminder_events r join public.course_stops s on s.id = r.stop_id
        where r.channel = 'course_arrival' and s.course_id = c.id)),
    'reviewed', count(*) filter (where exists (
        select 1 from public.reviews rv join public.course_stops s on s.id = rv.stop_id where s.course_id = c.id))
  ) into v_course
  from public.courses c
  where c.created_at >= now() - interval '90 days' and not (c.user_id = any (v_admins));

  return jsonb_build_object(
    'visit', v_visit,
    'visit_days', v_days,
    'wau', coalesce(v_wau, '[]'::jsonb),
    'wau_now', v_wau_now,
    'reminders', v_reminders,
    'course', v_course
  );
end;
$$;

-- 5. 관리자: 분석 실패 들여다보기 --------------------------------------------------
-- 요청 기록(analyze_events): 새로 분석한 요청(cache miss·off)만 집계한다. 호출 제한·토큰 오류·취향 문장은 분석 실패와 무관하므로 뺀다.
-- 저장 데이터: 로그인 회원 계정에 이미 저장된 것만 읽고 회원 식별자는 돌려주지 않는다.
-- 목록의 created_at 은 KST 날짜만 돌려주고 순서는 저장 시각 최신순이다.
-- 좌표 없는 장소 목록은 AI가 캡션에서 추출한 장소(origin 'ai')만 돌려준다 (회원이 직접 넣은 집·회사 같은 장소 제외).
-- 공유할 때마다 새로 만들어지는 단축·공유 링크는 공유한 사람을 추정하는 단서가 될 수 있어 관리자에게 돌려주지 않는다
create or replace function public.admin_visible_source_url(p_url text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_url ~* '^https?://(vm|vt)\.tiktok\.com(/|$)' then null
    when p_url ~* '^https?://([a-z0-9-]+\.)*tiktok\.com/t/' then null
    when p_url ~* '^https?://([a-z0-9-]+\.)*instagram\.com/share(/|$)' then null
    else p_url
  end;
$$;

revoke all on function public.admin_visible_source_url(text) from public, anon, authenticated;

create or replace function public.admin_failure_insights(p_days integer default 30, p_limit integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days integer := greatest(1, least(coalesce(p_days, 30), 180));
  v_limit integer := greatest(1, least(coalesce(p_limit, 30), 100));
  v_from timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 180)));
  v_platforms jsonb;
  v_codes jsonb;
  v_saved jsonb;
  v_unlocated jsonb;
  v_empty jsonb;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('platform', t.platform, 'requests', t.requests, 'failed', t.failed,
           'ok', t.ok, 'zero_places', t.zero_places) order by t.platform), '[]'::jsonb)
  into v_platforms
  from (
    select e.platform,
           count(*) as requests,
           count(*) filter (where e.outcome <> 'ok') as failed,
           count(*) filter (where e.outcome = 'ok') as ok,
           count(*) filter (where e.outcome = 'ok' and e.places_count = 0) as zero_places
    from public.analyze_events e
    where e.created_at >= v_from and e.platform is not null and e.cache in ('miss', 'off')
      and e.outcome not in ('RATE_LIMITED', 'AUTH_INVALID', 'course_taste')
    group by e.platform
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('platform', t.platform, 'code', t.outcome, 'count', t.n)
           order by t.n desc, t.platform, t.outcome), '[]'::jsonb)
  into v_codes
  from (
    select e.platform, e.outcome, count(*) as n
    from public.analyze_events e
    where e.created_at >= v_from and e.platform is not null and e.cache in ('miss', 'off')
      and e.outcome not in ('ok', 'RATE_LIMITED', 'AUTH_INVALID', 'course_taste')
    group by e.platform, e.outcome
  ) t;

  select jsonb_build_object(
    'posts', (select count(*) from public.posts),
    'empty_posts', (select count(*) from public.posts po where not exists (select 1 from public.places pl where pl.post_id = po.id)),
    'ai_places', (select count(*) from public.places pl where pl.origin = 'ai'),
    'ai_no_coords', (select count(*) from public.places pl where pl.origin = 'ai' and pl.lat is null),
    'ai_no_address_no_coords', (select count(*) from public.places pl where pl.origin = 'ai' and pl.lat is null and pl.address is null)
  ) into v_saved;

  select coalesce(jsonb_agg(to_jsonb(t) - 'ord' order by t.ord desc), '[]'::jsonb)
  into v_unlocated
  from (
    select pl.place_name, pl.address, pl.category, po.source_platform as platform,
           public.admin_visible_source_url(po.source_url) as source_url,
           left(po.caption, 200) as caption_excerpt,
           (pl.created_at at time zone 'Asia/Seoul')::date as created_at, pl.created_at as ord
    from public.places pl
    join public.posts po on po.id = pl.post_id
    where pl.origin = 'ai' and pl.lat is null
    order by pl.created_at desc
    limit v_limit
  ) t;

  select coalesce(jsonb_agg(to_jsonb(t) - 'ord' order by t.ord desc), '[]'::jsonb)
  into v_empty
  from (
    select po.source_platform as platform, public.admin_visible_source_url(po.source_url) as source_url,
           left(po.caption, 200) as caption_excerpt, (po.created_at at time zone 'Asia/Seoul')::date as created_at, po.created_at as ord
    from public.posts po
    where not exists (select 1 from public.places pl where pl.post_id = po.id)
    order by po.created_at desc
    limit v_limit
  ) t;

  return jsonb_build_object(
    'days', v_days,
    'platforms', v_platforms,
    'codes', v_codes,
    'saved', v_saved,
    'unlocated', v_unlocated,
    'empty_posts', v_empty
  );
end;
$$;

revoke all on function public.admin_list_settings() from public, anon;
revoke all on function public.admin_set_setting(text, integer) from public, anon;
revoke all on function public.admin_setting_history(integer) from public, anon;
revoke all on function public.admin_core_metrics() from public, anon;
revoke all on function public.admin_failure_insights(integer, integer) from public, anon;
grant execute on function public.admin_list_settings() to authenticated;
grant execute on function public.admin_set_setting(text, integer) to authenticated;
grant execute on function public.admin_setting_history(integer) to authenticated;
grant execute on function public.admin_core_metrics() to authenticated;
grant execute on function public.admin_failure_insights(integer, integer) to authenticated;
