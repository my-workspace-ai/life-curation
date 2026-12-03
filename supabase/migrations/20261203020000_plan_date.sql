-- 약속 날짜와 링크 기간 (명세 docs/api-contract.md "약속 날짜", 설계 docs/product/prompt-poll.md 12절)
-- 20261203010000 뒤에 적용한다. 함수·앱보다 먼저 적용해도 예전 동작을 유지한다.
-- 정한 약속은 날짜 3일 뒤까지(만든 날부터 최대 104일), 나머지는 14일 동안 열린다. 이미 정한 투표는 날짜를 저장하거나 다시 정할 때 늘어난다.
-- 잠그는 순서는 set_poll_course 와 같다: drawer_rows_lock → courses → polls(id 순)
-- 오류: 비로그인·익명·정지 42501, 없음·남의 것 P0002 'NOT_FOUND', 상태·날짜가 맞지 않음 22023 'BAD_REQUEST'

-- plan_date_set = false 면 투표 날짜(poll_date)를 사용한다. true 이고 plan_date 가 null 이면 날짜를 비운 약속이다
alter table public.polls
  add column plan_date date,
  add column plan_date_set boolean not null default false,
  add constraint polls_plan_date_check check (plan_date_set or plan_date is null);

create or replace function public.poll_plan_date(p public.polls)
returns date
language sql
immutable
set search_path = ''
as $$ select case when p.plan_date_set then p.plan_date else p.poll_date end $$;

-- 고를 수 있는 마지막 날. 링크가 약속 날까지 열려 있어야 하므로 만든 날부터 103일을 넘지 않는다.
-- 계획 상태의 코스를 붙인 투표가 여럿이면 날짜가 함께 바뀌므로 가장 이른 날을 사용한다
create or replace function public.poll_plan_date_max(p public.polls)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select least(public.drawer_today() + 90, (p.created_at at time zone 'Asia/Seoul')::date + 103, (
    select (min(x.created_at) at time zone 'Asia/Seoul')::date + 103
    from public.polls x join public.courses c on c.id = x.course_id
    where x.course_id = p.course_id and x.id <> p.id and x.purge_at > now() and c.status = 'planned'))
$$;

-- 1. 정한 곳·날짜·코스가 바뀌면 만료를 다시 계산한다 ------------------------------------------------
-- 코스를 붙일 때 날짜가 없거나 따로 정하지 않았으면 코스 날짜를 약속 날짜로 사용한다. 고를 수 없는 코스 날짜(지났거나 마지막 날 이후)는 사용하지 않는다.
-- 날짜를 비우거나 정한 곳을 취소해도 바로 닫히지 않게 14일을 남기되 이전 만료보다 늘리지 않는다.
-- 이름 순서로 polls_course_unlink 다음에 실행된다
create or replace function public.poll_plan_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_course_date date;
  v_date date;
  v_keep timestamptz;
begin
  if new.course_id is not null and new.course_id is distinct from old.course_id then
    select c.course_date into v_course_date from public.courses c where c.id = new.course_id;
    if v_course_date between public.drawer_today() and public.poll_plan_date_max(new) and (not new.plan_date_set or new.plan_date is null) then
      new.plan_date := v_course_date;
      new.plan_date_set := true;
    end if;
  end if;
  if old.purge_at <= now()
     or (old.decided_position, old.plan_date, old.plan_date_set) is not distinct from (new.decided_position, new.plan_date, new.plan_date_set) then
    return new;
  end if;
  v_date := case when new.decided_position is not null then public.poll_plan_date(new) end;
  v_keep := least(old.purge_at, now() + case when v_date is null then interval '14 days' else interval '3 days' end);
  new.purge_at := least(new.created_at + interval '104 days',
    greatest(new.created_at + interval '14 days', (v_date + 4)::timestamp at time zone 'Asia/Seoul', v_keep));
  return new;
end;
$$;

create trigger polls_plan_changed before update on public.polls
  for each row execute function public.poll_plan_changed();

