-- 초대에 저장한 곳을 최대 5곳 붙인다 (설계·위협 모델 docs/product/friends-overlap.md 2-2절, API 명세 docs/api-contract.md "친구")
-- 1. 초대에는 장소 id만 저장하고 값은 조회할 때마다 지금의 장소에서 읽는다. 지우거나 고치거나 숨기면 바로 빠지고 남는 사본이 없다.
-- 2. 로그인 없이 읽는 것은 service_role 전용 friend_public_invite 하나다. 앱 역할은 실행할 수 없다.
-- 3. 수락할 때 고른 곳은 게시물(source_platform = 'friend')과 함께 저장한다. 초대한 사람이 공개한 곳만 상한 없이 연다.
-- 4. 잠금 순서는 회원 → 프로필(id 순서) → 초대 → 연결 → 장소다. 초대한 사람의 장소가 잠겨 있으면 기다리지 않고 건너뛴다.

-- 1. 테이블 ------------------------------------------------------------------------
-- 장소 id는 외래 키가 아니다 (장소 삭제와 탈퇴가 서로 다른 순서로 잠가 교착하지 않게). 초대와 함께 지운다
create table public.friend_invite_places (
  invite_id uuid not null references public.friend_invites (id) on delete cascade,
  position smallint not null check (position between 0 and 4),
  place_id uuid not null,
  primary key (invite_id, position),
  unique (invite_id, place_id)
);
alter table public.friend_invite_places enable row level security;
revoke all on table public.friend_invite_places from public, anon, authenticated, service_role;

-- 친구의 초대에서 저장한 곳. 원본 영상이 없어 source_url과 caption은 빈 값이다
alter table public.posts drop constraint if exists posts_source_platform_check;
alter table public.posts add constraint posts_source_platform_check check (source_platform in ('youtube', 'tiktok', 'instagram', 'friend'));
-- 회원이 save_analysis로 직접 만들지 못하게 한다. save_analysis는 https 주소만 받고 수락은 주소와 글을 비운다 (세 열 모두 not null)
alter table public.posts add constraint posts_friend_source_check check (source_platform <> 'friend' or (source_url = '' and caption = ''));

alter table public.friend_reveals drop constraint if exists friend_reveals_kind_check;
alter table public.friend_reveals add constraint friend_reveals_kind_check check (kind in ('first', 'batch', 'save', 'invite'));

-- 초대한 사람이 공개한 곳(invite)은 떠보기가 아니므로 주 상한에 세지 않는다. 나머지는 20261202220000과 같다
create or replace function public.friend_week_room(p_pair uuid, p_first boolean default false) returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0, least(
           case when w.first_week = public.friend_week() or (p_first and w.first_week is null) then public.friend_limit('first_reveal') else public.friend_limit('week_reveal') end - w.used,
           case when p_first then public.friend_limit('first_reveal') - w.firsts else public.friend_limit('first_reveal') end))
    from (select min(r.week) filter (where r.kind = 'first') as first_week, (count(*) filter (where r.kind = 'first'))::integer as firsts,
                 (count(*) filter (where r.week = public.friend_week()))::integer as used
            from public.friend_reveals r where r.pair_id = p_pair and r.kind <> 'invite') w
$$;

-- 2. 공개하는 값 ---------------------------------------------------------------------
-- 주소를 시·구·동까지만 남긴다. 도로명과 번지는 남기지 않고 시나 구로 시작하지 않으면 null.
-- 건물 이름(현대아파트3동, 갤러리아상가)이나 건물의 동(가동, 관리동)일 수 있는 낱말은 동네로 보지 않고 앞까지만 남긴다
create function public.friend_area(p_address text) returns text language plpgsql immutable set search_path = '' as $$
declare
  v text[] := '{}';
  w text;
