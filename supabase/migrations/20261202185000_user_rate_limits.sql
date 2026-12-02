-- analyze 회원별 한도: 로그인 회원은 user:<uuid>, 비로그인은 ip:<해시>와 anon-global 로 센다.
-- 설정 키 3개(analyze.user_per_hour·user_per_day·anon_global_per_day)를 더하고, 비로그인 IP 기본값을 시간 10 → 5, 하루 30 → 10으로 낮춘다(한 IP가 비로그인 전체 30회를 다 쓰지 못하게). 카운터 함수 analyze_consume_quota 는 그대로다.
-- 키·범위는 supabase/functions/_shared/settings.ts, app/src/lib/adminSettings.ts 와 같아야 한다 (테스트가 비교).
-- app_setting_specs()·admin_list_settings() 를 다시 정의하는 뒤 마이그레이션은 이 키들을 빠뜨리면 안 된다.

create or replace function public.app_setting_specs()
returns table (key text, default_value integer, min_value integer, max_value integer)
language sql
immutable
set search_path = ''
as $$
  values
    ('analyze.global_per_day', 150, 1, 500),
    ('analyze.user_per_hour',       20, 1, 200),
    ('analyze.user_per_day',        50, 1, 500),
    ('analyze.anon_global_per_day', 30, 1, 500),
    ('analyze.ip_per_hour',      5, 1, 200),
    ('analyze.ip_per_day',      10, 1, 1000),
    ('taste.global_per_day',   100, 1, 2000),
    ('taste.user_per_day',      10, 1, 100),
    ('places.search_per_hour',  60, 1, 600),
    ('places.search_per_day',  300, 1, 5000),
    ('places.course_per_hour',  10, 1, 100),
    ('places.course_per_day',   30, 1, 500)
$$;

revoke all on function public.app_setting_specs() from public, anon, authenticated;

-- 키별 현재 값과 지금 창의 사용량. LIKE 패턴은 앞부분이 고정이라 user:% 가 places-search:user:% 등과 겹치지 않는다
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
      ('analyze.user_per_hour',  'user:%:h:' || v_hour, 'max_subject'),
      ('analyze.user_per_day',   'user:%:d:' || v_day, 'max_subject'),
      ('analyze.anon_global_per_day', 'anon-global:d:' || v_day, 'global'),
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

revoke all on function public.admin_list_settings() from public, anon;
grant execute on function public.admin_list_settings() to authenticated;
