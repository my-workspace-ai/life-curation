-- 저장 + My Page (디벨롭 4단계)
-- posts: 공유한 게시물 1건 = 1행 / places: 게시물에서 찾은 장소들 (0개 이상)
-- 모든 행은 auth.uid() 소유. RLS로 본인 행만 읽고 지운다. 추가는 save_analysis(security definer, 입력 검증)로만.
-- 서버(analyze)도 사용자 토큰으로 호출한다 (service_role 미사용).

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  post_key text not null,                         -- 같은 게시물 판별 키 = analyze 캐시 키 (_shared/guard.ts cacheKey, 예: youtube:VIDEOID)
  source_url text not null,                       -- 표시용 정규화 URL (api-contract sourceUrl). 같은 게시물도 공유 경로마다 다를 수 있다
  source_platform text not null check (source_platform in ('youtube', 'tiktok', 'instagram')),
  caption text not null,
  thumbnail_path text,                            -- storage 'thumbnails' 버킷 안 경로 ({user_id}/{uuid}.{ext}). 복사 실패면 null
  thumbnail_source_url text,                      -- 원본 CDN 썸네일 URL (복사 실패 시 대체용. Instagram·TikTok은 만료될 수 있음)
  created_at timestamptz not null default now(),
  unique (user_id, post_key)                      -- 같은 게시물 중복 저장 방지 (shorts/ID 와 youtu.be/ID 도 같은 키)
);

create table public.places (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  position smallint not null,                     -- 게시물 안 순서 (0부터)
  place_name text not null,
  address text,
  category text,
  recommended_menu jsonb not null default '[]'::jsonb,
  mood text,
  lat double precision,
  lng double precision,
  naver_map_url text not null,
  kakao_map_url text not null,
  is_public boolean not null default false,       -- 공유·추천 기능용 (지금은 항상 false)
  created_at timestamptz not null default now(),
  check ((lat is null) = (lng is null))
);

create index posts_user_created_idx on public.posts (user_id, created_at desc);
create index places_post_idx on public.places (post_id, position);
create index places_user_created_idx on public.places (user_id, created_at desc);

alter table public.posts enable row level security;
alter table public.places enable row level security;

-- 사용자는 본인 행 조회·삭제만. 추가는 save_analysis(security definer)로만 한다 (입력 검증·용량 제한을 우회하지 못하게)
create policy "posts: 본인 행 조회" on public.posts for select to authenticated using (user_id = (select auth.uid()));
create policy "posts: 본인 행 삭제" on public.posts for delete to authenticated using (user_id = (select auth.uid()));
create policy "places: 본인 행 조회" on public.places for select to authenticated using (user_id = (select auth.uid()));
create policy "places: 본인 행 삭제" on public.places for delete to authenticated using (user_id = (select auth.uid()));

-- analyze가 분석 결과를 한 번에 저장 (게시물 + 장소들, 한 트랜잭션).
-- 같은 post_key가 이미 있으면 새로 넣지 않고 기존 게시물 id를 돌려준다 (existing = true).
-- security definer: 직접 INSERT 권한 없이 이 함수로만 저장. 소유자는 항상 auth.uid(), 입력 길이·개수를 여기서 검증한다.
-- 상한은 백엔드(_shared/posts.ts SAVE_LIMITS)와 같게 유지한다. 백엔드가 먼저 잘라 보내므로 여기서 막히면 버그다.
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
    post_id, user_id, position, place_name, address, category, recommended_menu, mood, lat, lng, naver_map_url, kakao_map_url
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
    t.p ->> 'kakao_map_url'
  from jsonb_array_elements(coalesce(p_places, '[]'::jsonb)) with ordinality as t (p, ord);

  return query select v_id, false;
end;
$$;

revoke all on function public.save_analysis(text, text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.save_analysis(text, text, text, text, text, text, jsonb) to authenticated;

-- 썸네일 버킷: 공개 읽기(경로에 추측 불가능한 uuid), 쓰기·삭제는 본인 폴더({user_id}/...)만
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('thumbnails', 'thumbnails', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "thumbnails: 본인 폴더 업로드" on storage.objects for insert to authenticated
  with check (bucket_id = 'thumbnails' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "thumbnails: 본인 폴더 조회" on storage.objects for select to authenticated
  using (bucket_id = 'thumbnails' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "thumbnails: 본인 폴더 삭제" on storage.objects for delete to authenticated
  using (bucket_id = 'thumbnails' and (storage.foldername(name))[1] = (select auth.uid())::text);