-- 붙은 코스가 계획 상태면 날짜를 약속 날짜와 맞춘다.
-- 붙일 때 약속 날짜가 없거나 지났으면 코스 날짜를 그대로 둔다 (다음에 어느 쪽에서든 날짜를 정하면 같아진다)
create or replace function public.poll_plan_sync_course()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.course_id is distinct from old.course_id and not coalesce(public.poll_plan_date(new) >= public.drawer_today(), false) then
    return new;
  end if;
  update public.courses c
     set course_date = public.poll_plan_date(new), updated_at = now()
   where c.id = new.course_id and c.user_id = new.user_id and c.status = 'planned'
     and c.course_date is distinct from public.poll_plan_date(new);
  return new;
end;
$$;

create trigger polls_plan_sync_course after update on public.polls
  for each row
  when (new.course_id is not null and (old.course_id, old.plan_date, old.plan_date_set) is distinct from (new.course_id, new.plan_date, new.plan_date_set))
  execute function public.poll_plan_sync_course();

-- 2. 날짜 저장 --------------------------------------------------------------------
create or replace function public.set_poll_date(p_poll_id uuid, p_date date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_course uuid;
  v_poll public.polls;
begin
  if not exists (select 1 from auth.users u where u.id = v_uid and not coalesce(u.is_anonymous, false)
                 and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())) then
    raise exception 'set_poll_date: 로그인 필요' using errcode = '42501';
  end if;
  perform public.drawer_rows_lock(v_uid);
  select p.course_id into v_course from public.polls p where p.id = p_poll_id and p.user_id = v_uid;
  -- 계획 상태의 코스만 날짜를 함께 바꾼다 (같은 코스를 붙인 다른 투표도 같은 날짜가 된다)
  perform 1 from public.courses c where c.id = v_course and c.user_id = v_uid and c.status = 'planned' for no key update;
  if not found then
    v_course := null;
  end if;
  perform 1 from public.polls p where p.user_id = v_uid and (p.id = p_poll_id or p.course_id = v_course) order by p.id for update;
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now();
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.hidden_at is not null or v_poll.decided_position is null or not public.poll_is_closed(v_poll)
     or p_date < public.drawer_today() or p_date > public.poll_plan_date_max(v_poll) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.polls p set plan_date = p_date, plan_date_set = true
   where p.user_id = v_uid and (p.id = p_poll_id or (p.course_id = v_course and v_poll.course_id = v_course));
  select * into v_poll from public.polls p where p.id = p_poll_id;
  return public.poll_owner_json(v_poll);
end;
$$;

-- 계획 상태의 본인 코스. 붙인 투표가 있으면 약속 날짜도 바꾼다
create or replace function public.set_course_date(p_course_id uuid, p_date date)
returns public.courses
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.courses;
begin
  if not exists (select 1 from auth.users u where u.id = v_uid and not coalesce(u.is_anonymous, false)
                 and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())) then
    raise exception 'set_course_date: 로그인 필요' using errcode = '42501';
  end if;
  perform public.drawer_rows_lock(v_uid);
  select * into v_row from public.courses c where c.id = p_course_id and c.user_id = v_uid for no key update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform 1 from public.polls p where p.course_id = p_course_id and p.user_id = v_uid order by p.id for update;
  if v_row.status <> 'planned' or p_date < public.drawer_today() or p_date > public.drawer_today() + 90
     or exists (select 1 from public.polls p where p.course_id = p_course_id and p.purge_at > now() and p_date > public.poll_plan_date_max(p)) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.courses c set course_date = p_date, updated_at = now() where c.id = p_course_id;
  update public.polls p set plan_date = p_date, plan_date_set = true where p.course_id = p_course_id and p.user_id = v_uid;
  select * into v_row from public.courses c where c.id = p_course_id;
  return v_row;
end;
$$;

-- 3. 서랍: 정한 곳은 약속 날짜까지. 날짜가 앞당겨지거나 비면 여유 7일을 남긴다 --------------------------------
create or replace function public.drawer_poll_until(p public.polls, p_position integer)
returns date
language sql
stable
set search_path = ''
as $$
  select least(
    case
      when p.closed_at is null then greatest(p.poll_date, (p.closes_at at time zone 'Asia/Seoul')::date)
      when p.decided_position = p_position then coalesce(public.poll_plan_date(p), (p.closed_at at time zone 'Asia/Seoul')::date + 14)
      else (p.closed_at at time zone 'Asia/Seoul')::date
    end,
    (p.hidden_at at time zone 'Asia/Seoul')::date)
