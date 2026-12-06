-- 네이버 지도 리스트 가져오기 (계약 docs/api-contract.md "네이버 지도 리스트 가져오기"·"DB (가져오기)", 설계 docs/product/naver-list-import.md)
-- 1. 리스트 하나 = 게시물 하나(source_platform 'naver_list', post_key 'naver_list:{공유 ID}'). 장소는 origin 'naver', naver_place_id = 네이버 sid.
-- 2. 저장은 import_naver_list(security definer)로만 한다. 직접 INSERT 정책·권한은 만들지 않는다 (posts·places 권한은 20261201110000 그대로).
-- 3. 서랍 예정일은 기존 places_schedule_drawer 트리거가 행마다 정한다 (하루 5곳 분산, 300곳이면 60일에 나뉜다).
-- 4. 친구 겹침: 일반 저장과 같이 "서버가 읽은 값"이라는 증거(friend_place_evidence)가 있는 장소만 비교한다.
--    증거는 places 함수가 네이버에서 읽은 값으로 service_role 전용 naver_list_evidence를 불러 남긴다. 회원이 import_naver_list를 직접 불러
--    꾸며 낸 장소는 증거가 없어 비교에 들어가지 않는다. 친구 함수의 origin 조건은 'ai'에 'naver'를 더한다 (아래 5절).
--    즉시 비교(friend_compare_saves(…, false))에서는 가져온 장소를 빼고 저녁 작업에서만 비교한다.
-- 오류: 입력 형식·길이 = 22023, 비로그인 = 42501, naver_list 게시물 50개 = NLLIM. places 함수가 먼저 같은 상한으로 거르므로 22023이 나오면 버그다.

-- 1. 값 범위 ------------------------------------------------------------------------
alter table public.posts drop constraint if exists posts_source_platform_check;
alter table public.posts add constraint posts_source_platform_check
  check (source_platform in ('youtube', 'tiktok', 'instagram', 'friend', 'naver_list'));
-- naver_list 게시물의 키는 공유 ID 형식만, 그 접두사는 naver_list 게시물만 쓴다 (save_analysis로 키를 먼저 차지하지 못하게)
alter table public.posts add constraint posts_naver_list_key_check
  check ((source_platform = 'naver_list') = (post_key like 'naver\_list:%')
         and (source_platform <> 'naver_list' or post_key ~ '^naver_list:[0-9a-f]{32}$'));

alter table public.places drop constraint if exists places_origin_check;
alter table public.places add constraint places_origin_check check (origin in ('ai', 'user', 'naver'));

-- 네이버 장소 ID. 다시 가져올 때와 다른 리스트에 같은 곳이 있을 때 중복을 막는다. 직접 수정(update_place)해도 남는다
alter table public.places add column naver_place_id text check (naver_place_id is null or naver_place_id ~ '^[0-9]{1,20}$');
create unique index places_user_naver_place_key on public.places (user_id, naver_place_id) where naver_place_id is not null;
-- 이름 + 100m 중복 판정에서 회원의 장소를 위도로 좁힌다
create index places_user_lat_idx on public.places (user_id, lat) where lat is not null;

-- posts·places 테이블 권한은 바꾸지 않는다: authenticated는 select·delete(본인 행, RLS), service_role은 전부.
-- 새 열 naver_place_id도 테이블 단위 select 권한으로 읽힌다.

-- 2. 가져오기 --------------------------------------------------------------------------
-- 저장 값 정리: 줄바꿈·탭은 띄어쓰기로, 그 밖의 제어 문자(C0·C1)와 보이지 않는 글자(U+200B~U+200F, U+202A~U+202E, U+2060~U+206F, BOM)는 지우고 앞뒤 공백을 뺀다.
-- places 함수의 cleanText(_shared/naverList.ts)와 같은 글자를 지운다. 짝 없는 서로게이트는 Postgres 문자열에 들어올 수 없어 함수가 지운다.
create or replace function public.naver_list_clean(p text) returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(p, '[\t\n\r\v\f]', ' ', 'g'),
                              '[\x01-\x1f\x7f-\x9f​-‏‪-‮⁠-⁯﻿]', '', 'g'))
$$;
revoke all on function public.naver_list_clean(text) from public, anon, authenticated;

