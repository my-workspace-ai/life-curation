-- 공개 코스 관리(App Store 가이드라인 1.2 UGC)와 코스 입력 검증 보강 (계약 docs/api-contract.md "공개 코스 관리")
-- 1. 이 작성자 숨기기: 회원이 공개 코스의 작성자를 숨기면 그 작성자의 공개 코스가 그 회원에게 보이지 않는다.
--    앱에는 작성자 id를 주지 않으므로 코스 id로 요청하고, 서버가 작성자를 찾아 저장한다.
-- 2. 이용 규칙 동의: 코스를 처음 공개하기 전에 동의를 받고 시각을 남긴다. 동의 없이 공개하면 22023 'TERMS_REQUIRED'.
-- 3. 신고 관리: 최고 관리자가 신고 받은 코스를 보고 숨기거나 복구한다 (is_super_admin() 검사 RPC).
--    복구하면 moderated_at을 남기고, 그 뒤에 들어온 신고만 자동 숨김(3건)에 센다.
-- 4. save_course 입력 검증 보강(거리·좌표·길이·제어문자 → 22023), save_stop_review는 글이 바뀌면 글 공개를 끈다.
-- 5. 코스 취향 문장의 Claude 토큰(analyze_events outcome 'course_taste')을 비용에는 넣고 analyze 요청 수에서는 뺀다.
-- 이미 적용된 마이그레이션은 고치지 않고 여기서 함수를 create or replace 한다.

-- 1. 컬럼·테이블 -------------------------------------------------------------------
alter table public.courses add column moderated_at timestamptz;
alter table public.user_profiles add column course_terms_accepted_at timestamptz;

create table public.course_author_blocks (
  user_id uuid not null references auth.users (id) on delete cascade,
  blocked_user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, blocked_user_id),
  check (user_id <> blocked_user_id)
);
alter table public.course_author_blocks enable row level security;
-- 정책 없음: 숨기기·해제는 아래 RPC로만, 작성자 id를 앱에 돌려주지 않는다
revoke all on table public.course_author_blocks from anon, authenticated;
grant select, insert, update, delete on table public.course_author_blocks to service_role;

create index course_reports_course_idx on public.course_reports (course_id, created_at desc);

