-- 다른 사람의 코스 (3차, 설계 docs/product/course-and-review.md 9절, 계약 docs/api-contract.md "공개 코스")
-- 사용자 결정(2026-12-02): ① 무료는 동네별 3개 미리보기, 프리미엄은 전체 열람·내 코스로 가져오기 (결제 구현 없음, my_plan()으로 판별)
--                       ③ 코스마다 공개 선택(기본 비공개), 작성자는 익명 닉네임 ⑤ 후기는 별점만 공개, 글은 작성자가 고를 때만
-- 원본 테이블 RLS는 그대로 본인만. 공개 코스는 아래 security definer RPC가 익명 필드만 골라 돌려준다.
-- 신고 3건이면 자동으로 숨긴다(hidden_at). 오류: 없음 = P0002 'NOT_FOUND', 입력 = 22023 'BAD_REQUEST',
-- 무료 플랜의 가져오기 = 22023 'PLAN_REQUIRED', 코스 수 상한 = 22023 'LIMIT_EXCEEDED'.

-- 1. 컬럼·테이블 -------------------------------------------------------------------
alter table public.courses
  add column published_at timestamptz,
  add column hidden_at timestamptz;
alter table public.courses
  add constraint courses_published_check check (is_public = (published_at is not null));

alter table public.reviews add column body_public boolean not null default false;

create index courses_public_region_idx on public.courses (region_label, published_at desc) where is_public and hidden_at is null;

create table public.course_reports (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses (id) on delete cascade,
  reporter_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  reason text not null check (reason in ('spam', 'inappropriate', 'privacy', 'other')),
  created_at timestamptz not null default now(),
  unique (course_id, reporter_id)
);
alter table public.course_reports enable row level security;
-- 정책 없음: 신고는 report_course RPC로만 넣고, 조회는 service_role(관리자 도구)만 한다

-- 2. 익명 닉네임 ---------------------------------------------------------------------
-- 회원 id에서 정해지는 "형용사 명사 #0000". 같은 회원은 항상 같은 닉네임, 카카오 닉네임·프로필은 쓰지 않는다.
create or replace function public.anon_nickname(p_user_id uuid)
returns text
language sql
immutable
set search_path = ''
as $$
  select (array['느긋한','부지런한','호기심 많은','조용한','배고픈','산책하는','기록하는','설레는'])[1 + (get_byte(h, 0) % 8)]
      || ' '
      || (array['여행자','미식가','산책가','탐험가','수집가','동네 주민','카페 순례자','길잡이'])[1 + (get_byte(h, 1) % 8)]
      || ' #'
      || lpad((((get_byte(h, 2) << 8) | get_byte(h, 3)) % 10000)::text, 4, '0')
  from (select decode(md5(p_user_id::text), 'hex') as h) x;
$$;

-- 3. 공개 설정 ----------------------------------------------------------------------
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

create or replace function public.set_review_body_public(p_stop_id uuid, p_public boolean)
returns public.reviews
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.reviews;
begin
  if v_uid is null then
    raise exception 'set_review_body_public: 로그인 필요' using errcode = '42501';
  end if;
  if p_public is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.reviews r
     set body_public = p_public, updated_at = now()
   where r.stop_id = p_stop_id and r.user_id = v_uid
  returning r.* into v_row;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

-- 4. 공개 코스 조회 -------------------------------------------------------------------
-- 동네 목록: 공개·숨김 아님 코스가 있는 동네와 코스 수 (무료·프리미엄 같음)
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
   group by c.region_label
   order by count(*) desc, c.region_label
   limit 50;
$$;