-- p_places 원소: { sid, place_name, address?, category?, lat, lng, kakao_map_url }. 네이버 지도 링크는 sid로 여기서 만든다.
-- 순서대로 판정한다: 입력 안의 같은 sid → 이미 저장(같은 naver_place_id, 또는 이름 키가 같고 100m 안. 이번에 넣은 곳 포함) → 게시물 500곳 상한.
-- 게시물은 처음 저장할 곳이 생길 때 만든다. 새 게시물에 저장한 곳이 없으면 게시물을 남기지 않고 post_id는 null이다.
-- 회원당 naver_list 게시물은 50개까지다. 새 게시물을 만들어야 하는데 50개면 SQLSTATE 'NLLIM'(message LIMIT_EXCEEDED)로 실패한다.
-- 이미 있는 게시물에 덧붙이는 것은 이 상한과 관계없다.
-- 같은 회원의 가져오기는 한 번에 하나씩 처리한다 (같은 리스트를 동시에 두 번 가져와도 행이 겹치지 않는다).
-- 잠금 순서: 회원 가져오기 잠금 → 게시물 행 → (삽입 트리거의) drawer_lock. add_place도 게시물 행 → drawer_lock 순서라 교착하지 않는다.
create or replace function public.import_naver_list(p_share_id text, p_name text, p_source_url text, p_places jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_key text;
  v_caption text;
  v_post uuid;
  v_created boolean := false;
  v_count integer := 0;
  v_next integer := 0;
  v_place jsonb;
  v_sid text;
  v_name text;
  v_addr text;
  v_cat text;
  v_lat double precision;
  v_lng double precision;
  v_namekey text;
  v_seen text[] := '{}';
  v_added integer := 0;
  v_already integer := 0;
  v_truncated integer := 0;
begin
  if v_uid is null then
    raise exception 'import_naver_list: 로그인 필요' using errcode = '42501';
  end if;
  if p_share_id is null or p_share_id !~ '^[0-9a-f]{32}$' then
    raise exception 'import_naver_list: share_id 형식' using errcode = '22023';
  end if;
  if p_source_url is distinct from 'https://map.naver.com/p/favorite/myPlace/folder/' || p_share_id then
    raise exception 'import_naver_list: source_url' using errcode = '22023';
  end if;
  v_caption := public.naver_list_clean(p_name);
  if v_caption is null or char_length(v_caption) not between 1 and 100 then
    raise exception 'import_naver_list: 리스트 이름 길이' using errcode = '22023';
  end if;
  if p_places is null or jsonb_typeof(p_places) <> 'array' or jsonb_array_length(p_places) > 300 then
    raise exception 'import_naver_list: 장소는 최대 300개 배열' using errcode = '22023';
  end if;

  -- 전부 검증한 뒤 저장한다 (하나라도 틀리면 아무것도 저장하지 않는다). 길이는 정리한 값으로 잰다
  for v_place in select * from jsonb_array_elements(p_places) loop
    if jsonb_typeof(v_place) <> 'object'
       or coalesce(jsonb_typeof(v_place -> 'sid'), 'null') <> 'string'
       or coalesce(jsonb_typeof(v_place -> 'place_name'), 'null') <> 'string'
       or coalesce(jsonb_typeof(v_place -> 'address'), 'null') not in ('string', 'null')
       or coalesce(jsonb_typeof(v_place -> 'category'), 'null') not in ('string', 'null')
       or coalesce(jsonb_typeof(v_place -> 'lat'), 'null') <> 'number'
       or coalesce(jsonb_typeof(v_place -> 'lng'), 'null') <> 'number'
       or coalesce(jsonb_typeof(v_place -> 'kakao_map_url'), 'null') <> 'string' then
      raise exception 'import_naver_list: 장소 필드 형식' using errcode = '22023';
    end if;
    if (v_place ->> 'sid') !~ '^[0-9]{1,20}$'
       or char_length(public.naver_list_clean(v_place ->> 'place_name')) not between 1 and 200
       or char_length(coalesce(public.naver_list_clean(v_place ->> 'address'), '')) > 300
       or char_length(coalesce(public.naver_list_clean(v_place ->> 'category'), '')) > 50
       or (v_place ->> 'lat')::double precision not between 32.9 and 38.7
       or (v_place ->> 'lng')::double precision not between 124.5 and 132
       or char_length(v_place ->> 'kakao_map_url') > 2048
       or (v_place ->> 'kakao_map_url') !~ '^https://map\.kakao\.com/' then
      raise exception 'import_naver_list: 장소 필드 값·길이' using errcode = '22023';
    end if;
  end loop;

  perform pg_advisory_xact_lock(hashtextextended('naver-import:' || v_uid::text, 0));

  v_key := 'naver_list:' || p_share_id;
  select p.id into v_post from public.posts p where p.user_id = v_uid and p.post_key = v_key for update;
  if v_post is not null then
    select count(*), coalesce(max(pl.position), -1) + 1 into v_count, v_next from public.places pl where pl.post_id = v_post;
  end if;

  for v_place in select * from jsonb_array_elements(p_places) loop
    v_sid := v_place ->> 'sid';
    if v_sid = any (v_seen) then
      v_already := v_already + 1;
      continue;
    end if;
    v_seen := v_seen || v_sid;
    v_name := public.naver_list_clean(v_place ->> 'place_name');
    v_addr := nullif(coalesce(public.naver_list_clean(v_place ->> 'address'), ''), '');
    v_cat := nullif(coalesce(public.naver_list_clean(v_place ->> 'category'), ''), '');
    v_lat := (v_place ->> 'lat')::double precision;
    v_lng := (v_place ->> 'lng')::double precision;
    v_namekey := public.friend_name_key(v_name);

    -- 위도 0.001도 ≈ 111m, 경도 0.0013도 ≥ 113m (위도 38.7도) → 100m 판정의 사각형
    if exists (select 1 from public.places pl where pl.user_id = v_uid and pl.naver_place_id = v_sid)
       or (v_namekey <> '' and exists (
             select 1 from public.places pl
              where pl.user_id = v_uid
                and pl.lat between v_lat - 0.001 and v_lat + 0.001
                and pl.lng between v_lng - 0.0013 and v_lng + 0.0013
                and public.friend_distance_m(pl.lat, pl.lng, v_lat, v_lng) <= 100
                and public.friend_name_key(pl.place_name) = v_namekey)) then
      v_already := v_already + 1;
      continue;
    end if;

    if v_count >= 500 or v_next > 32767 then
      v_truncated := v_truncated + 1;
      continue;
    end if;

    -- 처음 저장할 곳이 생길 때 게시물을 만든다
    if v_post is null then
      if (select count(*) from public.posts p where p.user_id = v_uid and p.source_platform = 'naver_list') >= 50 then
        raise exception 'LIMIT_EXCEEDED' using errcode = 'NLLIM', detail = 'import_naver_list: naver_list 게시물 50개';
      end if;
      insert into public.posts (user_id, post_key, source_url, source_platform, caption)
      values (v_uid, v_key, p_source_url, 'naver_list', v_caption)
      returning id into v_post;
      v_created := true;
    end if;

    insert into public.places (
      post_id, user_id, position, place_name, address, category, recommended_menu, mood, lat, lng,
      naver_map_url, kakao_map_url, origin, naver_place_id, updated_at
    ) values (
      v_post, v_uid, v_next::smallint, v_name, v_addr, v_cat, '[]'::jsonb, null, v_lat, v_lng,
      'https://map.naver.com/p/entry/place/' || v_sid, v_place ->> 'kakao_map_url', 'naver', v_sid, now()
    )
    on conflict (user_id, naver_place_id) where naver_place_id is not null do nothing;
    if found then
      v_added := v_added + 1;
      v_count := v_count + 1;
      v_next := v_next + 1;
    else
      v_already := v_already + 1;
    end if;
  end loop;

  -- 새로 만든 게시물에 저장한 곳이 없으면(동시에 같은 sid가 들어온 경우) 게시물을 남기지 않는다
  if v_created and v_added = 0 then
    delete from public.posts p where p.id = v_post;
    v_post := null;
  end if;

  return jsonb_build_object('post_id', v_post, 'added', v_added, 'already_saved', v_already, 'truncated', v_truncated);
end;
$$;

revoke all on function public.import_naver_list(text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.import_naver_list(text, text, text, jsonb) to authenticated;

-- 3. 친구 겹침 증거 ----------------------------------------------------------------------
-- places 함수가 네이버에서 읽은 장소(이름·주소·좌표)를 리스트 게시물 키로 기록한다. analyze_cache 트리거와 같은 friend_add_evidence를 쓴다.
-- service_role만 부른다 (회원이 부르면 꾸며 낸 장소로 친구의 저장을 떠볼 수 있다)
create or replace function public.naver_list_evidence(p_share_id text, p_places jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_share_id is null or p_share_id !~ '^[0-9a-f]{32}$'
     or p_places is null or jsonb_typeof(p_places) <> 'array' or jsonb_array_length(p_places) > 300 then
    raise exception 'naver_list_evidence: 입력 형식' using errcode = '22023';
  end if;
  perform public.friend_add_evidence('naver_list:' || p_share_id, jsonb_build_object('places', p_places));
end;
$$;

revoke all on function public.naver_list_evidence(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.naver_list_evidence(text, jsonb) to service_role;

-- 4. 서랍 ------------------------------------------------------------------------------
-- 규칙은 바꾸지 않는다. places_schedule_drawer(before insert, 20261204030000)가 행마다 drawer_lock을 잡고 next_drawer_day로 하루 5곳을 넘지 않는 날을 고른다.
-- import_naver_list는 행을 하나씩 넣으므로 앞서 넣은 행이 다음 행의 날짜 계산에 보인다.
-- next_drawer_day는 결과가 같게 다시 쓴다. 전에는 1,096일마다 그 회원의 장소를 따로 셌다. 통계가 비면 날마다 회원의 장소를 모두 읽어
-- 300곳을 한 번에 넣을 때 6초가 걸렸다 (authenticated 기본 statement_timeout 8초). 이제는 범위 안 예정 행을 한 번만 읽어 날짜별로 센다.
create or replace function public.next_drawer_day(p_user_id uuid, p_from date, p_except uuid[] default '{}')
returns date
language sql
volatile
set search_path = ''
as $$
  select coalesce((
    select d.day
      from (select p_from + i as day from generate_series(0, 1095) i) d
      left join (select pl.drawer_on, count(*) as n
                   from public.places pl
                  where pl.user_id = p_user_id and pl.drawer_on between p_from and p_from + 1095 and pl.id <> all (p_except)
                  group by pl.drawer_on) c on c.drawer_on = d.day
     where coalesce(c.n, 0) < 5
     order by d.day
     limit 1
  ), p_from)
$$;

revoke all on function public.next_drawer_day(uuid, date, uuid[]) from public, anon, authenticated;

-- 5. 친구 겹침 origin 조건 ----------------------------------------------------------------
-- 일반 저장(origin 'ai')과 같은 규칙에 가져온 장소(origin 'naver')를 더한다. 증거 조건(friend_is_analyzed)은 그대로다.
-- 아래 다섯 함수는 원래 정의(20261202220000·20261202230000·20261203140000)를 그대로 옮기고 origin 조건만 바꿨다.
-- 바꾼 곳은 각 함수의 "origin in ('ai', 'naver')"이며 이후 마이그레이션에서 사라지지 않게 tests/db/naver_list.sql이 확인한다.
--   friend_is_analyzed       비교·초대·화면이 함께 쓰는 판정
--   friend_run_batch         주 1회 비교
--   friend_compare_saves     저장할 때의 비교. 즉시 비교(p_job = false)는 'naver'를 빼고 저녁 작업(p_job = true)에서만 넣는다.
--                            300곳을 한꺼번에 가져와도 즉시 안내가 쏟아지거나 시도 수(day_attempts)를 쓰지 않게 한다
--   friend_alert_prepare     저녁 작업 대상 회원
--   friend_invite_place_ok   초대에 보일 수 있는 장소
-- friend_saved_overlaps는 저장 직후의 즉시 안내라 바꾸지 않는다 (pending 판정은 'ai'만). 관리자 지표의 origin 'ai'(AI 추출 장소 수)도 그대로다.
-- CREATE OR REPLACE라 권한·소유자는 그대로이고 설정(search_path, lock_timeout 등)은 원래 정의와 같게 다시 적었다.

create or replace function public.friend_is_analyzed(p public.places) returns boolean language sql stable security definer set search_path = '' as $$
  select p.origin in ('ai', 'naver') and p.lat between -90 and 90 and p.lng between -180 and 180
     and char_length(normalize(p.place_name, NFKC)) <= public.friend_limit('name_length') and exists (
    select 1 from public.posts po
      join public.friend_place_evidence e on e.hash = public.friend_evidence_hash(po.post_key, p.place_name, p.address, p.lat, p.lng)
     where po.id = p.post_id and po.user_id = p.user_id)
$$;

create or replace function public.friend_run_batch(p_pair uuid) returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  v_week constant date := public.friend_week();
  v_now constant timestamptz := public.friend_now();
  v_begun constant timestamptz := clock_timestamp();
  v_cap constant integer := public.friend_limit('candidates');
  p public.friend_pairs;
  v_first boolean;
  v_try integer;              -- 앞서 끝내지 못한 시도의 수
  v_last boolean;             -- 끝내지 못해도 판정을 마친 곳을 연다
  v_end boolean;              -- 끝내지 못해도 끝낸다
  v_cutoff timestamptz;
  v_until timestamptz;
  v_user uuid;
  v_room integer;
  v_scan integer;
  v_n integer;
  v_ok boolean := true;       -- 모두 끝냈다
  v_judged boolean := false;  -- 비교할 쌍의 판정을 모두 마쳤다
  v_pool public.places[];
  v_rest public.places[] := '{}'; -- 아직 비교에 넣지 않은 저장. 다 비교하기 전에 열 때 애매한지 확인한다
  v_ks text[];
  v_bs text[];
  v_near public.places[];
  e public.places;
  x public.places;
  v_ids uuid[] := '{}';       -- 새로 비교에 넣을 장소: id, 회원, 이름 키
  v_users uuid[] := '{}';
  v_k text[] := '{}';
  v_b text[] := '{}';
  v_todo_a uuid[] := '{}';    -- 아직 판정하지 않은 쌍
  v_todo_b uuid[] := '{}';
  v_new_a uuid[] := '{}';     -- 이번에 판정한 쌍
  v_new_b uuid[] := '{}';
  v_same boolean[] := '{}';
  v_same_a uuid[] := '{}';    -- 같은 가게인 쌍 (앞에서 판정한 것 포함)
  v_same_b uuid[] := '{}';
  v_hit_a uuid[] := '{}';     -- 열 수 있는 쌍
  v_hit_b uuid[] := '{}';
  v_amb boolean;
  v_good uuid[] := '{}';
  v_bad uuid[] := '{}';
  v_new uuid[] := '{}';
  v_a public.places;
  v_b_row public.places;
  v_id uuid;
  r record;
  i integer;
begin
  -- 연결마다 동시에 한 번만 계산한다
  if not exists (select 1 from public.friend_pairs f where f.id = p_pair and f.active and (f.last_batch_week is null or f.last_batch_week < v_week))
     or not pg_try_advisory_xact_lock(hashtextextended('friend_batch:' || p_pair::text, 0)) then return v_new; end if;
  select * into p from public.friend_pairs f where f.id = p_pair and f.active and (f.last_batch_week is null or f.last_batch_week < v_week);
  if not found or not public.friend_is_active(p.user_a) or not public.friend_is_active(p.user_b)
     or public.friend_is_paused(p.user_a) or public.friend_is_paused(p.user_b)
     or (p.batch_tried_at <= v_now and p.batch_tried_at > v_now - make_interval(mins => case
           when p.last_batch_week is null and p.batch_tries <= 3 then 1
           else public.friend_limit('batch_gap') * least(greatest(p.batch_tries - case when p.last_batch_week is null then 3 else 0 end, 1), 6) end)) then
    return v_new;
  end if;
  v_first := p.last_batch_week is null;
  v_try := case when v_first or p.batch_try_week = v_week then p.batch_tries else 0 end;
  v_end := case when v_first then v_try + 1 >= public.friend_limit('first_tries') and p.batch_try_week <= v_week - 7 * public.friend_limit('first_weeks')
                else v_try + 1 >= public.friend_limit('batch_tries') end;
  v_last := v_first or v_end;
  v_cutoff := case when v_first then p.requested_at else v_week::timestamp at time zone 'Asia/Seoul' end;

  -- 1. 잠금 없이 계산
  begin
    -- 1-1. 비교에 넣을 장소. 회원마다 0.5초
    foreach v_user in array array[p.user_a, p.user_b] loop
      v_until := v_begun + case when v_user = p.user_a then interval '500 milliseconds' else interval '1 second' end;
      v_room := public.friend_limit(case when v_first then 'first_compare' else 'batch_compare' end)
        - case when v_try = 0 then 0 when v_user = p.user_a then p.batch_used_a else p.batch_used_b end;
      continue when v_room <= 0;
      v_scan := public.friend_limit('batch_scan');
      v_pool := array(
        select pl::public.places from public.friend_pool(v_user) pl
         where pl.created_at < v_cutoff
           -- 저장할 때의 비교가 아직 볼 수 있는 저장은 남겨 둔다 (일요일 저녁 저장을 월요일 조회가 먼저 가져가지 않게)
           and (v_first or pl.created_at <= p.connected_at or pl.created_at <= v_now - make_interval(days => public.friend_limit('save_days')))
           and pl.visited_at is null and (pl.ends_on is null or pl.ends_on >= (now() at time zone 'Asia/Seoul')::date)
           and not exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = pl.id)
         -- 다시 시도할 때는 섞는다 (숨긴 곳이나 같은 가게만 확인하다가 매번 같은 곳에서 멈추지 않게)
         order by case when v_try > 0 then random() end, pl.created_at, pl.id);
      v_rest := v_rest || v_pool;
      v_ks := '{}'; v_bs := '{}';
      foreach e in array v_pool loop
        if cardinality(v_bs) >= 20 and clock_timestamp() > v_until - interval '200 milliseconds' then v_ok := false; exit; end if;
        v_ks := v_ks || public.friend_name_key(e.place_name);
        -- 떼는 지점 표기는 모두 "점"으로 끝난다
        v_bs := v_bs || case when normalize(btrim(e.place_name), NFKC) like '%점%' then public.friend_name_key(public.friend_base_name(e.place_name)) else v_ks[cardinality(v_ks)] end;
      end loop;
      -- 새 이름부터 확인한다 (같은 가게를 여러 번 저장한 행이 앞에 쌓여도 새 이름이 밀리지 않게)
      v_n := 0;
      for r in
        select n.o, n.k, n.b from unnest(v_ks, v_bs) with ordinality n (k, b, o)
         order by exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.user_id = v_user and (c.k = n.k or c.b = n.b)), n.o
      loop
        exit when v_room = 0 or v_scan = 0;
        if v_n >= 2 and clock_timestamp() > v_until then v_ok := false; exit; end if;
        v_n := v_n + 1;
        e := v_pool[r.o];
        continue when public.friend_is_hidden(e);
        v_scan := v_scan - 1;
        -- 이름 키가 같은 주변의 비교한 곳만 판정한다. 같은 가게를 또 저장한 행은 비교한 수에 세지 않는다
        v_near := array(
          select pl::public.places from (
            select c.place_id from public.friend_compared c where c.pair_id = p.id and c.user_id = v_user and (c.k = r.k or c.b = r.b)
            union all
            select n.id from unnest(v_ids, v_users, v_k, v_b) n (id, u, k, b) where n.u = v_user and (n.k = r.k or n.b = r.b)) y
            join public.places pl on pl.id = y.place_id
           where pl.origin in ('ai', 'naver')
             -- case라야 범위를 확인하기 전에 빼지 않는다
             and case when pl.lat between -90 and 90 and pl.lng between -180 and 180 then abs(pl.lat - e.lat) < 0.0008 and abs(pl.lng - e.lng) < 0.0012 else false end
           limit v_cap + 1);
        continue when cardinality(v_near) > v_cap;
        continue when exists (select 1 from unnest(v_near) n where public.friend_same_place(n.place_name, n.address, n.lat, n.lng, e.place_name, e.address, e.lat, e.lng));
        v_ids := v_ids || e.id; v_users := v_users || v_user; v_k := v_k || r.k; v_b := v_b || r.b;
        v_room := v_room - 1;
      end loop;
    end loop;

    -- 1-2. 이름 키가 같고 가까운 쌍 중 아직 판정하지 않은 것만 판정한다. 한 곳에 걸린 쌍이 상한을 넘으면 애매한 것으로 처리한다
    with c as materialized (
           select c.place_id as id, c.user_id, c.k, c.b from public.friend_compared c where c.pair_id = p.id
           union all select n.id, n.u, n.k, n.b from unnest(v_ids, v_users, v_k, v_b) n (id, u, k, b)),
         cp as materialized (
           select c.*, pl.lat, pl.lng from c join public.places pl on pl.id = c.id and pl.user_id = c.user_id
            where pl.origin in ('ai', 'naver') and pl.lat between -90 and 90 and pl.lng between -180 and 180),
         -- 한 회원에게 같은 이름이 너무 많으면 애매하다 (쌍이 수백만으로 늘지 않게)
         many as materialized (select cp.k from cp group by cp.user_id, cp.k having count(*) > v_cap * 10),
         manyb as materialized (select cp.b from cp group by cp.user_id, cp.b having count(*) > v_cap * 10),
         m as materialized (
           select a.id as a_id, o.id as b_id from cp a join cp o on o.k = a.k
            where a.user_id = p.user_a and o.user_id = p.user_b and abs(a.lat - o.lat) < 0.0008 and abs(a.lng - o.lng) < 0.0012
              and not exists (select 1 from many g where g.k = a.k)
           union
           select a.id, o.id from cp a join cp o on o.b = a.b
            where a.user_id = p.user_a and o.user_id = p.user_b and abs(a.lat - o.lat) < 0.0008 and abs(a.lng - o.lng) < 0.0012
              and not exists (select 1 from manyb g where g.b = a.b)),
         n as (select m.*, count(*) over (partition by m.a_id) as na, count(*) over (partition by m.b_id) as nb from m),
         w as (select n.a_id, n.b_id, case when f.pair_id is not null then true else j.same end as same
                 from n
                 left join public.friend_judged j on j.pair_id = p.id and j.place_a = n.a_id and j.place_b = n.b_id
                 left join public.friend_matches f on f.pair_id = p.id and f.place_a = n.a_id and f.place_b = n.b_id
                where n.na <= v_cap and n.nb <= v_cap)
    select coalesce(array_agg(w.a_id order by w.a_id, w.b_id) filter (where w.same is null), '{}'),
           coalesce(array_agg(w.b_id order by w.a_id, w.b_id) filter (where w.same is null), '{}'),
           coalesce(array_agg(w.a_id order by w.a_id, w.b_id) filter (where w.same), '{}'),
           coalesce(array_agg(w.b_id order by w.a_id, w.b_id) filter (where w.same), '{}')
      into v_todo_a, v_todo_b, v_same_a, v_same_b from w;
    v_until := v_begun + interval '1800 milliseconds';
    for i in 1 .. cardinality(v_todo_a) loop
      if i > 20 and clock_timestamp() > v_until then v_ok := false; exit; end if;
      select * into e from public.places pl where pl.id = v_todo_a[i];
      select * into x from public.places pl where pl.id = v_todo_b[i];
      v_same := v_same || coalesce(public.friend_same_place(e.place_name, e.address, e.lat, e.lng, x.place_name, x.address, x.lat, x.lng), false);
      if v_same[i] then v_same_a := v_same_a || e.id; v_same_b := v_same_b || x.id; end if;
    end loop;
    v_judged := v_ok;

    -- 1-3. 열 수 있는 쌍. 판정하지 않은 쌍이 남은 곳은 열지 않는다. 숨겼거나 고친 곳은 빼고 상대의 여러 곳과 맞으면 애매하다
    if v_judged or v_last then
      -- 다 비교하지 못했으면 같은 가게로 판정한 곳 주변의 나머지 저장만 남긴다
      v_rest := case when v_judged then '{}' else array(
        with s as materialized (
          select pl.user_id, pl.lat, pl.lng from public.places pl where pl.id = any (v_same_a || v_same_b) and pl.lat between -90 and 90 and pl.lng between -180 and 180)
        select n::public.places from unnest(v_rest) n
         where exists (select 1 from s where s.user_id <> n.user_id and abs(s.lat - n.lat) < 0.0008 and abs(s.lng - n.lng) < 0.0012)) end;
      v_until := v_begun + interval '2 seconds';
      v_n := 0;
      for r in
        with h as materialized (select h.a_id, h.b_id from unnest(v_same_a, v_same_b) h (a_id, b_id)),
             open as materialized (select m.place_a, m.place_b from public.friend_matches m join public.places oa on oa.id = m.place_a join public.places ob on ob.id = m.place_b where m.pair_id = p.id),
             wait as materialized (select t.a_id, t.b_id from unnest(v_todo_a, v_todo_b) with ordinality t (a_id, b_id, o) where t.o > cardinality(v_same))
        select h.a_id, h.b_id,
               array(select y.b_id from h y where y.a_id = h.a_id and y.b_id <> h.b_id) as other_b,
               array(select y.a_id from h y where y.b_id = h.b_id and y.a_id <> h.a_id) as other_a
          from h join public.places a on a.id = h.a_id join public.places b on b.id = h.b_id
          left join public.friend_judged j on j.pair_id = p.id and j.place_a = h.a_id and j.place_b = h.b_id
         where not exists (select 1 from open o where o.place_a = h.a_id) and not exists (select 1 from open o where o.place_b = h.b_id)
           and not exists (select 1 from wait y where y.a_id = h.a_id) and not exists (select 1 from wait y where y.b_id = h.b_id)
         order by j.seen nulls first, greatest(a.created_at, b.created_at), h.a_id, h.b_id
      loop
        exit when cardinality(v_hit_a) >= public.friend_limit(case when v_first then 'first_reveal' else 'batch_reveal' end) + v_cap;
        if v_n >= 5 and clock_timestamp() > v_until then v_ok := false; exit; end if;
        v_n := v_n + 1;
        foreach v_id in array array[r.a_id, r.b_id] || r.other_a || r.other_b loop
          exit when r.a_id = any (v_bad) or r.b_id = any (v_bad);
          if not v_id = any (v_good) and not v_id = any (v_bad) then
            select * into e from public.places pl where pl.id = v_id;
            if found and public.friend_is_analyzed(e) and not public.friend_is_hidden(e) then v_good := v_good || v_id; else v_bad := v_bad || v_id; end if;
          end if;
        end loop;
        if r.a_id = any (v_good) and r.b_id = any (v_good) and not (r.other_a || r.other_b) && v_good then
          -- 나머지 저장과도 맞으면 애매하다. 확인을 마치지 못하면 열지 않고 다음 시도에 맡긴다
          v_amb := false;
          foreach e in array v_rest loop
            continue when e.id in (r.a_id, r.b_id);
            select * into x from public.places pl where pl.id = case when e.user_id = p.user_a then r.b_id else r.a_id end;
            v_amb := clock_timestamp() > v_until or public.friend_same_place(e.place_name, e.address, e.lat, e.lng, x.place_name, x.address, x.lat, x.lng);
            exit when v_amb;
          end loop;
          continue when v_amb;
          v_hit_a := v_hit_a || r.a_id; v_hit_b := v_hit_b || r.b_id;
        end if;
      end loop;
      -- 열 수 있는 만큼 찾았으면 나머지를 확인하지 못해도 끝낸 것이다
      v_ok := v_ok or (v_judged and cardinality(v_hit_b) >= public.friend_limit(case when v_first then 'first_reveal' else 'batch_reveal' end));
    end if;
  exception when query_canceled or others then
    if sqlstate <> '57014' then raise warning 'friend_run_batch: %', sqlstate; end if;
    v_ok := false;
    -- 판정 도중이면 열지 않는다. 다음 시도에서 이어서 한다
    if not v_judged then v_hit_a := '{}'; v_hit_b := '{}'; end if;
  end;

  -- 2. 기록. 회원 → 연결 순서로 잠근다
  begin
    if (select count(*) from (select 1 from auth.users u where u.id in (p.user_a, p.user_b) order by u.id for key share skip locked) y) < 2 then return v_new; end if;
    select * into p from public.friend_pairs f where f.id = p_pair for update skip locked;
    if not found or not p.active or p.last_batch_week >= v_week
       or not public.friend_is_active(p.user_a) or not public.friend_is_active(p.user_b)
       or public.friend_is_paused(p.user_a) or public.friend_is_paused(p.user_b) then
      return v_new;
    end if;
    perform public.friend_sweep(p.id, 1000);
    if v_try = 0 then p.batch_used_a := 0; p.batch_used_b := 0; end if;
    for i in 1 .. cardinality(v_b) loop
      -- 지우는 중이거나 이미 지운 장소는 건너뛴다
      perform 1 from public.places pl where pl.id = v_ids[i] for key share skip locked;
      continue when not found;
      insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p.id, v_ids[i], v_users[i], v_k[i], v_b[i]) on conflict do nothing;
      if v_users[i] = p.user_a then p.batch_used_a := p.batch_used_a + 1; else p.batch_used_b := p.batch_used_b + 1; end if;
    end loop;
    insert into public.friend_judged (pair_id, place_a, place_b, same)
    select p.id, t.a_id, t.b_id, t.same from unnest(v_todo_a, v_todo_b, v_same) t (a_id, b_id, same)
     where t.same is not null
       and exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = t.a_id)
       and exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = t.b_id)
    on conflict do nothing;
    update public.friend_judged j set seen = v_week
      from (select y.place_a, y.place_b from public.friend_judged y where y.pair_id = p.id and y.same and (y.place_a = any (v_bad) or y.place_b = any (v_bad)) for update skip locked) y
     where j.pair_id = p.id and j.place_a = y.place_a and j.place_b = y.place_b;
    if v_ok or v_last then
      v_room := case when v_first then public.friend_week_room(p.id, true)
                     else least(public.friend_limit('batch_reveal'), public.friend_week_room(p.id)) end;
      for r in
        select h.a_id, h.b_id from unnest(v_hit_a, v_hit_b) h (a_id, b_id)
          join public.places a on a.id = h.a_id join public.places b on b.id = h.b_id
         where not exists (select 1 from public.friend_matches f join public.places fa on fa.id = f.place_a join public.places fb on fb.id = f.place_b
                            where f.pair_id = p.id and (f.place_a = h.a_id or f.place_b = h.b_id))
         order by greatest(a.created_at, b.created_at), h.a_id
      loop
        exit when v_room <= 0;
        select * into v_a from public.places pl where pl.id = r.a_id for key share skip locked;
        continue when not found;
        select * into v_b_row from public.places pl where pl.id = r.b_id for key share skip locked;
        continue when not found;
        -- 계산하는 동안 숨기거나 고친 곳은 열지 않는다
        continue when public.friend_is_hidden(v_a) or public.friend_is_hidden(v_b_row) or not public.friend_is_analyzed(v_a) or not public.friend_is_analyzed(v_b_row);
        v_room := v_room - 1;
        insert into public.friend_matches (pair_id, place_a, place_b, week, shared_at) values (p.id, r.a_id, r.b_id, v_week, public.friend_now());
        perform public.friend_add_reveal(p.id, case when v_first then 'first' else 'batch' end, v_a, v_b_row, null, false, null);
        v_new := v_new || r.a_id || r.b_id;
      end loop;
    end if;
    if v_ok or v_end then
      update public.friend_pairs f set last_batch_week = v_week, batch_try_week = null, batch_tries = 0, batch_tried_at = null, batch_used_a = 0, batch_used_b = 0 where f.id = p.id;
    else
      -- 끝내지 못했다. 다음 시도에서 이어서 한다
      update public.friend_pairs f set batch_try_week = case when v_first then coalesce(f.batch_try_week, v_week) else v_week end, batch_tries = least(v_try + 1, 1000), batch_tried_at = v_now,
             batch_used_a = p.batch_used_a, batch_used_b = p.batch_used_b where f.id = p.id;
    end if;
  exception when query_canceled or others then
    if sqlstate not in ('57014', '55P03') then raise warning 'friend_run_batch: %', sqlstate; end if;
    return '{}';
  end;
  return v_new;