begin
  foreach w in array regexp_split_to_array(btrim(normalize(coalesce(p_address, ''), NFKC)), '[\s,]+') loop
    continue when w = '대한민국' and cardinality(v) = 0;
    exit when w !~ '^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)$'
          and w !~ '^[가-힣]{1,8}(시|도|군|구)$' and w !~ '^[가-힣]{1,4}(읍|면|동)$'
          and w !~ '^[가-힣]{1,3}([0-9]가)?[0-9]{1,2}동$' and w !~ '^([가-힣]{1,3}|[가-힣]{1,4}[로동])[0-9]{1,2}가$';
    exit when w ~ '(아파트|빌라|빌리지|맨션|맨숀|연립|주택|오피스텔|빌딩|타워|상가|단지|캐슬|하이츠|플라자|프라자|스퀘어|센터|시티|타운|팰리스|백화점|호텔|주공|시영|자이|래미안|푸르지오|힐스테이트|아이파크|더샵)'
          or w ~ '(현대|우성|한신|한양|삼익|미도|은마|쌍용|선경|벽산|극동|동아|삼환|진흥|건영|삼호|성원|두산|한라)[0-9]+동$'
          or w ~ '^([가나라바]|관리|주차|경비|사무|사무실|연구|공장|생산|창고|교육|기숙사)동$' or w ~ '(냉|라|쫄|짜장|비빔|밀)면$';
    v := v || w;
    exit when cardinality(v) = 3 or w ~ '(읍|면|동|가)$';
  end loop;
  return nullif(array_to_string(v, ' '), '');
end;
$$;

-- encodeURIComponent와 같다
create function public.friend_url_encode(p text) returns text language sql immutable set search_path = '' as $$
  select coalesce(string_agg(case when x.b between 48 and 57 or x.b between 65 and 90 or x.b between 97 and 122 or x.b in (33, 39, 40, 41, 42, 45, 46, 95, 126)
                                  then chr(x.b) else '%' || upper(lpad(to_hex(x.b), 2, '0')) end, '' order by x.i), '')
    from (select i, get_byte(convert_to(p, 'UTF8'), i) as b from generate_series(0, octet_length(convert_to(p, 'UTF8')) - 1) i) x
$$;

-- 지도 링크. 저장된 링크는 회원이 save_analysis로 직접 넣을 수 있어 사용하지 않고 이름과 좌표로 다시 만든다 (_shared/maps.ts와 같다)
create function public.friend_map_links(p_name text, p_address text, p_lat double precision, p_lng double precision) returns jsonb language sql immutable set search_path = '' as $$
  with a as (
    select coalesce(string_agg(t.w, ' ' order by t.o) filter (where strpos(p_name, t.w) = 0), '') as region
      from (select w, row_number() over (order by s.o) as o
              from (select regexp_replace(x.w, '^[,.]+|[,.]+$', '', 'g') as w, x.o from regexp_split_to_table(btrim(coalesce(p_address, '')), '\s+') with ordinality x (w, o)) s
             where s.w <> '' and s.w !~ '^[0-9]{5}$' order by s.o limit 2) t),
       c as (select trim_scale(round(p_lat::numeric, 6))::text as lat, trim_scale(round(p_lng::numeric, 6))::text as lng)
  select jsonb_build_object(
    'naver_map_url', 'https://map.naver.com/p/search/' || public.friend_url_encode(btrim(btrim(p_name) || ' ' || a.region)) || '?c=' || c.lng || ',' || c.lat || ',17,0,0,0,dh',
    'kakao_map_url', 'https://map.kakao.com/link/map/' || public.friend_url_encode(btrim(regexp_replace(replace(p_name, ',', ' '), '\s+', ' ', 'g'))) || ',' || c.lat || ',' || c.lng)
    from a, c
$$;

-- 종류는 분석 증거에 들어 있지 않아 짧은 낱말일 때만 사용한다
create function public.friend_invite_category(p text) returns text language sql immutable set search_path = '' as $$
  select case when btrim(normalize(p, NFC)) ~ '^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ·/&]{0,19}$' then btrim(normalize(p, NFC)) end
$$;