-- 2. 이 작성자 숨기기 ------------------------------------------------------------------
-- 공개 중인 코스(숨김 여부 무관)의 작성자를 숨긴다. 본인 코스·없는 코스·비공개 코스는 NOT_FOUND.
create or replace function public.block_course_author(p_course_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
begin
  if v_uid is null then
    raise exception 'block_course_author: 로그인 필요' using errcode = '42501';
  end if;
  select c.user_id into v_owner from public.courses c where c.id = p_course_id and c.is_public;
  if not found or v_owner = v_uid then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if (select count(*) from public.course_author_blocks b where b.user_id = v_uid) >= 500 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  insert into public.course_author_blocks (user_id, blocked_user_id)
  values (v_uid, v_owner)
  on conflict do nothing;
  return true;
end;
$$;

-- 숨긴 작성자를 모두 다시 보이게 한다. 반환 = 해제한 수
create or replace function public.clear_course_author_blocks()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'clear_course_author_blocks: 로그인 필요' using errcode = '42501';
  end if;
  delete from public.course_author_blocks b where b.user_id = v_uid;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- 3. 이용 규칙 동의 ---------------------------------------------------------------------
-- 처음 동의한 시각을 남긴다 (다시 불러도 처음 시각 유지). 반환 = 동의 시각
create or replace function public.accept_course_terms()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_at timestamptz;
begin
  if v_uid is null then
    raise exception 'accept_course_terms: 로그인 필요' using errcode = '42501';
  end if;
  insert into public.user_profiles (user_id) values (v_uid) on conflict on constraint user_profiles_pkey do nothing;
  update public.user_profiles p
     set course_terms_accepted_at = coalesce(p.course_terms_accepted_at, now())
   where p.user_id = v_uid
  returning p.course_terms_accepted_at into v_at;
  return v_at;
end;
$$;

-- 내 동의 시각 (없으면 null)
create or replace function public.course_terms_accepted_at()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select p.course_terms_accepted_at from public.user_profiles p where p.user_id = auth.uid();
$$;

-- 공개 설정: 공개로 바꿀 때 이용 규칙 동의가 없으면 22023 'TERMS_REQUIRED'
create or replace function public.set_course_public(p_course_id uuid, p_public boolean)
returns public.courses
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.courses;
begin
  if v_uid is null then
    raise exception 'set_course_public: 로그인 필요' using errcode = '42501';
  end if;
  if p_public is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if p_public and not exists (
    select 1 from public.user_profiles p where p.user_id = v_uid and p.course_terms_accepted_at is not null
  ) then
    raise exception 'TERMS_REQUIRED' using errcode = '22023';
  end if;
  update public.courses c
     set is_public = p_public,
         published_at = case when p_public then coalesce(c.published_at, now()) else null end,
         updated_at = now()
   where c.id = p_course_id and c.user_id = v_uid
  returning c.* into v_row;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

-- 4. 공개 코스 조회: 숨긴 작성자 제외 -------------------------------------------------------
create or replace function public.public_course_regions()
returns table (region text, course_count integer)
language sql
stable
security definer
set search_path = ''
as $$
  select c.region_label, count(*)::integer
    from public.courses c
   where c.is_public and c.hidden_at is null and c.region_label is not null and auth.uid() is not null
     and not exists (select 1 from public.course_author_blocks b where b.user_id = auth.uid() and b.blocked_user_id = c.user_id)
   group by c.region_label
   order by count(*) desc, c.region_label
   limit 50;
$$;

-- 응답에 blocked_authors(내가 숨긴 작성자 수)를 더한다. 나머지 모양은 20261202150000과 같다.
create or replace function public.public_courses(p_region text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_plan text := public.my_plan();
  v_limit integer;
  v_total integer;
  v_items jsonb;
  v_blocked integer;
begin
  if v_uid is null then
    raise exception 'public_courses: 로그인 필요' using errcode = '42501';
  end if;
  if p_region is null or char_length(p_region) not between 1 and 60 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  v_limit := case when v_plan = 'premium' then 50 else 3 end;

  select count(*) into v_blocked from public.course_author_blocks b where b.user_id = v_uid;

  select count(*) into v_total
    from public.courses c
   where c.is_public and c.hidden_at is null and c.region_label = p_region
     and not exists (select 1 from public.course_author_blocks b where b.user_id = v_uid and b.blocked_user_id = c.user_id);

  select coalesce(jsonb_agg(item order by published_at desc), '[]'::jsonb) into v_items
    from (
      select c.published_at,
             jsonb_build_object(
               'id', c.id,
               'title', c.title,
               'region', c.region_label,
               'transport', c.transport,
               'total_distance_m', c.total_distance_m,
               'published_at', c.published_at,
               'nickname', public.anon_nickname(c.user_id),
               'mine', c.user_id = v_uid,
               'stops', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'slot', s.slot, 'place_name', s.place_name, 'category', s.category, 'address', s.address,
                          'lat', s.lat, 'lng', s.lng, 'naver_map_url', s.naver_map_url, 'kakao_map_url', s.kakao_map_url,
                          'leg_distance_m', s.leg_distance_m, 'source', s.source,
                          'rating', r.rating,
                          'review_body', case when r.body_public then r.body end
                        ) order by s.position), '[]'::jsonb)
                   from public.course_stops s
                   left join public.reviews r on r.stop_id = s.id
                  where s.course_id = c.id
               )
             ) as item
        from public.courses c
       where c.is_public and c.hidden_at is null and c.region_label = p_region
         and not exists (select 1 from public.course_author_blocks b where b.user_id = v_uid and b.blocked_user_id = c.user_id)
       order by c.published_at desc
       limit v_limit
    ) x;

  return jsonb_build_object(
    'plan', v_plan,
    'total', v_total,
    'locked', greatest(v_total - v_limit, 0),
    'blocked_authors', v_blocked,
    'courses', v_items
  );
end;
$$;

