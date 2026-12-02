-- 문장 추천과 장소 투표 (계약 docs/api-contract.md "문장 추천과 투표 — polls 함수", 설계 docs/product/prompt-poll.md)
-- polls: 투표 1개 / poll_options: 후보 2~5곳(장소 정보 복사본) / poll_voters·poll_votes: 익명 투표 / poll_reports: 신고
-- 테이블은 어떤 API 역할도 직접 읽거나 쓰지 못한다.
--   만든 사람: 사용자 토큰으로 create_poll·my_polls·close_poll·delete_poll
--   친구(웹): Edge Function polls 가 service_role로 poll_public_view·poll_cast_vote·poll_report·purge_expired_polls 만 부른다 (anon 실행 권한 없음)
-- 투표 링크로 나가는 값은 poll_public_view 가 만드는 것뿐이다: 만든 사람·저장 장소 id·메모·캡션·영상 링크는 없다.
-- voter_key·ip_key 는 Edge Function이 링크마다 다르게 만든 HMAC이다. IP 원문과 브라우저 식별자 원문은 받지 않는다.
-- 문장 추천 한도는 analyze_rate_limits 카운터와 코드 상수를 쓴다. app_settings 키를 늘리지 않으므로 app_setting_specs()를 다시 정의하지 않는다.
-- 오류: NOT_FOUND(P0002), BAD_REQUEST·LIMIT_EXCEEDED·CONFIRM_REQUIRED·CLOSED(22023)

-- 제어 문자·보이지 않는 글자·글자 방향을 바꾸는 문자 (공개 화면에서 이름을 속일 수 있다)
create or replace function public.poll_text_is_unsafe(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text ~ E'[\u0001-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]';
$$;

-- 저장 장소를 복사할 때 위 글자를 공백으로 바꾼다
create or replace function public.poll_clean_text(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(regexp_replace(p_text, E'[\u0001-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]+', ' ', 'g')), '');
$$;

-- 1. 테이블 ----------------------------------------------------------------------
create table public.polls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- 링크에 들어가는 값. 무작위 122비트
  token text not null unique default replace(gen_random_uuid()::text, '-', '') check (token ~ '^[0-9a-f]{32}$'),
  -- 제목은 이 값들로 만든다 (자유 입력 제목 없음). 지역에 넣을 수 있는 글자는 create_poll 이 검사한다 (pollPrompt.ts 와 같다)
  region_label text not null check (char_length(region_label) between 1 and 20),
  poll_date date,
  kind text check (kind in ('meal', 'cafe', 'sight', 'bar')),
  created_at timestamptz not null default now(),
  closes_at timestamptz not null default now() + interval '7 days',
  purge_at timestamptz not null default now() + interval '14 days',
  closed_at timestamptz,
  decided_position smallint,
  hidden_at timestamptz
);

create table public.poll_options (
  poll_id uuid not null references public.polls (id) on delete cascade,
  position smallint not null check (position between 0 and 4),
  -- 만든 사람이 코스로 이어 갈 때만 쓴다. 공개 조회에는 싣지 않는다
  place_id uuid references public.places (id) on delete set null,
  place_name text not null check (char_length(place_name) between 1 and 200 and not public.poll_text_is_unsafe(place_name) and place_name !~ '://'),
  address text check (address is null or (char_length(address) <= 300 and not public.poll_text_is_unsafe(address) and address !~ '://')),
  category text check (category is null or (char_length(category) <= 50 and not public.poll_text_is_unsafe(category) and category !~ '://')),
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  check ((lat is null) = (lng is null)),
  primary key (poll_id, position)
);

create table public.poll_voters (
  poll_id uuid not null references public.polls (id) on delete cascade,
  voter_key text not null check (voter_key ~ '^[0-9a-f]{32}$'),
  ip_key text not null check (ip_key ~ '^[0-9a-f]{32}$'),
  created_at timestamptz not null default now(),
  primary key (poll_id, voter_key)
);

create table public.poll_votes (
  poll_id uuid not null,
  voter_key text not null,
  position smallint not null,
  primary key (poll_id, voter_key, position),
  foreign key (poll_id, voter_key) references public.poll_voters (poll_id, voter_key) on delete cascade,
  foreign key (poll_id, position) references public.poll_options (poll_id, position) on delete cascade
);

create table public.poll_reports (
  poll_id uuid not null references public.polls (id) on delete cascade,
  voter_key text not null check (voter_key ~ '^[0-9a-f]{32}$'),
  ip_key text not null check (ip_key ~ '^[0-9a-f]{32}$'),
  reason text not null check (reason in ('privacy', 'spam', 'other')),
  created_at timestamptz not null default now(),
  primary key (poll_id, voter_key)
);