end;
$$;

create or replace function public.friend_compare_saves(p_user uuid, p_job boolean) returns boolean language plpgsql security definer set search_path = '' set lock_timeout = '500ms' as $$
declare
  v_now constant timestamptz := public.friend_now();
  v_today constant date := public.friend_today();
  v_since constant timestamptz := v_now - make_interval(days => public.friend_limit('save_days'));
  v_before constant timestamptz := case when p_job then public.friend_evening_at(v_today) else 'infinity' end;
  v_shared constant timestamptz := case when p_job then public.friend_evening_at(v_today) else public.friend_next_evening() end;
  v_deadline constant timestamptz := clock_timestamp() + interval '2 seconds';
  v_cap constant integer := public.friend_limit('candidates');
  v_ok boolean := true;
  v_tries integer;
  v_raw public.places[];
  v_new public.places[] := '{}';
  v_mine public.places[];
  v_items uuid[];
  v_near public.places[];
  v_hits public.places[];
  v_pairs uuid[] := '{}';     -- 계산 결과: 연결, 내 장소, 친구의 장소(겹치지 않으면 null)
  v_places uuid[] := '{}';
  v_others uuid[] := '{}';
  v_k text[] := '{}';         -- 내 장소와 친구의 장소의 이름 키
  v_b text[] := '{}';
  v_ek text[] := '{}';
  v_eb text[] := '{}';
  v_old boolean[] := '{}';    -- 이미 열린 적이 있다
  v_after bigint[] := '{}';   -- 그때까지의 열린 기록
  v_last bigint;
  v_seen uuid[];
  v_pair uuid;
  v_done boolean := false;    -- 비교할 곳이 있었다
  v_begun constant timestamptz := clock_timestamp();
  v_hit uuid;
  v_row record;
  p public.friend_pairs;
  r public.places;
  v_t public.places;
  e public.places;
  v_other uuid;
  v_used integer;
  v_a public.places;
  v_bb public.places;
  v_instant boolean;
  i integer;
