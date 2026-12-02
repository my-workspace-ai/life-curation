-- 장소 마감일 (계약 docs/api-contract.md "마감일", 제품 규칙 docs/product/forgotten-revive.md 5절)
-- analyze가 캡션에서 찾은 끝 날짜(팝업·기간 한정·시즌 메뉴)를 places에 함께 저장한다.
-- 테이블 권한은 바뀌지 않는다: 새 컬럼은 기존 grant(authenticated select·delete)를 그대로 따른다.
-- 반영 순서: 이 마이그레이션 → analyze 함수 배포 (함수의 저장분 조회가 새 컬럼을 select 한다).

-- 1. 컬럼 ----------------------------------------------------------------------
-- ends_on null = 마감 없음(대부분). ends_reason은 ends_on이 있을 때만 채운다.
alter table public.places
  add column ends_on date,
  add column ends_reason text;

alter table public.places
  add constraint places_ends_reason_check
    check (ends_reason is null or ends_reason in ('popup', 'limited', 'seasonal')),
  add constraint places_ends_reason_requires_ends_on_check
    check (ends_reason is null or ends_on is not null);

-- 마감 임박 장소 조회(리마인드)용: 안 간 장소 중 마감이 있는 것만
create index places_user_ends_on_idx on public.places (user_id, ends_on)
  where ends_on is not null and visited_at is null;

-- 2. 날짜 문자열 검증 ----------------------------------------------------------------
-- 'YYYY-MM-DD' 형식이고 실제 있는 날짜면 true (2026-02-30 같은 값은 캐스팅 오류 대신 false)
create or replace function public.is_valid_ends_on(p text) returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p is null or p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return false;
  end if;
  return to_char(p::date, 'YYYY-MM-DD') = p;
exception when others then
  return false;
end;
$$;

revoke all on function public.is_valid_ends_on(text) from public, anon, authenticated;