-- 한 동네의 공개 코스. 무료 = 최신 3개, 프리미엄 = 최신 50개. locked = 무료라서 못 보는 코스 수.
-- 익명 필드만: 제목·동네·이동수단·총 거리·공개 시각·익명 닉네임·내 코스인지, 칸(장소 이름·카테고리·주소·좌표·지도·거리)과 별점,
-- 후기 글은 작성자가 공개한 것만. 회원 id·날짜·인원·카카오 정보는 돌려주지 않는다.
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
begin
  if v_uid is null then
    raise exception 'public_courses: 로그인 필요' using errcode = '42501';
  end if;
  if p_region is null or char_length(p_region) not between 1 and 60 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  v_limit := case when v_plan = 'premium' then 50 else 3 end;

  select count(*) into v_total
    from public.courses c
   where c.is_public and c.hidden_at is null and c.region_label = p_region;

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
       order by c.published_at desc
       limit v_limit
    ) x;

  return jsonb_build_object(
    'plan', v_plan,
    'total', v_total,
    'locked', greatest(v_total - v_limit, 0),
    'courses', v_items
  );
end;
$$;

-- 5. 내 코스로 가져오기 (프리미엄) --------------------------------------------------------
-- 장소 이름·좌표·지도 링크를 복사한다. 원본 작성자의 장소(place_id)·후기는 가져오지 않는다 (source = suggested).
create or replace function public.copy_public_course(p_course_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_src public.courses;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'copy_public_course: 로그인 필요' using errcode = '42501';
  end if;
  if public.my_plan() <> 'premium' then
    raise exception 'PLAN_REQUIRED' using errcode = '22023';
  end if;
  select * into v_src from public.courses c where c.id = p_course_id and c.is_public and c.hidden_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if (select count(*) from public.courses c where c.user_id = v_uid) >= 200 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  insert into public.courses (user_id, title, region_label, transport, total_distance_m)
  values (v_uid, v_src.title, v_src.region_label, v_src.transport, v_src.total_distance_m)
  returning id into v_id;

  insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, address, category,
                                   lat, lng, naver_map_url, kakao_map_url, leg_distance_m)
  select v_id, v_uid, s.position, s.slot, 'suggested', null, s.place_name, s.address, s.category,
         s.lat, s.lng, s.naver_map_url, s.kakao_map_url, s.leg_distance_m
    from public.course_stops s
   where s.course_id = v_src.id;
  return v_id;
end;
$$;

-- 6. 신고 ---------------------------------------------------------------------------
-- 한 사람이 한 코스에 한 번. 본인 코스는 신고할 수 없다. 서로 다른 3명이 신고하면 숨긴다.
create or replace function public.report_course(p_course_id uuid, p_reason text)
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
    raise exception 'report_course: 로그인 필요' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('spam', 'inappropriate', 'privacy', 'other') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  select c.user_id into v_owner from public.courses c where c.id = p_course_id and c.is_public and c.hidden_at is null;
  if not found or v_owner = v_uid then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into public.course_reports (course_id, reporter_id, reason)
  values (p_course_id, v_uid, p_reason)
  on conflict (course_id, reporter_id) do nothing;
  if (select count(*) from public.course_reports r where r.course_id = p_course_id) >= 3 then
    update public.courses set hidden_at = now() where id = p_course_id and hidden_at is null;
  end if;
  return true;
end;
$$;

-- 7. 권한 ---------------------------------------------------------------------------
revoke all on table public.course_reports from anon, authenticated;
grant select, insert, update, delete on table public.course_reports to service_role;

revoke all on function public.anon_nickname(uuid) from public, anon, authenticated;
revoke all on function public.set_course_public(uuid, boolean) from public, anon;
revoke all on function public.set_review_body_public(uuid, boolean) from public, anon;
revoke all on function public.public_course_regions() from public, anon;
revoke all on function public.public_courses(text) from public, anon;
revoke all on function public.copy_public_course(uuid) from public, anon;
revoke all on function public.report_course(uuid, text) from public, anon;
grant execute on function public.set_course_public(uuid, boolean) to authenticated;
grant execute on function public.set_review_body_public(uuid, boolean) to authenticated;
grant execute on function public.public_course_regions() to authenticated;
grant execute on function public.public_courses(text) to authenticated;
grant execute on function public.copy_public_course(uuid) to authenticated;
grant execute on function public.report_course(uuid, text) to authenticated;