$$;

drop trigger drawer_poll_updated on public.polls;
create trigger drawer_poll_updated after update on public.polls
  for each row
  when ((old.poll_date, old.closes_at, old.closed_at, old.decided_position, old.hidden_at, old.plan_date, old.plan_date_set)
        is distinct from (new.poll_date, new.closes_at, new.closed_at, new.decided_position, new.hidden_at, new.plan_date, new.plan_date_set))
  execute function public.drawer_poll_changed();

create or replace function public.drawer_course_date_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old date := public.drawer_course_until(old);
begin
  if public.drawer_course_until(new) < v_old then
    perform public.drawer_hold_ended(old.user_id,
      (select array_agg(s.place_id) from public.course_stops s where s.course_id = old.id and s.place_id is not null), v_old);
  end if;
  return new;
end;
$$;

create trigger drawer_course_date_changed after update on public.courses
  for each row when (old.course_date is distinct from new.course_date and old.status = new.status)
  execute function public.drawer_course_date_changed();

-- 4. 응답 -----------------------------------------------------------------------
-- 코스 날짜는 약속 날짜를 사용한다. 나머지는 20261203010000 과 같다
create or replace function public.poll_course_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'date', public.poll_plan_date(p), 'transport', c.transport, 'total_distance_m', c.total_distance_m,
    'stops', (select jsonb_agg(jsonb_build_object(
        'slot', s.slot, 'place_name', s.place_name, 'address', s.address,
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

-- plan_date(약속 날짜)와 plan_date_max 를 추가한다. date 는 처음 투표 날짜 그대로다
create or replace function public.poll_owner_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'token', p.token, 'region', p.region_label, 'date', p.poll_date, 'kind', p.kind,
    'plan_date', public.poll_plan_date(p), 'plan_date_max', public.poll_plan_date_max(p),
    'created_at', p.created_at, 'closes_at', p.closes_at, 'purge_at', p.purge_at,
    'closed', public.poll_is_closed(p), 'decided', p.decided_position, 'hidden', p.hidden_at is not null,
    'can_reopen', p.hidden_at is not null and p.reopened_at is null, 'removed', p.removed_count,
    'course_id', case when p.course_id is not null and public.poll_course_json(p) is not null then p.course_id end,
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

-- date 를 약속 날짜로 바꾸고 plan_date(정한 투표만)를 추가한다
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
    'region', v_poll.region_label, 'date', public.poll_plan_date(v_poll), 'kind', v_poll.kind,
    'plan_date', case when v_poll.decided_position is not null and public.poll_is_closed(v_poll) then public.poll_plan_date(v_poll) end,
    'closes_at', v_poll.closes_at, 'closed', public.poll_is_closed(v_poll), 'decided', v_poll.decided_position,
    'my_votes', v_mine, 'removed', v_poll.removed_count,
    'course', public.poll_course_json(v_poll),
    'voters', case when v_show then (select count(*) from public.poll_voters x where x.poll_id = v_poll.id) end,
    'options', public.poll_options_json(v_poll.id, v_show, false));
end;
$$;

-- 5. 권한 ------------------------------------------------------------------------
revoke all on function public.poll_plan_date(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.poll_plan_date_max(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.poll_plan_changed() from public, anon, authenticated, service_role;
revoke all on function public.poll_plan_sync_course() from public, anon, authenticated, service_role;
revoke all on function public.drawer_course_date_changed() from public, anon, authenticated, service_role;
revoke all on function public.drawer_poll_until(public.polls, integer) from public, anon, authenticated;
revoke all on function public.poll_course_json(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.poll_owner_json(public.polls) from public, anon, authenticated, service_role;
revoke all on function public.poll_public_view(text, text) from public, anon, authenticated;
grant execute on function public.poll_public_view(text, text) to service_role;
revoke all on function public.set_poll_date(uuid, date) from public, anon, service_role;
revoke all on function public.set_course_date(uuid, date) from public, anon, service_role;
grant execute on function public.set_poll_date(uuid, date) to authenticated;
grant execute on function public.set_course_date(uuid, date) to authenticated;
