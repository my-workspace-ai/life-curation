-- 투표 링크에서 코스 보기 (API 문서 docs/api-contract.md "투표에 코스 붙이기", 설계 docs/product/prompt-poll.md 11절)
-- 정한 장소로 만든 코스를 만든 사람이 직접 붙이면(set_poll_course) 같은 투표 링크에서 친구가 코스를 본다. 저절로 붙이지 않는다.
-- 코스 내용은 복사하지 않고 조회할 때마다 읽는다. 공개하면 안 되는 값이 하나라도 있으면 코스 전체를 내보내지 않는다 (poll_course_json).
-- 함수와 앱보다 먼저 적용해도 되고 나중에 적용해도 된다 (응답에 값이 추가될 뿐이다).
-- 오류: 비로그인·익명·정지 42501, 없음·남의 것 P0002 'NOT_FOUND', 붙일 수 없는 상태·내용 22023 'BAD_REQUEST', 확인하지 않은 직접 추가 장소 22023 'CONFIRM_REQUIRED'

alter table public.polls
  add column course_id uuid references public.courses (id) on delete set null,
  -- 붙일 때의 저장 장소 지문 { 장소 id: md5(이름·주소·좌표) }. 그 뒤 장소를 고치면 공개 확인을 다시 받는다
  add column course_places jsonb;
create index polls_course_idx on public.polls (course_id) where course_id is not null;

create or replace function public.poll_place_mark(pl public.places)
returns text
language sql
immutable
set search_path = ''
as $$ select md5(jsonb_build_array(pl.place_name, pl.address, pl.lat, pl.lng)::text) $$;

-- 투표 링크에 보여 줄 코스. 아래 중 하나라도 해당하면 null
--   장소를 정해 마감한 투표가 아님 / 신고로 숨긴 코스 / 이름·주소·종류에 공개할 수 없는 글자가 있음
--   칸의 저장 장소를 지웠음 / 붙인 뒤 장소의 이름·주소·위치를 고쳤음 / 붙인 뒤 코스에 직접 추가한 장소가 들어왔음
-- 회원 id·place_id·source·인원·제목·동네·코스 id·후기는 포함하지 않는다. 좌표는 Edge Function이 지도 링크를 만들 때만 사용하고 응답에서 뺀다.
create or replace function public.poll_course_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'date', c.course_date, 'transport', c.transport, 'total_distance_m', c.total_distance_m,
    'stops', (select jsonb_agg(jsonb_build_object(
        'slot', s.slot, 'place_name', s.place_name, 'address', s.address,
        -- 저장 장소의 종류를 고쳤으면 예전 종류도 새 종류도 내보내지 않는다 (투표 후보와 같다)
        'category', case when pl.id is null or pl.category is not distinct from s.category then s.category end,
        'lat', s.lat, 'lng', s.lng, 'leg_distance_m', s.leg_distance_m) order by s.position)
      from public.course_stops s left join public.places pl on pl.id = s.place_id
      where s.course_id = c.id))
  from public.courses c
  where c.id = p.course_id and c.user_id = p.user_id and c.hidden_at is null
    and p.decided_position is not null and public.poll_is_closed(p)
    and exists (select 1 from public.course_stops s where s.course_id = c.id)
    and not exists (
      select 1 from public.course_stops s left join public.places pl on pl.id = s.place_id
      where s.course_id = c.id and (
        exists (select 1 from unnest(array[s.place_name, s.address, s.category]) t (v) where public.poll_text_is_unsafe(t.v) or t.v ~ '://')
        or (s.source = 'saved' and pl.id is null)
        or (pl.id is not null and case when p.course_places ? pl.id::text
              then p.course_places ->> pl.id::text <> public.poll_place_mark(pl)
              else pl.origin = 'user' end)));
$$;