create index polls_user_created_idx on public.polls (user_id, created_at desc);
create index polls_purge_idx on public.polls (purge_at);
create index poll_options_place_idx on public.poll_options (place_id) where place_id is not null;
create index poll_voters_ip_idx on public.poll_voters (poll_id, ip_key);
create index poll_votes_option_idx on public.poll_votes (poll_id, position);

alter table public.polls enable row level security;
alter table public.poll_options enable row level security;
alter table public.poll_voters enable row level security;
alter table public.poll_votes enable row level security;
alter table public.poll_reports enable row level security;
-- 정책 없음 + 권한 회수: 아래 함수로만 접근한다
revoke all on table public.polls, public.poll_options, public.poll_voters, public.poll_votes, public.poll_reports
  from public, anon, authenticated, service_role;

-- 2. 내부 함수 -------------------------------------------------------------------
-- 삭제 시점이 지난 투표를 지운다 (pg_cron 없이 polls 함수가 조회·목록 요청마다 따로 부른다). 다른 요청이 잡은 행은 건너뛴다. 지우기 전에도 공개 조회는 purge_at 이 지나면 없는 것으로 본다
create or replace function public.purge_expired_polls()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.polls where id in (select p.id from public.polls p where p.purge_at <= now() order by p.purge_at limit 50
    for update skip locked);
$$;

create or replace function public.poll_is_closed(p public.polls)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p.closed_at is not null or p.closes_at <= now();
$$;

-- 후보 목록. p_counts 면 득표 수를, p_owner 면 저장 장소 id를 함께 (공개 조회는 p_owner = false)
create or replace function public.poll_options_json(p_poll_id uuid, p_counts boolean, p_owner boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'position', o.position, 'place_name', o.place_name, 'address', o.address, 'category', o.category,
      'lat', o.lat, 'lng', o.lng,
      'votes', case when p_counts then (select count(*) from public.poll_votes v where v.poll_id = o.poll_id and v.position = o.position) end
    ) || case when p_owner then jsonb_build_object('place_id', o.place_id) else '{}'::jsonb end
    order by o.position), '[]'::jsonb)
  from public.poll_options o where o.poll_id = p_poll_id;
$$;

-- 만든 사람이 보는 투표 하나
create or replace function public.poll_owner_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'token', p.token, 'region', p.region_label, 'date', p.poll_date, 'kind', p.kind,
    'created_at', p.created_at, 'closes_at', p.closes_at, 'purge_at', p.purge_at,
    'closed', public.poll_is_closed(p), 'decided', p.decided_position, 'hidden', p.hidden_at is not null,
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