-- 3. save_analysis: 장소 jsonb의 ends_on·ends_reason 검증·저장 ----------------------------
-- 시그니처는 그대로(구버전 함수 배포본이 보내는 요청도 그대로 받는다). 두 필드가 없으면 null로 저장한다.
create or replace function public.save_analysis(
  p_post_key text,
  p_source_url text,
  p_platform text,
  p_caption text,
  p_thumbnail_path text,
  p_thumbnail_source_url text,
  p_places jsonb
) returns table (post_id uuid, existing boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_place jsonb;
  v_menu jsonb;
  v_ends_on jsonb;
  v_ends_reason jsonb;
  v_clean jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'save_analysis: 로그인 필요' using errcode = '42501';
  end if;

  -- 게시물 필드
  if p_post_key is null or length(p_post_key) not between 1 and 600 then
    raise exception 'save_analysis: post_key 길이' using errcode = '22023';
  end if;
  if p_source_url is null or length(p_source_url) > 2048 or p_source_url !~ '^https://' then
    raise exception 'save_analysis: source_url' using errcode = '22023';
  end if;
  if p_caption is null or length(p_caption) > 6000 then
    raise exception 'save_analysis: caption 길이' using errcode = '22023';
  end if;
  -- 업로드 경로는 본인 폴더의 {uuid}.{jpg|png|webp} 만
  if p_thumbnail_path is not null
     and p_thumbnail_path !~ ('^' || v_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$') then
    raise exception 'save_analysis: thumbnail_path는 본인 폴더여야 함' using errcode = '42501';
  end if;
  if p_thumbnail_source_url is not null and (length(p_thumbnail_source_url) > 2048 or p_thumbnail_source_url !~ '^https://') then
    raise exception 'save_analysis: thumbnail_source_url' using errcode = '22023';
  end if;

  -- 장소 배열
  if jsonb_typeof(coalesce(p_places, '[]'::jsonb)) <> 'array' then
    raise exception 'save_analysis: p_places는 배열이어야 함' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_places, '[]'::jsonb)) > 10 then
    raise exception 'save_analysis: 장소는 최대 10개' using errcode = '22023';
  end if;
  for v_place in select * from jsonb_array_elements(coalesce(p_places, '[]'::jsonb)) loop
    if jsonb_typeof(v_place) <> 'object'
       or length(coalesce(v_place ->> 'place_name', '')) not between 1 and 200
       or length(coalesce(v_place ->> 'address', '')) > 300
       or length(coalesce(v_place ->> 'category', '')) > 50
       or length(coalesce(v_place ->> 'mood', '')) > 100
       or length(coalesce(v_place ->> 'naver_map_url', '')) > 2048
       or length(coalesce(v_place ->> 'kakao_map_url', '')) > 2048
       or coalesce(v_place ->> 'naver_map_url', '') !~ '^https://map\.naver\.com/'
       or coalesce(v_place ->> 'kakao_map_url', '') !~ '^https://map\.kakao\.com/' then
      raise exception 'save_analysis: 장소 필드 형식·길이' using errcode = '22023';
    end if;
    v_menu := coalesce(v_place -> 'recommended_menu', '[]'::jsonb);
    if jsonb_typeof(v_menu) <> 'array' or jsonb_array_length(v_menu) > 20
       or exists (select 1 from jsonb_array_elements(v_menu) m where jsonb_typeof(m) <> 'string' or length(m #>> '{}') > 100) then
      raise exception 'save_analysis: recommended_menu 형식·길이' using errcode = '22023';
    end if;
    -- 마감일: 실제 있는 날짜 'YYYY-MM-DD'만, 이유는 ends_on이 있을 때만 popup·limited·seasonal 중 하나.
    -- 부가 정보라 형식이 틀려도 저장 전체를 막지 않고 그 필드만 null로 둔다
    v_ends_on := coalesce(v_place -> 'ends_on', 'null'::jsonb);
    v_ends_reason := coalesce(v_place -> 'ends_reason', 'null'::jsonb);
    if jsonb_typeof(v_ends_on) <> 'null'
       and (jsonb_typeof(v_ends_on) <> 'string' or not public.is_valid_ends_on(v_ends_on #>> '{}')) then
      v_ends_on := 'null'::jsonb;
    end if;
    if jsonb_typeof(v_ends_reason) <> 'null'
       and (jsonb_typeof(v_ends_on) = 'null' or jsonb_typeof(v_ends_reason) <> 'string'
            or (v_ends_reason #>> '{}') not in ('popup', 'limited', 'seasonal')) then
      v_ends_reason := 'null'::jsonb;
    end if;
    v_clean := v_clean || jsonb_build_array(
      v_place || jsonb_build_object('ends_on', v_ends_on, 'ends_reason', v_ends_reason)
    );
  end loop;

  insert into public.posts (user_id, post_key, source_url, source_platform, caption, thumbnail_path, thumbnail_source_url)
  values (v_uid, p_post_key, p_source_url, p_platform, p_caption, p_thumbnail_path, p_thumbnail_source_url)
  on conflict (user_id, post_key) do nothing
  returning id into v_id;

  if v_id is null then
    select p.id into v_id from public.posts p where p.user_id = v_uid and p.post_key = p_post_key;
    return query select v_id, true;
    return;
  end if;

  insert into public.places (
    post_id, user_id, position, place_name, address, category, recommended_menu, mood, lat, lng, naver_map_url, kakao_map_url,
    ends_on, ends_reason
  )
  select
    v_id,
    v_uid,
    (t.ord - 1)::smallint,
    t.p ->> 'place_name',
    t.p ->> 'address',
    t.p ->> 'category',
    coalesce(t.p -> 'recommended_menu', '[]'::jsonb),
    t.p ->> 'mood',
    (t.p ->> 'lat')::double precision,
    (t.p ->> 'lng')::double precision,
    t.p ->> 'naver_map_url',
    t.p ->> 'kakao_map_url',
    (t.p ->> 'ends_on')::date,
    t.p ->> 'ends_reason'
  from jsonb_array_elements(v_clean) with ordinality as t (p, ord);

  return query select v_id, false;
end;
$$;

revoke all on function public.save_analysis(text, text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.save_analysis(text, text, text, text, text, text, jsonb) to authenticated;
