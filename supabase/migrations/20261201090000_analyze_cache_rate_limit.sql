-- analyze 보호: 결과 캐시 + 호출 제한 (로그인 없이 되는 범위)
-- Edge Function(analyze)만 service_role로 접근한다. anon/authenticated는 테이블·함수 모두 막는다 (RLS 켜고 정책 없음 + 권한 회수).
-- 코드: supabase/functions/_shared/guard.ts, store.ts

-- 1. 결과 캐시 ---------------------------------------------------------------
-- key: "youtube:<videoId>" / "instagram:<shortcode>" / "tiktok:<videoId>" / ID 없는 단축·공유 링크는 "<platform>:url:<정규화 URL>"
-- version: 모델·형식 버전 (guard.ts CACHE_VERSION). 다르면 읽지 않고 다음 분석 때 덮어쓴다.
-- payload: { caption, thumbnailUrl, places[] } — 지도 링크 붙이기 전 장소 목록 (지도 링크·result는 응답 때 다시 만든다)
create table if not exists public.analyze_cache (
  key         text primary key,
  platform    text not null check (platform in ('youtube', 'tiktok', 'instagram')),
  version     text not null,
  payload     jsonb not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);

create index if not exists analyze_cache_expires_at_idx on public.analyze_cache (expires_at);

-- upsert 때 created_at을 새로 고친다 (PostgREST merge-duplicates는 보낸 컬럼만 갱신)
create or replace function public.analyze_cache_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists analyze_cache_touch on public.analyze_cache;
create trigger analyze_cache_touch
  before update on public.analyze_cache
  for each row execute function public.analyze_cache_touch();

-- 2. 호출 제한 카운터 ---------------------------------------------------------
-- key: "global:d:<KST 날짜>" / "ip:<IP 해시>:d:<KST 날짜>" / "ip:<IP 해시>:h:<KST 날짜T시>" — 창이 키에 들어 있어 창마다 새 행
-- IP 원문은 저장하지 않는다 (SHA-256 해시 앞 32자, IPv6는 /64 단위). 행은 expires_at 뒤 정리된다.
create table if not exists public.analyze_rate_limits (
  key         text primary key,
  count       integer not null check (count >= 0),
  expires_at  timestamptz not null
);

create index if not exists analyze_rate_limits_expires_at_idx on public.analyze_rate_limits (expires_at);

-- 3. 카운터 원자적 증가 ---------------------------------------------------------
-- p_keys[i]를 1씩 올린다. 하나라도 p_limits[i]에 이미 닿았으면 아무것도 올리지 않고 그 i(1부터)를 돌려준다. 모두 통과면 0.
create or replace function public.analyze_consume_quota(
  p_keys        text[],
  p_limits      integer[],
  p_ttl_seconds integer[]
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n      integer := coalesce(array_length(p_keys, 1), 0);
  failed integer := 0;
  i      integer;
begin
  if n <> coalesce(array_length(p_limits, 1), 0) or n <> coalesce(array_length(p_ttl_seconds, 1), 0) then
    raise exception 'analyze_consume_quota: 배열 길이가 다릅니다';
  end if;

  -- 가끔 만료 행 정리 (pg_cron 없이). 요청 50번에 한 번꼴
  if random() < 0.02 then
    delete from public.analyze_rate_limits where expires_at < now();
    delete from public.analyze_cache where expires_at < now();
  end if;

  begin
    for i in 1 .. n loop
      if p_limits[i] is null or p_limits[i] < 1 then
        failed := i;
        raise exception using errcode = 'P0001', message = 'quota exceeded';
      end if;
      insert into public.analyze_rate_limits as r (key, count, expires_at)
      values (p_keys[i], 1, now() + make_interval(secs => p_ttl_seconds[i]))
      on conflict (key) do update
        set count = r.count + 1
        where r.count < p_limits[i];
      if not found then
        failed := i;
        raise exception using errcode = 'P0001', message = 'quota exceeded';
      end if;
    end loop;
  exception
    when sqlstate 'P0001' then
      -- 이 블록 안의 증가분은 모두 롤백된다 (한도에 걸린 요청은 한도를 쓰지 않는다)
      return failed;
  end;

  return 0;
end;
$$;

-- 4. 권한: service_role만 -----------------------------------------------------
alter table public.analyze_cache enable row level security;
alter table public.analyze_rate_limits enable row level security;
-- 정책을 만들지 않는다 → anon/authenticated는 RLS로 행이 보이지 않음. 권한도 회수해 Data API에서 아예 막는다.
revoke all on table public.analyze_cache from anon, authenticated;
revoke all on table public.analyze_rate_limits from anon, authenticated;
grant select, insert, update, delete on table public.analyze_cache to service_role;
grant select, insert, update, delete on table public.analyze_rate_limits to service_role;

revoke all on function public.analyze_consume_quota(text[], integer[], integer[]) from public, anon, authenticated;
grant execute on function public.analyze_consume_quota(text[], integer[], integer[]) to service_role;
revoke all on function public.analyze_cache_touch() from public, anon, authenticated;