begin
  -- 1. 비교할 저장. 증거가 없거나 이미 비교한 곳뿐이면 아무것도 잠그거나 세지 않는다 (시도는 계산한 뒤에 센다)
  if public.friend_is_paused(p_user) or not public.friend_is_active(p_user) then return true; end if;
  v_raw := array(
    with recent as materialized (
      select pl.* from public.places pl where pl.user_id = p_user and pl.created_at > v_since order by pl.origin = 'naver', pl.created_at desc limit 300)
    select pl::public.places from recent pl
     where pl.origin in ('ai', 'naver') and (p_job or pl.origin = 'ai') and pl.visited_at is null and pl.created_at < v_before and (pl.ends_on is null or pl.ends_on >= v_today)
       and exists (select 1 from public.friend_pairs f where f.active and p_user in (f.user_a, f.user_b) and pl.created_at > f.connected_at
                      and not exists (select 1 from public.friend_compared c where c.pair_id = f.id and c.place_id = pl.id)
                      and not exists (select 1 from public.friend_save_usage u where u.pair_id = f.id and u.user_id = p_user and u.week = public.friend_week() and u.compared >= public.friend_limit('save_compare')))
       and public.friend_is_analyzed(pl::public.places)
     -- 주간 비교 한도는 공유로 저장한 곳에 먼저 쓴다. 가져온 리스트가 한도와 최근 300곳을 먼저 차지하지 않게 한다
     order by pl.origin = 'naver', pl.created_at, pl.position, pl.id limit 60);
  if cardinality(v_raw) = 0 then return true; end if;
  -- 회원마다 동시에 한 번
  if not pg_try_advisory_xact_lock(hashtextextended('friend_compare:' || p_user::text, 0)) then return false; end if;
  if not p_job and (select coalesce(max(u.attempts), 0) from public.friend_compare_attempts u where u.user_id = p_user and u.day = v_today) >= public.friend_limit('day_attempts') then
    return false;
  end if;

  begin
    foreach r in array v_raw loop
      if clock_timestamp() > v_deadline then v_ok := false; exit; end if;
      if not public.friend_is_hidden(r) then v_new := v_new || r; end if;
    end loop;

    -- 2. 잠금 없이 계산
    <<pairs>>
    for p in select f.* from public.friend_pairs f where f.active and p_user in (f.user_a, f.user_b) order by f.id loop
      v_other := case when p.user_a = p_user then p.user_b else p.user_a end;
      continue when not public.friend_is_active(v_other) or public.friend_is_paused(v_other);
      select coalesce(max(u.compared), 0) into v_used from public.friend_save_usage u where u.pair_id = p.id and u.user_id = p_user and u.week = public.friend_week();
      v_items := array(
        select n.id from unnest(v_new) with ordinality as n
         where n.created_at > p.connected_at and not exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = n.id)
         order by n.ordinality limit greatest(0, public.friend_limit('save_compare') - v_used));
      continue when cardinality(v_items) = 0;
      v_done := true;
      select coalesce(max(x.id), 0) into v_last from public.friend_reveals x where x.pair_id = p.id;
      if clock_timestamp() > v_deadline then v_ok := false; exit pairs; end if;
      for v_row in
        with m as materialized (
               select n.id, n.ordinality as o, n.lat, n.lng, n.place_name from unnest(v_new) with ordinality as n where n.id = any (v_items)),
             mk as materialized (select m.*, public.friend_name_key(m.place_name) as k, public.friend_name_key(public.friend_base_name(m.place_name)) as b from m),
             t as materialized (
               select pl::public.places as row, pl.lat, pl.lng, pl.place_name, pl.created_at, pl.id from public.friend_pool(v_other) pl
                where pl.visited_at is null and (pl.ends_on is null or pl.ends_on >= v_today)
                  and exists (select 1 from m where abs(pl.lat - m.lat) < 0.0008 and abs(pl.lng - m.lng) < 0.0012)),
             tk as materialized (select t.*, public.friend_name_key(t.place_name) as k, public.friend_name_key(public.friend_base_name(t.place_name)) as b from t)
        select (select n from unnest(v_new) n where n.id = mk.id) as mine, mk.k, mk.b,
               array(select tk.row from tk where (tk.k = mk.k or tk.b = mk.b) and abs(tk.lat - mk.lat) < 0.0008 and abs(tk.lng - mk.lng) < 0.0012
                      order by tk.created_at, tk.id limit v_cap + 1) as near
          from mk order by mk.o
      loop
        if clock_timestamp() > v_deadline then v_ok := false; exit pairs; end if;
        r := v_row.mine;
        v_near := v_row.near;
        v_hit := null;
        v_hits := '{}';
        if cardinality(v_near) <= v_cap then
          foreach v_t in array v_near loop
            if public.friend_same_place(r.place_name, r.address, r.lat, r.lng, v_t.place_name, v_t.address, v_t.lat, v_t.lng) and not public.friend_is_hidden(v_t) then
              v_hits := v_hits || v_t;
            end if;
          end loop;
        end if;
        if cardinality(v_hits) > 0 then
          e := v_hits[1];
          v_hit := e.id;
          -- 상대의 서로 다른 곳이나 내 다른 저장과도 맞으면 애매하다. 같은 가게를 여러 번 저장한 것은 한 곳으로 본다
          if exists (select 1 from unnest(v_hits) h where not public.friend_same_place(e.place_name, e.address, e.lat, e.lng, h.place_name, h.address, h.lat, h.lng)) then
            v_hit := null;
          else
            if v_mine is null then v_mine := array(select pl from public.friend_pool(p_user) pl); end if;
            v_near := array(
              select n::public.places from unnest(v_mine) n
               where n.id <> r.id and abs(n.lat - e.lat) < 0.0008 and abs(n.lng - e.lng) < 0.0012
                 and (public.friend_name_key(n.place_name) = public.friend_name_key(e.place_name)
                   or public.friend_name_key(public.friend_base_name(n.place_name)) = public.friend_name_key(public.friend_base_name(e.place_name)))
               limit v_cap + 1);
            if cardinality(v_near) > v_cap or exists (
              select 1 from unnest(v_near) n
               where public.friend_same_place(n.place_name, n.address, n.lat, n.lng, e.place_name, e.address, e.lat, e.lng)
                 and not public.friend_same_place(n.place_name, n.address, n.lat, n.lng, r.place_name, r.address, r.lat, r.lng)) then
              v_hit := null;
            end if;
          end if;
        end if;
        v_pairs := v_pairs || p.id;
        v_places := v_places || r.id;
        v_others := v_others || v_hit;
        v_k := v_k || v_row.k;
        v_b := v_b || v_row.b;
        v_after := v_after || v_last;
        v_ek := v_ek || case when v_hit is not null then public.friend_name_key(e.place_name) end;
        v_eb := v_eb || case when v_hit is not null then public.friend_name_key(public.friend_base_name(e.place_name)) end;
        v_old := v_old || (v_hit is not null and (public.friend_was_revealed(p.id, r, 0) or public.friend_was_revealed(p.id, e, 0)));
      end loop;
    end loop;
    v_seen := public.friend_day_seen(p_user);
  exception when query_canceled or others then
    -- statement_timeout이나 계산 오류. 시도한 수를 기록하려고 여기서 멈추고 계산을 마친 곳까지 기록한다
    if sqlstate <> '57014' then raise warning 'friend_compare_saves: %', sqlstate; end if;
    v_ok := false;
  end;
  -- 비교할 곳이 없으면 세지 않는다. 시간 안에 끝나지 않은 시도는 열 번으로 센다
  if not p_job and (v_done or not v_ok or clock_timestamp() > v_begun + interval '500 milliseconds') then
    insert into public.friend_compare_attempts as u (user_id, day, attempts) values (p_user, v_today, case when v_ok then 1 else 10 end)
    on conflict (user_id, day) do update set attempts = u.attempts + excluded.attempts;
  end if;
  if v_seen is null then return false; end if;

  -- 3. 기록. 연결마다 따로 잠그고 잠긴 연결은 기다리지 않는다 (한 연결이 다른 친구의 결과를 버리지 않게).
  -- 회원 → 연결 순서이며 프로필은 잠그지 않아 잠시 숨기기를 막지 않는다
  <<record>>
  for v_pair in select distinct x from unnest(v_pairs) x order by x loop
    begin
      select * into p from public.friend_pairs f where f.id = v_pair and f.active;
      continue record when not found;
      if (select count(*) from (select 1 from auth.users u where u.id in (p.user_a, p.user_b) order by u.id for key share skip locked) y) < 2 then v_ok := false; continue record; end if;
      select * into p from public.friend_pairs f where f.id = v_pair for update skip locked;
      if not found then v_ok := false; continue record; end if;
      v_other := case when p.user_a = p_user then p.user_b else p.user_a end;
      continue record when not p.active or not public.friend_is_active(v_other) or public.friend_is_paused(v_other) or public.friend_is_paused(p_user);
      select coalesce(max(u.compared), 0) into v_used from public.friend_save_usage u where u.pair_id = p.id and u.user_id = p_user and u.week = public.friend_week();
      v_instant := public.friend_instant_allowed(p.id, p_user);
      for i in 1 .. cardinality(v_pairs) loop
        continue when v_pairs[i] <> p.id;
        exit when v_used >= public.friend_limit('save_compare');
        select x.* into r from public.places x where x.id = v_places[i] for key share skip locked;
        continue when not found;
        insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p.id, r.id, p_user, v_k[i], v_b[i]) on conflict do nothing;
        continue when not found;   -- 계산하는 동안 이미 비교했다
        v_used := v_used + 1;
        insert into public.friend_save_usage as u (pair_id, user_id, week, compared) values (p.id, p_user, public.friend_week(), 1)
        on conflict (pair_id, user_id, week) do update set compared = u.compared + 1;
        continue when v_others[i] is null;
        -- 상한 때문에 열지 않아도 주 1회 비교에서 조용히 따라잡을 수 있게 비교 목록에 넣는다
        select x.* into e from public.places x where x.id = v_others[i] for key share skip locked;
        continue when not found;
        insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p.id, e.id, v_other, v_ek[i], v_eb[i]) on conflict do nothing;
        if p.user_a = p_user then v_a := r; v_bb := e; else v_a := e; v_bb := r; end if;
        -- 상한은 마지막에 확인한다 (걸린 시간으로 상한 때문인지 알 수 없게). 계산하는 동안 숨기거나 고친 곳은 열지 않는다
        continue when v_old[i] or public.friend_was_revealed(p.id, r, v_after[i]) or public.friend_was_revealed(p.id, e, v_after[i])
          or public.friend_is_hidden(r) or public.friend_is_hidden(e) or not public.friend_is_analyzed(r) or not public.friend_is_analyzed(e)
          or exists (select 1 from public.friend_matches x join public.places pa on pa.id = x.place_a join public.places pb on pb.id = x.place_b
                      where x.pair_id = p.id and (x.place_a = v_a.id or x.place_b = v_bb.id))
          or public.friend_week_room(p.id) <= 0
          or public.friend_day_used(p_user, r.id, v_seen) >= public.friend_limit('day_reveal');
        insert into public.friend_matches (pair_id, place_a, place_b, week, source, saver, instant, shared_at)
        values (p.id, v_a.id, v_bb.id, public.friend_week(), 'save', p_user, v_instant, v_shared);
        perform public.friend_add_reveal(p.id, 'save', v_a, v_bb, p_user, v_instant, v_shared);
      end loop;
    exception
      when query_canceled then return false;   -- 여기까지 기록한 연결은 남는다
      when others then
        if sqlstate <> '55P03' then raise warning 'friend_compare_saves: %', sqlstate; end if;
        v_ok := false;
    end;
  end loop;
  return v_ok;