-- 3. 만든 사람 -------------------------------------------------------------------
-- p_options: [{ place_id }] (저장 장소: 정보를 서버가 복사) 또는 [{ place_name, address, category, lat, lng }] (검색 결과), 2~5개
-- 직접 추가하거나 고친 장소(origin 'user')가 있으면 그 id가 p_confirmed 에 있어야 한다 (집 주소일 수 있음)
create or replace function public.create_poll(p_region text, p_date date, p_kind text, p_options jsonb, p_confirmed uuid[] default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_region text := btrim(coalesce(p_region, ''));
  v_poll public.polls;
  v_opt jsonb;
  v_pos smallint := 0;
  v_place public.places;
  v_names text[] := '{}';
  v_key text;
begin
  if v_uid is null then
    raise exception 'create_poll: 로그인 필요' using errcode = '42501';
  end if;
  if char_length(v_region) not between 1 and 20 or v_region !~ '^[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9 ·]+$'
     or (p_kind is not null and p_kind not in ('meal', 'cafe', 'sight', 'bar'))
     or (p_date is not null and (p_date < (now() at time zone 'Asia/Seoul')::date or p_date > (now() at time zone 'Asia/Seoul')::date + 366))
     or jsonb_typeof(coalesce(p_options, 'null'::jsonb)) <> 'array' then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if jsonb_array_length(p_options) not between 2 and 5 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  -- 같은 회원의 동시 요청이 상한을 넘지 못하게 줄 세운다
  perform pg_advisory_xact_lock(hashtextextended('create_poll:' || v_uid::text, 0));
  -- 하루 횟수는 카운터로 센다 (지우고 다시 만들어도 줄지 않는다)
  if (select count(*) from public.polls p where p.user_id = v_uid and p.purge_at > now()) >= 30
     or public.analyze_consume_quota(array['poll-create:user:' || v_uid || ':d:' || to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD')], array[10], array[172800]) > 0 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  insert into public.polls (user_id, region_label, poll_date, kind) values (v_uid, v_region, p_date, p_kind) returning * into v_poll;

  for v_opt in select * from jsonb_array_elements(p_options) loop
    if jsonb_typeof(v_opt) <> 'object' then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
    if v_opt ? 'place_id' then
      if coalesce(v_opt ->> 'place_id', '') !~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' then
        raise exception 'BAD_REQUEST' using errcode = '22023';
      end if;
      select * into v_place from public.places pl where pl.id = (v_opt ->> 'place_id')::uuid and pl.user_id = v_uid;
      if not found then
        raise exception 'NOT_FOUND' using errcode = 'P0002';
      end if;
      if v_place.origin = 'user' and not (v_place.id = any (coalesce(p_confirmed, '{}'))) then
        raise exception 'CONFIRM_REQUIRED' using errcode = '22023';
      end if;
      insert into public.poll_options (poll_id, position, place_id, place_name, address, category, lat, lng)
      values (v_poll.id, v_pos, v_place.id, public.poll_clean_text(v_place.place_name),
              public.poll_clean_text(v_place.address),
              public.poll_clean_text(v_place.category), v_place.lat, v_place.lng)
      returning lower(regexp_replace(place_name, '\s+', '', 'g')) || '|' || coalesce(address, '') into v_key;
    else
      if coalesce(jsonb_typeof(v_opt -> 'place_name'), '') <> 'string'
         or coalesce(jsonb_typeof(v_opt -> 'lat'), '') <> 'number' or coalesce(jsonb_typeof(v_opt -> 'lng'), '') <> 'number' then
        raise exception 'BAD_REQUEST' using errcode = '22023';
      end if;
      insert into public.poll_options (poll_id, position, place_name, address, category, lat, lng)
      values (v_poll.id, v_pos, btrim(v_opt ->> 'place_name'), nullif(btrim(coalesce(v_opt ->> 'address', '')), ''),
              nullif(btrim(coalesce(v_opt ->> 'category', '')), ''), (v_opt ->> 'lat')::double precision, (v_opt ->> 'lng')::double precision)
      returning lower(regexp_replace(place_name, '\s+', '', 'g')) || '|' || coalesce(address, '') into v_key;
    end if;
    if v_key = any (v_names) then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
    v_names := v_names || v_key;
    v_pos := v_pos + 1;
  end loop;
  return public.poll_owner_json(v_poll);
end;
$$;

create or replace function public.my_polls()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'my_polls: 로그인 필요' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(public.poll_owner_json(p) order by p.created_at desc)
                   from public.polls p where p.user_id = v_uid and p.purge_at > now()), '[]'::jsonb);
end;
$$;

-- 마감하고 정해진 곳을 적는다. 이미 마감했으면 정해진 곳만 바꾼다. p_position null = 아직 안 정함
create or replace function public.close_poll(p_poll_id uuid, p_position smallint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_poll public.polls;
begin
  if v_uid is null then
    raise exception 'close_poll: 로그인 필요' using errcode = '42501';
  end if;
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_position is not null and not exists (select 1 from public.poll_options o where o.poll_id = p_poll_id and o.position = p_position) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.polls p
     set closed_at = coalesce(p.closed_at, least(now(), p.closes_at)), decided_position = p_position
   where p.id = p_poll_id
  returning * into v_poll;
  return public.poll_owner_json(v_poll);
end;
$$;

create or replace function public.delete_poll(p_poll_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'delete_poll: 로그인 필요' using errcode = '42501';
  end if;
  delete from public.polls p where p.id = p_poll_id and p.user_id = auth.uid();
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
end;
$$;

-- 4. 친구 (Edge Function만) --------------------------------------------------------
-- 득표 수는 투표했거나 마감된 뒤에만 보인다 (먼저 본 결과에 끌려가지 않게)
create or replace function public.poll_public_view(p_token text, p_voter_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls;
  v_mine jsonb;
  v_show boolean;
begin
  select * into v_poll from public.polls p where p.token = p_token and p.purge_at > now() and p.hidden_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select coalesce(jsonb_agg(v.position order by v.position), '[]'::jsonb) into v_mine
  from public.poll_votes v where v.poll_id = v_poll.id and v.voter_key = p_voter_key;
  v_show := public.poll_is_closed(v_poll) or v_mine <> '[]'::jsonb;
  return jsonb_build_object(
    'region', v_poll.region_label, 'date', v_poll.poll_date, 'kind', v_poll.kind,
    'closes_at', v_poll.closes_at, 'closed', public.poll_is_closed(v_poll), 'decided', v_poll.decided_position,
    'my_votes', v_mine,
    'voters', case when v_show then (select count(*) from public.poll_voters x where x.poll_id = v_poll.id) end,
    'options', public.poll_options_json(v_poll.id, v_show, false));
end;
$$;

-- 고른 곳 전체를 바꿔 쓴다 (1~5곳). 한 브라우저는 한 표 묶음, 같은 IP는 20명, 투표 하나는 100명까지.
-- 투표 행을 잠가 동시 요청이 상한을 넘지 못하게 한다
create or replace function public.poll_cast_vote(p_token text, p_voter_key text, p_ip_key text, p_positions smallint[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls;
begin
  if coalesce(p_voter_key, '') !~ '^[0-9a-f]{32}$' or coalesce(p_ip_key, '') !~ '^[0-9a-f]{32}$'
     or p_positions is null or coalesce(array_length(p_positions, 1), 0) not between 1 and 5 or array_position(p_positions, null) is not null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  select * into v_poll from public.polls p where p.token = p_token and p.purge_at > now() and p.hidden_at is null for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if public.poll_is_closed(v_poll) then
    raise exception 'CLOSED' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_positions) x
             where not exists (select 1 from public.poll_options o where o.poll_id = v_poll.id and o.position = x)) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if not exists (select 1 from public.poll_voters x where x.poll_id = v_poll.id and x.voter_key = p_voter_key) then
    if (select count(*) from public.poll_voters x where x.poll_id = v_poll.id) >= 100
       or (select count(*) from public.poll_voters x where x.poll_id = v_poll.id and x.ip_key = p_ip_key) >= 20 then
      raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
    end if;
    insert into public.poll_voters (poll_id, voter_key, ip_key) values (v_poll.id, p_voter_key, p_ip_key);
  end if;
  delete from public.poll_votes v where v.poll_id = v_poll.id and v.voter_key = p_voter_key;
  insert into public.poll_votes (poll_id, voter_key, position)
  select distinct v_poll.id, p_voter_key, x from unnest(p_positions) x;
  return public.poll_public_view(p_token, p_voter_key);
end;
$$;

-- 서로 다른 IP 3곳에서 신고하면 링크를 숨긴다. 다시 보이게 하는 것은 SQL Editor 에서만 (설계 문서 5절)
create or replace function public.poll_report(p_token text, p_voter_key text, p_ip_key text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls;
begin
  if coalesce(p_voter_key, '') !~ '^[0-9a-f]{32}$' or coalesce(p_ip_key, '') !~ '^[0-9a-f]{32}$'
     or p_reason is null or p_reason not in ('privacy', 'spam', 'other') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  select * into v_poll from public.polls p where p.token = p_token and p.purge_at > now() and p.hidden_at is null for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  -- 같은 IP의 신고는 하나만 센다 (행도 하나만 둔다)
  if exists (select 1 from public.poll_reports r where r.poll_id = v_poll.id and r.ip_key = p_ip_key) then
    return;
  end if;
  insert into public.poll_reports (poll_id, voter_key, ip_key, reason)
  values (v_poll.id, p_voter_key, p_ip_key, p_reason) on conflict do nothing;
  if (select count(*) from public.poll_reports r where r.poll_id = v_poll.id) >= 3 then
    update public.polls p set hidden_at = now() where p.id = v_poll.id;
  end if;
end;
$$;

-- 5. 권한 ------------------------------------------------------------------------
revoke all on function public.poll_text_is_unsafe(text) from public, anon, authenticated, service_role;
revoke all on function public.poll_clean_text(text) from public, anon, authenticated, service_role;
revoke all on function public.purge_expired_polls() from public, anon, authenticated;
grant execute on function public.purge_expired_polls() to service_role;
revoke all on function public.poll_is_closed(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.poll_options_json(uuid, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.poll_owner_json(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.create_poll(text, date, text, jsonb, uuid[]) from public, anon, service_role;
revoke all on function public.my_polls() from public, anon, service_role;
revoke all on function public.close_poll(uuid, smallint) from public, anon, service_role;
revoke all on function public.delete_poll(uuid) from public, anon, service_role;
grant execute on function public.create_poll(text, date, text, jsonb, uuid[]) to authenticated;
grant execute on function public.my_polls() to authenticated;
grant execute on function public.close_poll(uuid, smallint) to authenticated;
grant execute on function public.delete_poll(uuid) to authenticated;
revoke all on function public.poll_public_view(text, text) from public, anon, authenticated;
revoke all on function public.poll_cast_vote(text, text, text, smallint[]) from public, anon, authenticated;
revoke all on function public.poll_report(text, text, text, text) from public, anon, authenticated;
grant execute on function public.poll_public_view(text, text) to service_role;
grant execute on function public.poll_cast_vote(text, text, text, smallint[]) to service_role;
grant execute on function public.poll_report(text, text, text, text) to service_role;