-- 초대에 보일 수 있는 장소인지: 서버 분석 결과 그대로이고 숨기지 않았고 마감 전이고 안전한 글자
create function public.friend_invite_place_ok(p public.places) returns boolean language sql stable security definer set search_path = '' as $$
  select p.origin = 'ai' and (p.ends_on is null or p.ends_on >= (now() at time zone 'Asia/Seoul')::date)
     and not public.poll_text_is_unsafe(p.place_name) and p.place_name !~ '://'
     and not public.poll_text_is_unsafe(coalesce(p.address, '')) and coalesce(p.address, '') !~ '://'
     and public.friend_is_analyzed(p) and not public.friend_is_hidden(p)
$$;

-- 지금 보일 수 있는 초대의 장소. 초대한 사람이 잠시 숨기는 중이면 없다. 방문 여부로는 빼지 않는다 (방문한 사실이 드러나지 않게)
create function public.friend_invite_rows(p_invite uuid) returns table (pos smallint, place public.places) language sql stable security definer set search_path = '' as $$
  select x.position, pl::public.places
    from public.friend_invites f
    join public.friend_invite_places x on x.invite_id = f.id
    join public.places pl on pl.id = x.place_id and pl.user_id = f.inviter_id
   where f.id = p_invite and not public.friend_is_paused(f.inviter_id) and public.friend_invite_place_ok(pl::public.places)
$$;

create function public.friend_invite_places_json(p_invite uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('position', r.pos, 'place_name', (r.place).place_name, 'area', public.friend_area((r.place).address),
                                               'category', public.friend_invite_category((r.place).category))
                            || public.friend_map_links((r.place).place_name, public.friend_area((r.place).address), (r.place).lat, (r.place).lng) order by r.pos), '[]')
    from public.friend_invite_rows(p_invite) r
$$;

-- 3. 초대 만들기 ---------------------------------------------------------------------
-- 초대에 붙일 수 있는 최근 장소 30곳. 앞의 5곳이 자동으로 채울 곳이다. 잠시 숨기는 중이면 비어 있다
create function public.friend_invite_candidates() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v_rows public.places[] := '{}';
  v_out jsonb := '[]';
  r public.places;
begin
  if public.friend_is_paused(v_uid) then return v_out; end if;
  for r in
    select pl.* from (select x.* from public.places x where x.user_id = v_uid order by x.created_at desc, x.position, x.id limit 300) pl
     where pl.visited_at is null and public.friend_invite_place_ok(pl::public.places)
     order by pl.created_at desc, pl.position, pl.id
  loop
    -- 같은 가게를 여러 번 저장했으면 최근 것 하나만
    continue when exists (select 1 from unnest(v_rows) v where public.friend_name_key(v.place_name) = public.friend_name_key(r.place_name)
                             and abs(v.lat - r.lat) < 0.0008 and abs(v.lng - r.lng) < 0.0012);
    v_rows := v_rows || r;
    v_out := v_out || jsonb_build_object('place_id', r.id, 'place_name', r.place_name, 'area', public.friend_area(r.address), 'category', public.friend_invite_category(r.category));
    exit when cardinality(v_rows) >= 30;
  end loop;
  return v_out;
end;
$$;

