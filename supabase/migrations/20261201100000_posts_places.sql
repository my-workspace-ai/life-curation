-- 저장 + My Page (디벨롭 4단계)
-- posts: 공유한 게시물 1건 = 1행 / places: 게시물에서 찾은 장소들 (0개 이상)
-- 모든 행은 auth.uid() 소유. RLS로 본인 행만 읽고/쓰고/지운다. 서버(analyze)도 사용자 토큰으로 호출해 RLS를 그대로 받는다.

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source_url text not null,                       -- 정규화된 URL (api-contract sourceUrl)
  source_platform text not null check (source_platform in ('youtube', 'tiktok', 'instagram')),
  caption text not null,
  thumbnail_path text,                            -- storage 'thumbnails' 버킷 안 경로 ({user_id}/{uuid}.{ext}). 없으면 null
  created_at timestamptz not null default now(),
  unique (user_id, source_url)                    -- 같은 게시물 중복 저장 방지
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

create policy "posts: 본인 행 조회" on public.posts for select to authenticated using (user_id = (select auth.uid()));
create policy "posts: 본인 행 추가" on public.posts for insert to authenticated with check (user_id = (select auth.uid()));
create policy "posts: 본인 행 삭제" on public.posts for delete to authenticated using (user_id = (select auth.uid()));

create policy "places: 본인 행 조회" on public.places for select to authenticated using (user_id = (select auth.uid()));
create policy "places: 본인 게시물에만 추가" on public.places for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.posts p where p.id = post_id and p.user_id = (select auth.uid()))
  );
create policy "places: 본인 행 삭제" on public.places for delete to authenticated using (user_id = (select auth.uid()));

-- analyze가 분석 결과를 한 번에 저장 (게시물 + 장소들, 한 트랜잭션).
-- 같은 source_url이 이미 있으면 새로 넣지 않고 기존 게시물 id를 돌려준다 (existing = true).
-- security invoker: 호출한 사용자의 RLS가 그대로 적용된다.
create or replace function public.save_analysis(
  p_source_url text,
  p_platform text,
  p_caption text,
  p_thumbnail_path text,
  p_places jsonb
) returns table (post_id uuid, existing boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'save_analysis: 로그인 필요' using errcode = '42501';
  end if;
  if jsonb_typeof(coalesce(p_places, '[]'::jsonb)) <> 'array' then
    raise exception 'save_analysis: p_places는 배열이어야 함' using errcode = '22023';
  end if;

  insert into public.posts (user_id, source_url, source_platform, caption, thumbnail_path)
  values (v_uid, p_source_url, p_platform, p_caption, p_thumbnail_path)
  on conflict (user_id, source_url) do nothing
  returning id into v_id;

  if v_id is null then
    select p.id into v_id from public.posts p where p.user_id = v_uid and p.source_url = p_source_url;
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

revoke all on function public.save_analysis(text, text, text, text, jsonb) from public, anon;
grant execute on function public.save_analysis(text, text, text, text, jsonb) to authenticated;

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