-- p_course_id null = 떼기. p_confirmed = 공개해도 된다고 확인한 직접 추가·수정 장소 id (create_poll 과 같은 기준).
-- 이 투표의 후보로 이미 확인하고 공개한 장소는 다시 묻지 않는다 (이름·주소가 후보와 같을 때만).
-- 잠그는 순서: drawer_rows_lock → courses → polls. 코스 삭제(같은 순서)와 탈퇴(drawer_rows_lock → polls → courses)와 교착이 생기지 않는다
create or replace function public.set_poll_course(p_poll_id uuid, p_course_id uuid, p_confirmed uuid[] default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_poll public.polls;
begin
  if not exists (select 1 from auth.users u where u.id = v_uid and not coalesce(u.is_anonymous, false)
                 and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())) then
    raise exception 'set_poll_course: 로그인 필요' using errcode = '42501';
  end if;
  if p_course_id is not null then
    perform public.drawer_rows_lock(v_uid);
    perform 1 from public.courses c where c.id = p_course_id and c.user_id = v_uid for key share;
    if not found then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_course_id is null then
    update public.polls p set course_id = null where p.id = p_poll_id returning * into v_poll;
    return public.poll_owner_json(v_poll);
  end if;
  if v_poll.hidden_at is not null or v_poll.decided_position is null or not public.poll_is_closed(v_poll) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.polls p
     set course_id = p_course_id,
         course_places = (select coalesce(jsonb_object_agg(pl.id, public.poll_place_mark(pl)), '{}'::jsonb)
                          from public.places pl
                          where pl.id in (select s.place_id from public.course_stops s where s.course_id = p_course_id))
   where p.id = p_poll_id
  returning * into v_poll;
  -- 아래에서 오류가 나면 위 변경도 되돌아간다
  if public.poll_course_json(v_poll) is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.course_stops s join public.places pl on pl.id = s.place_id
    where s.course_id = p_course_id and pl.origin = 'user'
      and not (pl.id = any (coalesce(p_confirmed, '{}')))
      and not exists (select 1 from public.poll_options o where o.poll_id = p_poll_id and o.place_id = pl.id
                      and o.place_name = s.place_name and o.address is not distinct from s.address)) then
    raise exception 'CONFIRM_REQUIRED' using errcode = '22023';
  end if;
  return public.poll_owner_json(v_poll);
end;
$$;

-- 정한 곳을 바꾸거나(저장 장소를 지워 정한 값이 비는 경우 포함) 신고로 닫힌 링크를 다시 열면 코스를 뗀다. 코스를 지우면 외래 키가 비운다.
-- 투표 초기화(reset_poll_votes)는 마감 전에만 할 수 있고 마감 전 투표에는 코스를 붙일 수 없다
create or replace function public.poll_course_unlink()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.decided_position is distinct from old.decided_position or new.reopened_at is distinct from old.reopened_at then
    new.course_id := null;
  end if;
  if new.course_id is null then
    new.course_places := null;
  end if;
  return new;
end;
$$;

create trigger polls_course_unlink before update on public.polls
  for each row when (old.course_id is not null or new.course_id is not null)
  execute function public.poll_course_unlink();

-- 코스를 지우면 외래 키가 투표 행을 고친다. 탈퇴(투표 → 코스 순서로 잠금)와 교착이 생기지 않게 코스 행을 잠그기 전에 회원별 잠금을 얻는다
create trigger courses_drawer_rows_lock_delete before delete on public.courses
  for each statement execute function public.places_drawer_rows_lock();

-- 응답에 course_id(친구에게 보이는 코스일 때만)를 추가한다. 나머지는 20261202200000 과 같다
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
    'can_reopen', p.hidden_at is not null and p.reopened_at is null, 'removed', p.removed_count,
    'course_id', case when p.course_id is not null and public.poll_course_json(p) is not null then p.course_id end,
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

-- 응답에 course 를 추가한다. 나머지는 20261202200000 과 같다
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
    'my_votes', v_mine, 'removed', v_poll.removed_count,
    'course', public.poll_course_json(v_poll),
    'voters', case when v_show then (select count(*) from public.poll_voters x where x.poll_id = v_poll.id) end,
    'options', public.poll_options_json(v_poll.id, v_show, false));
end;
$$;

-- 권한
revoke all on function public.poll_place_mark(public.places) from public, anon, authenticated, service_role;
revoke all on function public.poll_course_json(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.poll_course_unlink() from public, anon, authenticated, service_role;
revoke all on function public.poll_owner_json(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.set_poll_course(uuid, uuid, uuid[]) from public, anon, service_role;
grant execute on function public.set_poll_course(uuid, uuid, uuid[]) to authenticated;
revoke all on function public.poll_public_view(text, text) from public, anon, authenticated;
grant execute on function public.poll_public_view(text, text) to service_role;