-- 장소를 붙이지 않으면(null) 20261203120000과 같은 응답이다. 본인의 것이 아니거나 붙일 수 없는 장소는 빼고 실제로 붙은 곳을 돌려준다.
-- 순서로 저장한 순서가 드러나지 않게 이름순으로 붙인다
drop function public.friend_create_direct_invite();
create function public.friend_create_direct_invite(p_place_ids uuid[] default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v jsonb;
  v_id uuid;
  v_uid uuid := public.friend_me();
begin
  if cardinality(p_place_ids) > 5 or (p_place_ids is not null and array_position(p_place_ids, null) is not null) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  v := public.friend_create_invite();
  v_id := (v ->> 'id')::uuid;
  update public.friend_invites f set direct = true where f.id = v_id;
  v := v || jsonb_build_object('direct', true);
  if p_place_ids is null then return v; end if;
  if not public.friend_is_paused(v_uid) then
    insert into public.friend_invite_places (invite_id, position, place_id)
    select v_id, row_number() over (order by pl.place_name, pl.id) - 1, pl.id
      from public.places pl
     where pl.id = any (p_place_ids) and pl.user_id = v_uid and pl.visited_at is null and public.friend_invite_place_ok(pl::public.places);
  end if;
  return v || jsonb_build_object('places', public.friend_invite_places_json(v_id));
end;
$$;

-- 4. 미리보기 ------------------------------------------------------------------------
-- 로그인 없이 여는 초대 페이지용(service_role). 쓸 수 없는 초대, 빌드 8의 초대, 보일 장소가 없는 초대를 구분하지 않고 null이다.
-- 만료 시각은 초대를 만든 시각이 드러나므로 넣지 않고 조회한 사실을 남기지 않는다
create function public.friend_public_invite(p_code text) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('nickname', x.nickname, 'places', x.places)
    from (select pr.nickname, public.friend_invite_places_json(f.id) as places
            from public.friend_invites f join public.friend_profiles pr on pr.user_id = f.inviter_id
           where f.code_hash = public.friend_code_hash(p_code) and f.direct and f.status = 'open' and f.expires_at > now()
             and public.friend_is_active(f.inviter_id)) x
   where jsonb_array_length(x.places) > 0
$$;

create or replace function public.friend_peek_invite(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v jsonb;
  v_inviter uuid;
begin
  select jsonb_build_object('nickname', pr.nickname, 'expires_at', f.expires_at, 'direct', f.direct,
                            'places', public.friend_invite_places_json(f.id)), f.inviter_id into v, v_inviter
    from public.friend_invites f join public.friend_profiles pr on pr.user_id = f.inviter_id
   where f.code_hash = public.friend_code_hash(p_code) and f.status = 'open' and f.expires_at > now()
     and public.friend_is_active(f.inviter_id) and not public.friend_blocked_between(f.inviter_id, v_uid);
  if v is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_invite_mine(v_uid, v_inviter);
  return v;
end;
$$;

-- 5. 수락하면서 저장하기 ----------------------------------------------------------------
-- 이미 저장한 같은 장소. 같은 값이거나 같은 가게로 판정한 것 중 비교에 쓸 수 있는 것을 먼저 고른다
create function public.friend_my_same_place(p_user uuid, r public.places) returns public.places language plpgsql stable security definer set search_path = '' as $$
declare v public.places;
begin
  select pl.* into v
    from (select x.* from public.places x
           where x.user_id = p_user and x.lat between r.lat - 0.0008 and r.lat + 0.0008 and x.lng between r.lng - 0.0012 and r.lng + 0.0012
           order by x.created_at desc, x.id limit 200) pl
   where (pl.place_name = r.place_name and pl.lat = r.lat and pl.lng = r.lng)
      or public.friend_same_place(pl.place_name, pl.address, pl.lat, pl.lng, r.place_name, r.address, r.lat, r.lng)
   order by public.friend_is_analyzed(pl::public.places) desc, pl.created_at, pl.id
   limit 1;
  return v;
end;
$$;

-- 고른 곳을 저장하고 둘 다 찜한 곳으로 연다. friend_join_invite가 두 회원, 프로필, 초대, 연결을 잠근 뒤에만 부른다.
-- p_write = false면 이미 저장한 결과만 돌려준다 (응답을 받지 못해 다시 부를 때)
create function public.friend_save_invite_places(p_invite uuid, p_pair uuid, p_user uuid, p_positions integer[], p_write boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_key constant text := 'friend:' || p_invite::text;
  v_out jsonb := '[]';
  v_post uuid;
  v_links jsonb;
  r record;
  o public.places;     -- 초대한 사람의 장소
  m public.places;     -- 수락한 사람의 장소
  a public.places;
  b public.places;
  v_old boolean;
begin
  for r in select x.pos, x.place from public.friend_invite_rows(p_invite) x where x.pos = any (p_positions) order by x.pos loop
    o := r.place;
    m := public.friend_my_same_place(p_user, o);
    v_old := m.id is not null and not exists (select 1 from public.posts po where po.id = m.post_id and po.post_key = v_key);
    if p_write then
      -- 지우거나 고치는 중이면 건너뛴다
      select pl.* into o from public.places pl where pl.id = o.id for key share skip locked;
      continue when not found;
      continue when not public.friend_invite_place_ok(o);
      if m.id is null then
        insert into public.posts as p (user_id, post_key, source_url, source_platform, caption) values (p_user, v_key, '', 'friend', '')
        on conflict (user_id, post_key) do update set post_key = excluded.post_key returning p.id into v_post;
        -- 이름·주소·좌표가 서버 분석 결과와 같으므로 새 게시물 키로도 비교할 수 있게 한다. 메뉴, 분위기, 마감은 게시물에서 온 값이라 복사하지 않는다
        insert into public.friend_place_evidence (hash) values (public.friend_evidence_hash(v_key, o.place_name, o.address, o.lat, o.lng)) on conflict do nothing;
        v_links := public.friend_map_links(o.place_name, o.address, o.lat, o.lng);
        insert into public.places (post_id, user_id, position, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, origin)
        values (v_post, p_user, r.pos, o.place_name, o.address, public.friend_invite_category(o.category), o.lat, o.lng, v_links ->> 'naver_map_url', v_links ->> 'kakao_map_url', 'ai')
        returning * into m;
      end if;
      -- 숨긴 가게, 직접 고친 장소, 잠시 숨기는 중이면 저장만 하고 열지 않는다
      if o.user_id < p_user then a := o; b := m; else a := m; b := o; end if;
      if public.friend_is_analyzed(m) and not public.friend_is_hidden(m) and not public.friend_is_paused(p_user)
         and not exists (select 1 from public.friend_matches x where x.pair_id = p_pair and (x.place_a = a.id or x.place_b = b.id)) then
        -- 비교한 곳으로 기록해 주 1회 비교와 저장할 때의 비교가 다시 열거나 알리지 않게 한다
        insert into public.friend_compared (pair_id, place_id, user_id, k, b)
        select p_pair, c.id, c.u, public.friend_name_key(c.n), public.friend_name_key(public.friend_base_name(c.n))
          from (values (o.id, o.user_id, o.place_name), (m.id, p_user, m.place_name)) c (id, u, n)
        on conflict do nothing;
        insert into public.friend_matches (pair_id, place_a, place_b, week, shared_at) values (p_pair, a.id, b.id, public.friend_week(), public.friend_now());
        perform public.friend_add_reveal(p_pair, 'invite', a, b, null, false, null);
      end if;
    end if;
    continue when m.id is null;
    v_out := v_out || jsonb_build_object('position', r.pos, 'place_id', m.id, 'post_id', m.post_id, 'place_name', m.place_name, 'already', v_old);
  end loop;
  return v_out;
end;
$$;

-- 저장할 곳의 position을 더한다. p_positions가 null이면 응답과 동작이 20261203120000과 같다.
-- 빌드 8의 초대('check')에는 장소가 없으므로 저장하지 않는다. 연결하지 못하면 저장도 하지 않는다
drop function public.friend_join_invite(text, text);
create function public.friend_join_invite(p_code text, p_nickname text default null, p_positions integer[] default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v_inviter uuid;
  f public.friend_invites;
  v_pair uuid;
  v_nick text;
  v_recent boolean;    -- 다시 불렀을 때 저장 결과를 주는 시간. 그 뒤에는 초대한 사람이 지우거나 숨겼는지 확인하는 데 쓸 수 없게 한다
begin
  if p_positions is not null and (cardinality(p_positions) > 5 or exists (select 1 from unnest(p_positions) x where x is null or x not between 0 and 4)) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  select x.inviter_id into v_inviter from public.friend_invites x where x.code_hash = public.friend_code_hash(p_code);
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_lock_two(v_uid, v_inviter);
  perform public.friend_me();   -- 잠금을 기다리는 동안 탈퇴했거나 정지됐는지
  select * into f from public.friend_invites x where x.code_hash = public.friend_code_hash(p_code) for update;
  if not found or not public.friend_is_active(v_inviter) or public.friend_blocked_between(v_inviter, v_uid) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select pr.nickname into v_nick from public.friend_profiles pr where pr.user_id = v_inviter;
  if f.status = 'closed' and f.acceptor_id = v_uid then
    select p.id, p.connected_at > now() - interval '10 minutes' into v_pair, v_recent from public.friend_pairs p where p.active and p.user_a = least(v_uid, v_inviter) and p.user_b = greatest(v_uid, v_inviter);
    if v_pair is not null then
      return jsonb_build_object('result', 'connected', 'pair_id', v_pair, 'nickname', v_nick)
        || case when p_positions is null then '{}' else jsonb_build_object('places', case when v_recent then public.friend_save_invite_places(f.id, v_pair, v_uid, p_positions, false) else '[]' end) end;
    end if;
  end if;
  if f.status = 'closed' or (f.status = 'accepted' and f.acceptor_id <> v_uid) or f.expires_at <= now() then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.friend_invite_mine(v_uid, v_inviter);
  if p_nickname is not null then
    perform public.friend_set_profile(p_nickname, coalesce((select pr.paused from public.friend_profiles pr where pr.user_id = v_uid), false));
  elsif not exists (select 1 from public.friend_profiles pr where pr.user_id = v_uid) then
    raise exception 'NICKNAME_REQUIRED' using errcode = '22023';
  end if;

  if not f.direct then
    if f.status = 'accepted' then
      return jsonb_build_object('result', 'check', 'id', f.id, 'nickname', v_nick, 'check_code', f.check_code);
    end if;
    return jsonb_build_object('result', 'check')
      || public.friend_accept_invite(p_code, (select pr.nickname from public.friend_profiles pr where pr.user_id = v_uid));
  end if;

  if public.friend_count(v_uid) >= 10 then raise exception 'LIMIT_EXCEEDED' using errcode = '22023'; end if;
  if public.friend_count(v_inviter) >= 10 then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- 다시 연결하면 앞의 행을 이어서 사용한다. 첫 비교와 상한을 다시 주지 않는다
  insert into public.friend_pairs as p (user_a, user_b, requested_at, accepted_at, seen_a, seen_b, unseen_by)
  values (least(v_uid, v_inviter), greatest(v_uid, v_inviter), f.created_at, now(), public.friend_week(), public.friend_week(), v_inviter)
  on conflict (user_a, user_b) do update
     set active = true, ended_at = null, name_a = null, name_b = null, requested_at = excluded.requested_at, accepted_at = excluded.accepted_at, connected_at = now(),
         seen_a = excluded.seen_a, seen_b = excluded.seen_b, unseen_by = excluded.unseen_by
   where not p.active
  returning p.id into v_pair;
  perform public.friend_clear_pair(v_pair);
  update public.friend_invites x set status = 'closed', check_code = null, acceptor_id = v_uid
   where x.id = f.id;
  -- 두 사람 사이에 남은 다른 수락도 끝낸다
  update public.friend_invites x set status = 'closed', check_code = null
   where x.status = 'accepted' and (x.inviter_id, x.acceptor_id) in ((v_uid, v_inviter), (v_inviter, v_uid));
  return jsonb_build_object('result', 'connected', 'pair_id', v_pair, 'nickname', v_nick)
    || case when p_positions is null then '{}' else jsonb_build_object('places', public.friend_save_invite_places(f.id, v_pair, v_uid, p_positions, true)) end;
end;
$$;

-- 6. 권한 (create or replace한 함수는 앞의 권한을 유지한다) ---------------------------------------
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig, p.proname from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname = any (array['friend_area', 'friend_url_encode', 'friend_map_links', 'friend_invite_category',
              'friend_invite_place_ok', 'friend_invite_rows', 'friend_invite_places_json', 'friend_invite_candidates', 'friend_create_direct_invite', 'friend_public_invite',
              'friend_my_same_place', 'friend_save_invite_places', 'friend_join_invite']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    if r.proname in ('friend_invite_candidates', 'friend_create_direct_invite', 'friend_join_invite') then
      execute format('grant execute on function %s to authenticated', r.sig);
    elsif r.proname = 'friend_public_invite' then
      execute format('grant execute on function %s to service_role', r.sig);
    end if;
  end loop;
end $$;