end;
$$;

create or replace function public.friend_alert_prepare() returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_day date := public.friend_alert_day();
  v_begun constant timestamptz := clock_timestamp();
  v_user uuid;
  v_pair uuid;
begin
  if v_day is null then return null; end if;
  -- 대상은 저녁 시각 전의 저장이라 하루에 한 번 만든다. 탈퇴 중인 회원은 기다리지 않고 뺀다
  if not exists (select 1 from public.friend_alert_runs r where r.day = v_day) then
    insert into public.friend_alert_runs (user_id, day)
    select u.id, v_day
      from auth.users u
     where u.id in (select f.user_a from public.friend_pairs f where f.active union select f.user_b from public.friend_pairs f where f.active)
       and public.friend_is_active(u.id)
       and exists (select 1 from public.places pl where pl.user_id = u.id and pl.origin in ('ai', 'naver')
                      and pl.created_at > public.friend_now() - make_interval(days => public.friend_limit('save_days')) and pl.created_at < public.friend_evening_at(v_day))
     order by u.id for key share of u skip locked
    on conflict do nothing;
    -- 남은 기록은 연결 200개씩 날마다 바꿔 가며 1초까지만 정리한다
    for v_pair in select f.id from public.friend_pairs f order by md5(f.id::text || v_day::text) limit 200 loop
      exit when clock_timestamp() > v_begun + interval '1 second';
      perform public.friend_sweep(v_pair, 1000);
    end loop;
  end if;
  update public.friend_alert_runs r set state = 'running', attempts = r.attempts + 1, started_at = public.friend_now()
   where r.day = v_day and r.user_id = (
     select x.user_id from public.friend_alert_runs x
      where x.day = v_day and (x.state = 'pending' or (x.state in ('running', 'failed') and x.attempts < 2 and x.started_at < public.friend_now() - interval '5 minutes'))
      order by x.attempts, md5(x.user_id::text || v_day::text) limit 1 for update skip locked)
  returning r.user_id into v_user;
  return v_user;
end;
$$;

create or replace function public.friend_invite_place_ok(p public.places) returns boolean language sql stable security definer set search_path = '' as $$
  select p.origin in ('ai', 'naver') and (p.ends_on is null or p.ends_on >= (now() at time zone 'Asia/Seoul')::date)
     and not public.poll_text_is_unsafe(p.place_name) and p.place_name !~ '://'
     and not public.poll_text_is_unsafe(coalesce(p.address, '')) and coalesce(p.address, '') !~ '://'
     and public.friend_is_analyzed(p) and not public.friend_is_hidden(p)
$$;
