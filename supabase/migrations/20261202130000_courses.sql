-- 코스 자동 추천 + 장소별 후기 (계약 docs/api-contract.md "코스 저장·후기", 설계 docs/product/course-and-review.md 6절)
-- courses: 코스 1개 / course_stops: 코스의 칸(점심·볼거리·카페·저녁, 최대 4곳) / reviews: 칸 하나의 후기 (칸당 1개)
-- 모든 행은 auth.uid() 소유. RLS로 본인 행만 읽고 지운다. 추가·수정은 아래 security definer RPC로만 한다 (입력 검증 우회 방지).
-- 앱이 supabase-js로 rpc를 직접 부른다 (set_place_visit과 같은 방식). 코스 미리보기는 places 함수 course action이 만든다.
-- 오류 구분: 없음·남의 것 = errcode P0002 + message 'NOT_FOUND', 입력 형식·길이 = 22023 + 'BAD_REQUEST',
--           사용자당 코스 수 상한 = 22023 + 'LIMIT_EXCEEDED'.

-- 1. 테이블 ----------------------------------------------------------------------
create table public.courses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 60),
  region_label text check (region_label is null or char_length(region_label) between 1 and 60),
  course_date date,
  transport text not null check (transport in ('walk', 'transit', 'car')),
  party_size smallint check (party_size is null or party_size between 1 and 20),
  status text not null default 'planned' check (status in ('planned', 'active', 'done')), -- active는 2차(방문 감지)용
  is_public boolean not null default false,                                                -- 3차(다른 사람 코스)용, 지금은 항상 false
  total_distance_m integer not null default 0 check (total_distance_m >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 저장 장소를 참조하되 이름·좌표·지도 링크는 복사해 둔다 (저장 장소를 지워도 지난 코스가 그대로 보이게)
create table public.course_stops (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  position smallint not null check (position between 0 and 9),
  slot text not null check (slot in ('lunch', 'sight', 'cafe', 'dinner')),
  source text not null check (source in ('saved', 'suggested')),
  place_id uuid references public.places (id) on delete set null,
  place_name text not null check (char_length(place_name) between 1 and 200),
  address text check (address is null or char_length(address) <= 300),
  category text check (category is null or char_length(category) <= 50),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  naver_map_url text not null check (naver_map_url ~ '^https://map\.naver\.com/' and char_length(naver_map_url) <= 2048),
  kakao_map_url text not null check (kakao_map_url ~ '^https://map\.kakao\.com/' and char_length(kakao_map_url) <= 2048),
  leg_distance_m integer check (leg_distance_m is null or leg_distance_m >= 0),
  unique (course_id, position)
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  stop_id uuid not null unique references public.course_stops (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  body text check (body is null or char_length(body) between 1 and 500),
  visited_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index courses_user_created_idx on public.courses (user_id, created_at desc);
create index course_stops_course_idx on public.course_stops (course_id, position);
create index course_stops_place_idx on public.course_stops (place_id) where place_id is not null;
create index reviews_user_idx on public.reviews (user_id);

alter table public.courses enable row level security;
alter table public.course_stops enable row level security;
alter table public.reviews enable row level security;

create policy "courses: 본인 행 조회" on public.courses for select to authenticated using (user_id = (select auth.uid()));
create policy "courses: 본인 행 삭제" on public.courses for delete to authenticated using (user_id = (select auth.uid()));
create policy "course_stops: 본인 행 조회" on public.course_stops for select to authenticated using (user_id = (select auth.uid()));
create policy "reviews: 본인 행 조회" on public.reviews for select to authenticated using (user_id = (select auth.uid()));
create policy "reviews: 본인 행 삭제" on public.reviews for delete to authenticated using (user_id = (select auth.uid()));

-- 2. 코스 저장 -------------------------------------------------------------------
-- p_stops: [{ slot, source, place_id, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, leg_distance_m }] (1~4개, 코스 순서)
-- place_id가 본인 장소가 아니거나 없으면 null로 저장한다 (남의 장소를 참조하지 못하게). 총 거리는 leg_distance_m 합.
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
  v_uid uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_region text := nullif(btrim(coalesce(p_region_label, '')), '');
  v_id uuid;
  v_stop jsonb;
  v_pos smallint := 0;
  v_place uuid;
  v_total integer := 0;
  v_leg integer;
  v_slots text[] := '{}';
begin
  if v_uid is null then
    raise exception 'save_course: 로그인 필요' using errcode = '42501';
  end if;
  if char_length(v_title) not between 1 and 60
     or (v_region is not null and char_length(v_region) > 60)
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
       or jsonb_typeof(v_stop -> 'lat') <> 'number' or jsonb_typeof(v_stop -> 'lng') <> 'number'
       or (v_stop -> 'leg_distance_m' is not null and jsonb_typeof(v_stop -> 'leg_distance_m') not in ('number', 'null')) then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
    v_slots := v_slots || (v_stop ->> 'slot');

    v_place := null;
    if (v_stop ->> 'place_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select pl.id into v_place from public.places pl where pl.id = (v_stop ->> 'place_id')::uuid and pl.user_id = v_uid;
    end if;
    v_leg := case when jsonb_typeof(v_stop -> 'leg_distance_m') = 'number' then round((v_stop ->> 'leg_distance_m')::numeric)::integer end;
    v_total := v_total + coalesce(v_leg, 0);

    -- 길이·URL·좌표 범위는 테이블 check 제약이 검사한다 (위반 시 23514 → 앱은 BAD_REQUEST로 다룬다)
    insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, address, category,
                                     lat, lng, naver_map_url, kakao_map_url, leg_distance_m)
    values (v_id, v_uid, v_pos, v_stop ->> 'slot', v_stop ->> 'source', v_place,
            btrim(coalesce(v_stop ->> 'place_name', '')),
            nullif(btrim(coalesce(v_stop ->> 'address', '')), ''),
            nullif(btrim(coalesce(v_stop ->> 'category', '')), ''),
            (v_stop ->> 'lat')::double precision, (v_stop ->> 'lng')::double precision,
            coalesce(v_stop ->> 'naver_map_url', ''), coalesce(v_stop ->> 'kakao_map_url', ''), v_leg);
    v_pos := v_pos + 1;
  end loop;

  update public.courses set total_distance_m = v_total where id = v_id;
  return v_id;
end;
$$;

-- 3. 코스 상태 -------------------------------------------------------------------
-- 지금은 planned ↔ done만 연다 (active는 2차 방문 감지에서 연다)
create or replace function public.set_course_status(p_course_id uuid, p_status text)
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
    raise exception 'set_course_status: 로그인 필요' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('planned', 'done') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.courses c
     set status = p_status, updated_at = now()
   where c.id = p_course_id and c.user_id = v_uid
  returning c.* into v_row;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

-- 4. 후기 저장·수정 ---------------------------------------------------------------
-- 칸 하나에 후기 하나 (있으면 고친다). 글은 앞뒤 공백을 지우고 비면 null, 500자 이하.
-- 칸이 저장 장소를 가리키면 places.visited_at을 함께 채운다 (기존 값 유지, 한 줄 기록 visit_note는 건드리지 않음).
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
     set rating = excluded.rating, body = excluded.body, updated_at = now()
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

-- 5. 권한 ------------------------------------------------------------------------
-- 이 프로젝트는 새 테이블·함수에 API 역할 기본 권한을 기대하지 않는다 → 직접 적는다.
-- 테이블: authenticated에 select·delete만 (course_stops는 코스와 함께 cascade로 지우므로 select만). 추가·수정은 RPC로만.
revoke all on table public.courses, public.course_stops, public.reviews from anon, authenticated;
grant select, delete on table public.courses to authenticated;
grant select on table public.course_stops to authenticated;
grant select, delete on table public.reviews to authenticated;

revoke all on function public.save_course(text, text, date, text, smallint, jsonb) from public, anon;
revoke all on function public.set_course_status(uuid, text) from public, anon;
revoke all on function public.save_stop_review(uuid, smallint, text) from public, anon;
grant execute on function public.save_course(text, text, date, text, smallint, jsonb) to authenticated;
grant execute on function public.set_course_status(uuid, text) to authenticated;
grant execute on function public.save_stop_review(uuid, smallint, text) to authenticated;
