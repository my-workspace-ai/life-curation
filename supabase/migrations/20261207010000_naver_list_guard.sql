-- 네이버 지도 리스트 가져오기 보호 (설계 docs/product/naver-list-import.md 9절, 계약 docs/api-contract.md "네이버 지도 리스트 가져오기").
-- 1) 관리자 스위치: app_settings 키 naver_list.enabled (0 꺼짐, 1 켜짐, 기본 1). 관리자 "한도" 탭에서 바꾼다.
--    키·범위는 supabase/functions/_shared/settings.ts, app/src/lib/adminSettings.ts 와 같아야 한다 (테스트가 비교).
--    app_setting_specs()·admin_list_settings() 를 다시 정의하는 뒤 마이그레이션은 이 키를 빠뜨리면 안 된다.
-- 2) 자동 차단 표시 행: analyze_cache 에 key 'block:naver_list', platform 'naver_list' 행을 둔다 (block:instagram 과 같은 방식).
--    실패 횟수는 analyze_rate_limits 의 'naver-list:fail:<10분 창>' 카운터로 세고, 회원마다 'naver-list:fail-user:<uid>:<10분 창>'(한도 1)로
--    한 창에 한 번만 센다 (서로 다른 회원 3명이면 차단). 새 테이블은 없다.

-- 1. 설정 키 ----------------------------------------------------------------------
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
    ('places.course_per_day',   30, 1, 500),
    ('naver_list.enabled',       1, 0, 1)
$$;

revoke all on function public.app_setting_specs() from public, anon, authenticated;

-- 키별 현재 값과 지금 창의 사용량. naver_list.enabled 는 한도가 아니라서 사용량 패턴이 어떤 카운터와도 맞지 않는다 (늘 0, 경고 없음)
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
      ('places.course_per_day',  'places-course:user:%:d:' || v_day, 'max_subject'),
      ('naver_list.enabled',     'naver-list:switch:d:' || v_day, 'global')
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

-- 2. 자동 차단 표시 행 ---------------------------------------------------------------
alter table public.analyze_cache drop constraint if exists analyze_cache_platform_check;
alter table public.analyze_cache
  add constraint analyze_cache_platform_check check (platform in ('youtube', 'tiktok', 'instagram', 'naver_list'));