-- 5. 신고: 관리자가 복구한 뒤(moderated_at 이후)에 들어온 신고만 센다 --------------------------------
create or replace function public.report_course(p_course_id uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_since timestamptz;
begin
  if v_uid is null then
    raise exception 'report_course: 로그인 필요' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('spam', 'inappropriate', 'privacy', 'other') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  select c.user_id, c.moderated_at into v_owner, v_since
    from public.courses c where c.id = p_course_id and c.is_public and c.hidden_at is null;
  if not found or v_owner = v_uid then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  -- 복구 뒤 다시 신고하면 새 신고로 센다 (한 사람 한 행은 유지)
  insert into public.course_reports (course_id, reporter_id, reason)
  values (p_course_id, v_uid, p_reason)
  on conflict (course_id, reporter_id) do update
     set reason = excluded.reason, created_at = now()
   where public.course_reports.created_at <= coalesce(v_since, '-infinity'::timestamptz);
  if (select count(*) from public.course_reports r
       where r.course_id = p_course_id and r.created_at > coalesce(v_since, '-infinity'::timestamptz)) >= 3 then
    update public.courses set hidden_at = now() where id = p_course_id and hidden_at is null;
  end if;
  return true;
end;
$$;

-- 6. 관리자: 신고 목록·숨기기/복구 ------------------------------------------------------------
-- 신고가 1건 이상인 코스. 최근 신고 순, 최대 200개. 작성자는 익명 닉네임만.
create or replace function public.admin_list_course_reports(p_limit integer default 100)
returns table (
  course_id uuid,
  title text,
  region text,
  nickname text,
  is_public boolean,
  hidden_at timestamptz,
  moderated_at timestamptz,
  report_count bigint,
  open_report_count bigint,
  reasons text[],
  last_reported_at timestamptz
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
    c.id,
    c.title,
    c.region_label,
    public.anon_nickname(c.user_id),
    c.is_public,
    c.hidden_at,
    c.moderated_at,
    count(r.id),
    count(r.id) filter (where r.created_at > coalesce(c.moderated_at, '-infinity'::timestamptz)),
    array_agg(distinct r.reason order by r.reason),
    max(r.created_at)
  from public.courses c
  join public.course_reports r on r.course_id = c.id
  group by c.id
  order by (c.hidden_at is not null) desc, max(r.created_at) desc
  limit greatest(1, least(coalesce(p_limit, 100), 200));
end;
$$;

-- 숨기기(p_hidden = true) / 복구(false). 어느 쪽이든 moderated_at = now() → 그 전 신고는 자동 숨김에 다시 세지 않는다.
create or replace function public.admin_set_course_hidden(p_course_id uuid, p_hidden boolean)
returns table (course_id uuid, hidden_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_hidden is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  return query
  update public.courses c
     set hidden_at = case when p_hidden then coalesce(c.hidden_at, now()) else null end,
         moderated_at = now()
   where c.id = p_course_id
  returning c.id, c.hidden_at;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
end;
$$;

-- 7. 코스 저장 입력 검증 보강 ---------------------------------------------------------------
-- 20261202130000의 save_course와 같은 동작에 아래를 더한다 (모두 22023 'BAD_REQUEST'):
-- 제목·동네·장소 이름·주소·카테고리는 후기 글과 같은 공백 집합(탭·줄바꿈·NBSP·전각 공백·BOM)으로 앞뒤를 지우고, 제어문자가 있으면 거부.
-- 좌표 범위(위도 -90~90, 경도 -180~180), 구간 거리 0~1,000km, 이름 1~200자·주소 300자·카테고리 50자, 지도 URL 접두사·2048자.
-- 예전에는 길이·URL·좌표를 테이블 check 제약(23514)에 맡겼는데, 이제 함수에서 먼저 22023으로 막는다.
create or replace function public.save_course(
  p_title text,
  p_region_label text,
  p_course_date date,
  p_transport text,
  p_party_size smallint,
  p_stops jsonb
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_ws constant text := E' \t\n\r\x0B\f 　﻿';
  c_ctrl constant text := E'[\\x01-\\x1F\\x7F]';
  v_uid uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''), c_ws);
  v_region text := nullif(btrim(coalesce(p_region_label, ''), c_ws), '');
  v_id uuid;
  v_stop jsonb;
  v_pos smallint := 0;
  v_place uuid;
  v_total integer := 0;
  v_leg integer;
  v_lat double precision;
  v_lng double precision;
  v_name text;
  v_address text;
  v_category text;
  v_naver text;
  v_kakao text;
  v_slots text[] := '{}';
begin
  if v_uid is null then
    raise exception 'save_course: 로그인 필요' using errcode = '42501';
  end if;
  if char_length(v_title) not between 1 and 60 or v_title ~ c_ctrl
     or (v_region is not null and (char_length(v_region) > 60 or v_region ~ c_ctrl))
     or p_transport is null or p_transport not in ('walk', 'transit', 'car')
     or (p_party_size is not null and p_party_size not between 1 and 20)
     or jsonb_typeof(coalesce(p_stops, 'null'::jsonb)) <> 'array'
     or jsonb_array_length(p_stops) not between 1 and 4 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if (select count(*) from public.courses c where c.user_id = v_uid) >= 200 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  insert into public.courses (user_id, title, region_label, course_date, transport, party_size)
  values (v_uid, v_title, v_region, p_course_date, p_transport, p_party_size)
  returning id into v_id;

  for v_stop in select * from jsonb_array_elements(p_stops) loop
    if jsonb_typeof(v_stop) <> 'object'
       or coalesce(v_stop ->> 'slot', '') not in ('lunch', 'sight', 'cafe', 'dinner')
       or (v_stop ->> 'slot') = any (v_slots)
       or coalesce(v_stop ->> 'source', '') not in ('saved', 'suggested')
       or jsonb_typeof(v_stop -> 'lat') is distinct from 'number' or jsonb_typeof(v_stop -> 'lng') is distinct from 'number'
       or (v_stop -> 'leg_distance_m' is not null and jsonb_typeof(v_stop -> 'leg_distance_m') not in ('number', 'null'))
       or (v_stop -> 'place_name' is not null and jsonb_typeof(v_stop -> 'place_name') <> 'string')
       or (v_stop -> 'address' is not null and jsonb_typeof(v_stop -> 'address') not in ('string', 'null'))
       or (v_stop -> 'category' is not null and jsonb_typeof(v_stop -> 'category') not in ('string', 'null')) then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
    v_slots := v_slots || (v_stop ->> 'slot');

    v_lat := (v_stop ->> 'lat')::double precision;
    v_lng := (v_stop ->> 'lng')::double precision;
    v_leg := case when jsonb_typeof(v_stop -> 'leg_distance_m') = 'number'
                  and (v_stop ->> 'leg_distance_m')::numeric between 0 and 1000000
                  then round((v_stop ->> 'leg_distance_m')::numeric)::integer end;
    v_name := btrim(coalesce(v_stop ->> 'place_name', ''), c_ws);
    v_address := nullif(btrim(coalesce(v_stop ->> 'address', ''), c_ws), '');
    v_category := nullif(btrim(coalesce(v_stop ->> 'category', ''), c_ws), '');
    v_naver := coalesce(v_stop ->> 'naver_map_url', '');
    v_kakao := coalesce(v_stop ->> 'kakao_map_url', '');

    if v_lat not between -90 and 90 or v_lng not between -180 and 180
       or (jsonb_typeof(v_stop -> 'leg_distance_m') = 'number' and v_leg is null)
       or char_length(v_name) not between 1 and 200 or v_name ~ c_ctrl
       or (v_address is not null and (char_length(v_address) > 300 or v_address ~ c_ctrl))
       or (v_category is not null and (char_length(v_category) > 50 or v_category ~ c_ctrl))
       or v_naver !~ '^https://map\.naver\.com/' or char_length(v_naver) > 2048 or v_naver ~ c_ctrl
       or v_kakao !~ '^https://map\.kakao\.com/' or char_length(v_kakao) > 2048 or v_kakao ~ c_ctrl then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;

    v_place := null;
    if (v_stop ->> 'place_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select pl.id into v_place from public.places pl where pl.id = (v_stop ->> 'place_id')::uuid and pl.user_id = v_uid;
    end if;
    v_total := v_total + coalesce(v_leg, 0);

    insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, address, category,
                                     lat, lng, naver_map_url, kakao_map_url, leg_distance_m)
    values (v_id, v_uid, v_pos, v_stop ->> 'slot', v_stop ->> 'source', v_place,
            v_name, v_address, v_category, v_lat, v_lng, v_naver, v_kakao, v_leg);
    v_pos := v_pos + 1;
  end loop;

  update public.courses set total_distance_m = v_total where id = v_id;
  return v_id;
end;
$$;

-- 8. 후기 저장: 글이 바뀌면 글 공개(body_public)를 끈다 ------------------------------------------
-- 공개한 뒤 글을 고쳐 다른 내용을 몰래 노출하지 못하게, 바뀐 글은 작성자가 다시 공개를 켜야 보인다. 별점만 바꾸면 그대로.
create or replace function public.save_stop_review(p_stop_id uuid, p_rating smallint, p_body text)
returns public.reviews
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_body text;
  v_place uuid;
  v_row public.reviews;
begin
  if v_uid is null then
    raise exception 'save_stop_review: 로그인 필요' using errcode = '42501';
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  v_body := nullif(btrim(p_body, E' \t\n\r\x0B\f 　﻿'), '');
  if char_length(v_body) > 500 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;

  select s.place_id into v_place from public.course_stops s where s.id = p_stop_id and s.user_id = v_uid;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into public.reviews (stop_id, user_id, rating, body)
  values (p_stop_id, v_uid, p_rating, v_body)
  on conflict (stop_id) do update
     set rating = excluded.rating,
         body = excluded.body,
         body_public = case when public.reviews.body is distinct from excluded.body then false else public.reviews.body_public end,
         updated_at = now()
   where public.reviews.user_id = v_uid
  returning * into v_row;
  if v_row.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_place is not null then
    update public.places pl
       set visited_at = coalesce(pl.visited_at, now()), updated_at = now()
     where pl.id = v_place and pl.user_id = v_uid and pl.visited_at is null;
  end if;
  return v_row;
end;
$$;

-- 9. 관리자 사용량: 코스 취향 문장 기록(outcome 'course_taste')은 analyze 요청 수에서 빼고 토큰만 비용에 센다 ----------
-- places 함수가 취향 문장 Claude 호출 1번마다 analyze_events에 한 행(platform null, cache off)을 남긴다.
-- 20261202090000의 세 함수와 같은 모양이고, 요청·새 분석·실패 수에서 course_taste 행을 뺀다.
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
    (select count(*) from public.analyze_events e
      where (e.created_at at time zone 'Asia/Seoul')::date = v_today and e.outcome <> 'course_taste'),
    (select r.count from public.analyze_rate_limits r where r.key = 'global:d:' || to_char(v_today, 'YYYY-MM-DD'));
end;
$$;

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
    select (e.created_at at time zone 'Asia/Seoul')::date as d, e.*, (e.outcome = 'course_taste') as taste
    from public.analyze_events e
    where e.created_at >= ((v_today - (v_days - 1))::timestamp at time zone 'Asia/Seoul')
  )
  select
    days.d,
    count(ev.id) filter (where not ev.taste),
    count(ev.id) filter (where not ev.taste and ev.cache in ('miss', 'off') and ev.outcome <> 'RATE_LIMITED'),
    count(ev.id) filter (where ev.cache in ('hit', 'saved')),
    count(ev.id) filter (where not ev.taste and ev.outcome not in ('ok', 'RATE_LIMITED')),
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
    (select count(*) from public.analyze_events e where e.created_at >= v_from and e.outcome <> 'course_taste'),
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

-- 10. 권한 --------------------------------------------------------------------------
revoke all on function public.block_course_author(uuid) from public, anon;
revoke all on function public.clear_course_author_blocks() from public, anon;
revoke all on function public.accept_course_terms() from public, anon;
revoke all on function public.course_terms_accepted_at() from public, anon;
revoke all on function public.admin_list_course_reports(integer) from public, anon;
revoke all on function public.admin_set_course_hidden(uuid, boolean) from public, anon;
grant execute on function public.block_course_author(uuid) to authenticated;
grant execute on function public.clear_course_author_blocks() to authenticated;
grant execute on function public.accept_course_terms() to authenticated;
grant execute on function public.course_terms_accepted_at() to authenticated;
grant execute on function public.admin_list_course_reports(integer) to authenticated;
grant execute on function public.admin_set_course_hidden(uuid, boolean) to authenticated;

-- create or replace는 기존 권한을 유지하지만, 다시 적어 둔다
revoke all on function public.set_course_public(uuid, boolean) from public, anon;
revoke all on function public.public_course_regions() from public, anon;
revoke all on function public.public_courses(text) from public, anon;
revoke all on function public.report_course(uuid, text) from public, anon;
revoke all on function public.save_course(text, text, date, text, smallint, jsonb) from public, anon;
revoke all on function public.save_stop_review(uuid, smallint, text) from public, anon;
grant execute on function public.set_course_public(uuid, boolean) to authenticated;
grant execute on function public.public_course_regions() to authenticated;
grant execute on function public.public_courses(text) to authenticated;
grant execute on function public.report_course(uuid, text) to authenticated;
grant execute on function public.save_course(text, text, date, text, smallint, jsonb) to authenticated;
grant execute on function public.save_stop_review(uuid, smallint, text) to authenticated;
