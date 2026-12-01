-- 장소 편집 (계약 docs/api-contract.md "장소 편집 — places 함수")
-- 사용자가 My Page에서 장소를 직접 추가·수정한다. 추가·수정은 add_place·update_place(security definer, 입력 검증)로만,
-- 삭제는 기존 RLS 정책(본인 행 삭제)으로 앱이 직접 한다. places 함수(Edge Function)는 사용자 토큰으로 RPC를 부른다.
-- 오류 구분: 게시물·장소가 없거나 남의 것 = errcode P0002 + message 'NOT_FOUND', 게시물당 20개 초과 = message 'LIMIT_EXCEEDED',
-- 입력 형식·길이 = 22023 (places 함수가 먼저 같은 상한으로 막으므로 여기 걸리면 버그).

-- 1. 컬럼 ----------------------------------------------------------------------
-- 기존 행(AI 추출)은 origin 'ai', updated_at은 이 마이그레이션 시각으로 채워진다.
alter table public.places
  add column origin text not null default 'ai' check (origin in ('ai', 'user')),
  add column updated_at timestamptz not null default now();

-- 2. 장소 입력 검증 (save_analysis의 장소 검증과 같은 상한 + 좌표) --------------------------
-- p_place: { place_name, address?, category?, recommended_menu?, mood?, lat?, lng? }. 지도 링크는 서버가 만들어 따로 넘긴다.
create or replace function public.validate_place_input(p_place jsonb, p_naver_map_url text, p_kakao_map_url text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_menu jsonb;
  v_lat_type text;
  v_lng_type text;
begin
  -- 길이는 char_length(문자 수 = 코드 포인트, places 함수 charLength와 같은 기준), 앞뒤 공백을 뺀(btrim) 값으로 잰다.
  -- place_name은 공백만이면 거부 (btrim 뒤 1자 이상)
  if p_place is null or jsonb_typeof(p_place) <> 'object'
     or char_length(btrim(coalesce(p_place ->> 'place_name', ''))) not between 1 and 200
     or char_length(btrim(coalesce(p_place ->> 'address', ''))) > 300
     or char_length(btrim(coalesce(p_place ->> 'category', ''))) > 50
     or char_length(btrim(coalesce(p_place ->> 'mood', ''))) > 100
     or char_length(coalesce(p_naver_map_url, '')) > 2048
     or char_length(coalesce(p_kakao_map_url, '')) > 2048
     or coalesce(p_naver_map_url, '') !~ '^https://map\.naver\.com/'
     or coalesce(p_kakao_map_url, '') !~ '^https://map\.kakao\.com/' then
    raise exception 'place_input: 장소 필드 형식·길이' using errcode = '22023';
  end if;
  -- 문자열 필드는 문자열 또는 null만 (숫자·객체가 ->> 로 문자열이 되어 저장되지 않게)
  if coalesce(jsonb_typeof(p_place -> 'place_name'), 'null') <> 'string'
     or coalesce(jsonb_typeof(p_place -> 'address'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(p_place -> 'category'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(p_place -> 'mood'), 'null') not in ('string', 'null') then
    raise exception 'place_input: 문자열 필드 형식' using errcode = '22023';
  end if;

  v_menu := coalesce(nullif(p_place -> 'recommended_menu', 'null'::jsonb), '[]'::jsonb);
  if jsonb_typeof(v_menu) <> 'array' or jsonb_array_length(v_menu) > 20
     or exists (select 1 from jsonb_array_elements(v_menu) m where jsonb_typeof(m) <> 'string' or char_length(btrim(m #>> '{}')) > 100) then
    raise exception 'place_input: recommended_menu 형식·길이' using errcode = '22023';
  end if;

  -- 좌표: 둘 다 숫자이거나 둘 다 없음(null). 범위도 확인한다 (places 테이블 check는 null 짝만 본다)
  v_lat_type := coalesce(jsonb_typeof(p_place -> 'lat'), 'null');
  v_lng_type := coalesce(jsonb_typeof(p_place -> 'lng'), 'null');
  if v_lat_type not in ('number', 'null') or v_lng_type not in ('number', 'null') or v_lat_type <> v_lng_type then
    raise exception 'place_input: lat·lng는 둘 다 숫자이거나 둘 다 없어야 함' using errcode = '22023';
  end if;
  if v_lat_type = 'number'
     and ((p_place ->> 'lat')::double precision not between -90 and 90
          or (p_place ->> 'lng')::double precision not between -180 and 180) then
    raise exception 'place_input: 좌표 범위' using errcode = '22023';
  end if;
end;
$$;

-- 내부용: API 역할에는 실행 권한을 주지 않는다 (add_place·update_place가 소유자 권한으로 부른다)
revoke all on function public.validate_place_input(jsonb, text, text) from public, anon, authenticated;

-- 3. 장소 추가 -------------------------------------------------------------------
-- 소유자는 auth.uid(). 게시물 행을 잠가 동시 추가 때 개수·position 경합을 막는다. position = 그 게시물의 최댓값 + 1 (없으면 0).
create or replace function public.add_place(
  p_post_id uuid,
  p_place jsonb,
  p_naver_map_url text,
  p_kakao_map_url text
) returns public.places
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_post uuid;
  v_count integer;
  v_max integer;
  v_row public.places;
begin
  if v_uid is null then
    raise exception 'add_place: 로그인 필요' using errcode = '42501';
  end if;
  perform public.validate_place_input(p_place, p_naver_map_url, p_kakao_map_url);

  select p.id into v_post from public.posts p where p.id = p_post_id and p.user_id = v_uid for update;
  if v_post is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  select count(*), max(pl.position) into v_count, v_max from public.places pl where pl.post_id = v_post;
  if v_count >= 20 or coalesce(v_max, -1) >= 32767 then
    raise exception 'LIMIT_EXCEEDED' using errcode = 'P0001';
  end if;

  insert into public.places (
    post_id, user_id, position, place_name, address, category, recommended_menu, mood, lat, lng,
    naver_map_url, kakao_map_url, origin, updated_at
  ) values (
    v_post,
    v_uid,
    (coalesce(v_max, -1) + 1)::smallint,
    p_place ->> 'place_name',
    p_place ->> 'address',
    p_place ->> 'category',
    coalesce(nullif(p_place -> 'recommended_menu', 'null'::jsonb), '[]'::jsonb),
    p_place ->> 'mood',
    (p_place ->> 'lat')::double precision,
    (p_place ->> 'lng')::double precision,
    p_naver_map_url,
    p_kakao_map_url,
    'user',
    now()
  )
  returning * into v_row;

  return v_row;
end;
$$;

-- 4. 장소 수정 (보낸 필드로 통째로 바꾼다: 빠진 선택 필드는 null·빈 배열, 좌표가 없으면 지운다) -----------
create or replace function public.update_place(
  p_place_id uuid,
  p_place jsonb,
  p_naver_map_url text,
  p_kakao_map_url text
) returns public.places
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.places;
begin
  if v_uid is null then
    raise exception 'update_place: 로그인 필요' using errcode = '42501';
  end if;
  perform public.validate_place_input(p_place, p_naver_map_url, p_kakao_map_url);

  update public.places pl
     set place_name = p_place ->> 'place_name',
         address = p_place ->> 'address',
         category = p_place ->> 'category',
         recommended_menu = coalesce(nullif(p_place -> 'recommended_menu', 'null'::jsonb), '[]'::jsonb),
         mood = p_place ->> 'mood',
         lat = (p_place ->> 'lat')::double precision,
         lng = (p_place ->> 'lng')::double precision,
         naver_map_url = p_naver_map_url,
         kakao_map_url = p_kakao_map_url,
         origin = 'user',
         updated_at = now()
   where pl.id = p_place_id
     and pl.user_id = v_uid
  returning pl.* into v_row;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

-- 5. 권한 ------------------------------------------------------------------------
-- 이 프로젝트는 새 함수에 API 역할 기본 권한을 기대하지 않는다 → PUBLIC 기본 실행 권한을 회수하고 authenticated에만 준다.
-- 테이블 권한은 그대로(authenticated: select·delete). 새 컬럼은 테이블 단위 select 권한에 포함된다. insert·update는 위 함수로만.
revoke all on function public.add_place(uuid, jsonb, text, text) from public, anon;
revoke all on function public.update_place(uuid, jsonb, text, text) from public, anon;
grant execute on function public.add_place(uuid, jsonb, text, text) to authenticated;
grant execute on function public.update_place(uuid, jsonb, text, text) to authenticated;

-- 6. analyze_events.places_count 상한 0~10 → 0~20 -------------------------------------
-- 편집으로 게시물당 최대 20곳이 되고, analyze 저장분 응답(X-Analyze-Cache: saved)은 저장된 장소를 최대 20개까지 돌려준다.
-- 20261202090000_admin.sql의 컬럼 check는 이름을 주지 않아 Postgres 기본 이름 analyze_events_places_count_check다.
alter table public.analyze_events drop constraint if exists analyze_events_places_count_check;
alter table public.analyze_events
  add constraint analyze_events_places_count_check check (places_count between 0 and 20);
