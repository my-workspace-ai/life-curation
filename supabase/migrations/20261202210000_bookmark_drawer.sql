-- 서랍 (설계 docs/product/bookmark-drawer.md, 명세 docs/api-contract.md "서랍")
-- 서버는 장소마다 서랍으로 내릴 예정일(drawer_on, 한국 날짜)만 정한다. 지금 서랍에 있는지는 앱이 예정일과 멈춤 사유로 계산한다.
--   drawer_on null = 예정 없음 (가 봤어요, 나중에 갈 곳, 아직 서랍을 시작하지 않은 회원)
-- 투표(20261202200000_prompt_polls.sql)를 먼저 적용해야 한다. 없으면 이 파일의 적용이 실패한다.
-- 장소를 지우거나 숨기지 않는다. 변경은 아래 함수로만 하고 테이블 update 권한은 주지 않는다.
-- 오류: 로그인 필요 42501, 입력 형식 22023 'BAD_REQUEST', 없음·남의 것 P0002 'NOT_FOUND'

-- 1. 컬럼 ------------------------------------------------------------------------
-- fade_from: 시듦을 다시 센 시각. null이면 created_at부터 센다
alter table public.places
  add column fade_from timestamptz,
  add column later_at timestamptz,
  add column drawer_on date;

create index places_user_drawer_idx on public.places (user_id, drawer_on) where drawer_on is not null;

-- 회원이 서랍이 있는 앱으로 내 장소를 처음 연 시각. 그 전에는 아무것도 서랍으로 내리지 않는다
alter table public.user_profiles add column drawer_started_at timestamptz;

-- 2. 예정일 계산 -------------------------------------------------------------------
-- 수치는 app/src/lib/fading.ts DRAWER_RULES 와 같다 (테스트가 비교): 38일, 하루 5곳, 유예 14일, 뒤늦게 배정할 때 최소 8일, 약속 뒤 7일
create or replace function public.drawer_today()
returns date
language sql
stable
set search_path = ''
as $$ select (now() at time zone 'Asia/Seoul')::date $$;

-- p_from 이후로 그 회원의 예정이 5곳보다 적은 첫 날. 3년 안에 빈 날이 없으면 p_from. p_except 는 세지 않는다 (곧 다시 정할 장소)
create or replace function public.next_drawer_day(p_user_id uuid, p_from date, p_except uuid[] default '{}')
returns date
language sql
volatile
set search_path = ''
as $$
  select coalesce((
    select d.day
    from (select p_from + i as day from generate_series(0, 1095) i) d
    where (select count(*) from public.places pl where pl.user_id = p_user_id and pl.drawer_on = d.day and pl.id <> all (p_except)) < 5
    order by d.day
    limit 1
  ), p_from)
$$;

-- 같은 회원이 동시에 저장하거나 꺼내도 하루 5곳을 넘지 않게 예정일을 한 번에 하나씩 정한다.
-- 잠그는 순서: drawer_rows_lock → places 행 → drawer_lock. 이 잠금을 얻은 뒤에는 새 행을 잠그지 않는다
create or replace function public.drawer_lock(p_user_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('drawer:' || p_user_id::text, 0)) $$;

-- 한 회원의 장소 여러 곳을 잠그는 작업(꺼내기, 시작, 게시물·장소 삭제, 장소 수정, 투표·코스 만들기)을 한 번에 하나씩 처리한다.
-- 같은 장소들을 서로 다른 순서로 잠그면 교착이 생기므로 places 행을 잠그기 전에 부른다
create or replace function public.drawer_rows_lock(p_user_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('drawer-rows:' || p_user_id::text, 0)) $$;

revoke all on function public.drawer_rows_lock(uuid) from public, anon, authenticated;
revoke all on function public.drawer_today() from public, anon, authenticated;
revoke all on function public.drawer_lock(uuid) from public, anon, authenticated;
revoke all on function public.next_drawer_day(uuid, date, uuid[]) from public, anon, authenticated;

-- 3. 저장·가 봤어요·나중에 갈 곳에 맞춰 예정일 갱신 -------------------------------------------
create or replace function public.places_schedule_drawer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_started boolean;
begin
  if new.visited_at is not null or new.later_at is not null then
    new.drawer_on := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.visited_at is null and old.later_at is null then
    return new;
  end if;

  select p.drawer_started_at is not null into v_started from public.user_profiles p where p.user_id = new.user_id;
  if tg_op = 'UPDATE' then
    new.fade_from := now();
  end if;
  new.drawer_on := null;
  if v_started then
    perform public.drawer_lock(new.user_id);
    new.drawer_on := public.next_drawer_day(new.user_id, public.drawer_today() + 38);
  end if;
  return new;
end;
$$;

revoke all on function public.places_schedule_drawer() from public, anon, authenticated;

create trigger places_schedule_drawer
  before insert or update of visited_at, later_at on public.places
  for each row execute function public.places_schedule_drawer();

-- 4. 서랍 시작 ---------------------------------------------------------------------
-- 앱이 내 장소 목록을 읽다가 예정일 없는 장소를 보면 부른다. 여러 번 불러도 시작 시각은 바뀌지 않는다.
-- 뒤늦게 배정하는 곳은 8일 뒤부터다. 7일이면 목요일 19시가 지난 뒤 배정한 곳이 주간 알림 없이 내려간다.
-- 이미 저장해 둔 장소는 시작한 날부터 14일 뒤에, 오래 저장한 순서로 하루 5곳씩 내린다.
create or replace function public.start_drawer()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_started timestamptz;
  v_today date := public.drawer_today();
  v_ids uuid[];
  r record;
begin
  if v_uid is null then
    raise exception 'start_drawer: 로그인 필요' using errcode = '42501';
  end if;
  insert into public.user_profiles (user_id) values (v_uid) on conflict on constraint user_profiles_pkey do nothing;
  perform public.drawer_rows_lock(v_uid);
  -- 두 기기가 동시에 불러도 한 번만 배정한다
  perform 1 from public.user_profiles p where p.user_id = v_uid for update;
  update public.user_profiles p set drawer_started_at = now() where p.user_id = v_uid and p.drawer_started_at is null;
  select p.drawer_started_at into v_started from public.user_profiles p where p.user_id = v_uid;

  -- 잠근 장소에만 배정한다. 그사이 저장해 예정일이 없는 곳은 다음에 부를 때 배정한다
  select array_agg(x.id) into v_ids from (
    select pl.id from public.places pl
    where pl.user_id = v_uid and pl.drawer_on is null and pl.visited_at is null and pl.later_at is null
    order by pl.id for no key update
  ) x;
  perform public.drawer_lock(v_uid);
  for r in
    select pl.id, (coalesce(pl.fade_from, pl.created_at) at time zone 'Asia/Seoul')::date as base_day
    from public.places pl
    where pl.id = any (v_ids)
    order by coalesce(pl.fade_from, pl.created_at), pl.id
  loop
    update public.places pl
       set drawer_on = public.next_drawer_day(
             v_uid, greatest(r.base_day + 38, (v_started at time zone 'Asia/Seoul')::date + 14, v_today + 8))
     where pl.id = r.id;
  end loop;
  return v_started;
end;
$$;

-- 5. 다시 꺼내기 -------------------------------------------------------------------
-- 시듦을 처음부터 다시 센다. 한꺼번에 꺼내도 다시 내려갈 때는 하루 5곳씩 나눈다.
-- 남의 장소·없는 장소·가 봤어요·나중에 갈 곳은 건너뛴다. 바뀐 장소만 돌려준다.
create or replace function public.take_out_places(p_place_ids uuid[])
returns table (id uuid, fade_from timestamptz, drawer_on date)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := public.drawer_today() + 38;
  v_ids uuid[];
begin
  if v_uid is null then
    raise exception 'take_out_places: 로그인 필요' using errcode = '42501';
  end if;
  if p_place_ids is null or cardinality(p_place_ids) not between 1 and 1000 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;

  perform public.drawer_rows_lock(v_uid);
  perform 1 from public.places pl where pl.user_id = v_uid and pl.id = any (p_place_ids) order by pl.id for no key update;
  perform public.drawer_lock(v_uid);
  select array_agg(pl.id order by pl.created_at desc, pl.id) into v_ids from public.places pl
   where pl.user_id = v_uid and pl.id = any (p_place_ids) and pl.visited_at is null and pl.later_at is null;
  -- 같은 트랜잭션에서 행을 두 번 고치면 외래 키를 다시 검사하느라 게시물 행을 기다려 삭제와 교착이 생기므로 한 번만 고친다
  for i in 1 .. coalesce(cardinality(v_ids), 0) loop
    return query
      update public.places pl
         set fade_from = now(), drawer_on = public.next_drawer_day(v_uid, v_day, v_ids[i:])
       where pl.id = v_ids[i]
      returning pl.id, pl.fade_from, pl.drawer_on;
  end loop;
end;
$$;

-- 6. 나중에 갈 곳 -------------------------------------------------------------------
create or replace function public.set_place_later(p_place_id uuid, p_later boolean)
returns table (id uuid, fade_from timestamptz, later_at timestamptz, drawer_on date)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'set_place_later: 로그인 필요' using errcode = '42501';
  end if;
  if p_place_id is null or p_later is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  return query
    update public.places pl
       set later_at = case when p_later then coalesce(pl.later_at, now()) else null end
     where pl.id = p_place_id and pl.user_id = v_uid
    returning pl.id, pl.fade_from, pl.later_at, pl.drawer_on;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
end;
$$;

-- 7. 약속에 들어간 곳 -----------------------------------------------------------------
-- 장소마다 시듦을 멈추는 마지막 날(until_on, 한국 날짜). 앱은 그날부터 7일 뒤에 내린다. 7일이 지난 약속은 돌려주지 않는다.
--   course: 코스 날짜까지. 날짜가 없으면 만든 날부터 30일이며, 다녀왔으면 다녀온 날까지다
--   poll: 열린 투표는 마감·약속 날짜까지, 정해진 곳은 약속 날짜까지 (날짜가 없으면 마감한 뒤 14일),
--         떨어진 후보는 마감한 날까지, 신고로 숨긴 투표는 숨긴 날까지
--   ended: 지우거나 짧아져 더 남아 있지 않은 약속 (drawer_ended_holds). 멈추지는 않고 끝난 날부터 7일 여유만 준다
-- 친구와 겹친 곳(빌드 9)은 여기에 kind 를 추가한다. 앱은 모르는 kind 도 약속으로 처리한다.

-- 다녀온 날은 상태를 바꾼 날(updated_at)이다. 공개 설정도 updated_at 을 바꾸므로 만든 날부터 30일을 넘기지 않는다
create or replace function public.drawer_course_until(c public.courses)
returns date
language sql
stable
set search_path = ''
as $$
  select coalesce(c.course_date, case c.status
    when 'active' then (c.activated_at at time zone 'Asia/Seoul')::date
    when 'done' then least((c.updated_at at time zone 'Asia/Seoul')::date, (c.created_at at time zone 'Asia/Seoul')::date + 30)
    else (c.created_at at time zone 'Asia/Seoul')::date + 30
  end)
$$;

create or replace function public.drawer_poll_until(p public.polls, p_position integer)
returns date
language sql
stable
set search_path = ''
as $$
  select least(
    case
      when p.closed_at is null then greatest(p.poll_date, (p.closes_at at time zone 'Asia/Seoul')::date)
      when p.decided_position = p_position then coalesce(p.poll_date, (p.closed_at at time zone 'Asia/Seoul')::date + 14)
      else (p.closed_at at time zone 'Asia/Seoul')::date
    end,
    (p.hidden_at at time zone 'Asia/Seoul')::date)
$$;

-- 일찍 끝난 약속의 기록. 약속을 지우거나 줄일 때 places 행을 고치면 장소 삭제·꺼내기와 교착이 생기므로 여기에 저장한다.
-- 다른 요청을 기다리지 않도록 외래 키와 고유 키를 두지 않고, 추가만 하며, 지울 때는 잠긴 행을 건너뛴다.
-- 회원 id 없이 장소 id와 날짜만 적는다. 장소를 지우면 함께 지우고, 여유 7일이 지난 기록은 다음 기록을 남길 때 지운다
create table public.drawer_ended_holds (
  id bigint generated always as identity primary key,
  place_id uuid not null,
  until_on date not null
);
create index drawer_ended_holds_place_idx on public.drawer_ended_holds (place_id, until_on);
create index drawer_ended_holds_until_idx on public.drawer_ended_holds (until_on);
alter table public.drawer_ended_holds enable row level security;
revoke all on table public.drawer_ended_holds from public, anon, authenticated, service_role;

-- 약속이 끝난 날: 오늘, 이미 끝났으면 끝난 날. 여유 7일이 지난 약속은 적지 않는다
create or replace function public.drawer_hold_ended(p_user_id uuid, p_place_ids uuid[], p_until date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.drawer_today();
  v_until date := least(p_until, v_today);
begin
  -- 탈퇴로 함께 지워지는 중이면 적지 않는다
  if v_until is null or v_until <= v_today - 7 or p_place_ids is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    return;
  end if;
  insert into public.drawer_ended_holds (place_id, until_on)
  select distinct x.place_id, v_until from unnest(p_place_ids) as x (place_id)
  where x.place_id is not null
    and not exists (select 1 from public.drawer_ended_holds e where e.place_id = x.place_id and e.until_on >= v_until);
  delete from public.drawer_ended_holds e where e.id in (
    select o.id from public.drawer_ended_holds o where o.until_on < v_today - 7 order by o.until_on limit 50 for update skip locked);
end;
$$;

create or replace function public.drawer_place_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.drawer_ended_holds e where e.id in (
    select o.id from public.drawer_ended_holds o where o.place_id = old.id for update skip locked);
  return old;
end;
$$;

create trigger drawer_place_deleted after delete on public.places
  for each row execute function public.drawer_place_deleted();

-- 코스를 지울 때. 칸(course_stops)이 남아 있는 before 에서 읽는다
create or replace function public.drawer_course_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.drawer_hold_ended(old.user_id,
    (select array_agg(s.place_id) from public.course_stops s where s.course_id = old.id and s.place_id is not null),
    public.drawer_course_until(old));
  return old;
end;
$$;

create trigger drawer_course_deleted before delete on public.courses
  for each row execute function public.drawer_course_deleted();

-- 투표를 지우거나, 마감·결정 변경·숨김으로 약속이 짧아질 때.
-- 후보를 지워 1곳만 남은 투표가 자동으로 마감될 때도 실행되므로 남은 후보도 7일을 받는다
create or replace function public.drawer_poll_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_old date;
begin
  for r in select o.place_id, o.position from public.poll_options o where o.poll_id = old.id and o.place_id is not null loop
    v_old := public.drawer_poll_until(old, r.position);
    if tg_op = 'DELETE' or public.drawer_poll_until(new, r.position) < v_old then
      perform public.drawer_hold_ended(old.user_id, array[r.place_id], v_old);
    end if;
  end loop;
  return case when tg_op = 'UPDATE' then new else old end;
end;
$$;

create trigger drawer_poll_deleted before delete on public.polls
  for each row execute function public.drawer_poll_changed();
create trigger drawer_poll_updated after update on public.polls
  for each row
  when ((old.poll_date, old.closes_at, old.closed_at, old.decided_position, old.hidden_at)
        is distinct from (new.poll_date, new.closes_at, new.closed_at, new.decided_position, new.hidden_at))
  execute function public.drawer_poll_changed();

-- 장소 이름·주소·위치를 고쳐 후보에서 빠질 때(20261202200000 6절). 투표를 지울 때는 투표 행이 먼저 없어지므로 위 트리거가 기록한다
create or replace function public.drawer_poll_option_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls;
begin
  select * into v_poll from public.polls p where p.id = old.poll_id;
  if found then
    perform public.drawer_hold_ended(v_poll.user_id, array[old.place_id], public.drawer_poll_until(v_poll, old.position));
  end if;
  return old;
end;
$$;

create trigger drawer_poll_option_deleted before delete on public.poll_options
  for each row when (old.place_id is not null)
  execute function public.drawer_poll_option_deleted();

-- 잠금 순서 -----------------------------------------------------------------------
-- 장소 수정·삭제와 게시물 삭제. 행 트리거는 before 여도 그 행을 잠근 뒤에 실행되므로 문장 트리거로 만든다
create or replace function public.places_drawer_rows_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    perform public.drawer_rows_lock(auth.uid());
  end if;
  return null;
end;
$$;

create trigger places_drawer_rows_lock before delete or update of place_name, address, category, lat, lng on public.places
  for each statement execute function public.places_drawer_rows_lock();
create trigger posts_drawer_rows_lock before delete on public.posts
  for each statement execute function public.places_drawer_rows_lock();

-- 투표와 코스를 만들 때는 넣을 장소를 잠그기 전에 잠금을 얻는다.
-- after insert 라 회원 외래 키 검사(RI_ 트리거가 이름 순으로 먼저)가 회원 행을 잠근 뒤에 실행된다. 순서가 반대면 탈퇴와 교착이 생긴다
create or replace function public.drawer_owner_rows_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.drawer_rows_lock(new.user_id);
  return new;
end;
$$;

create trigger polls_drawer_rows_lock after insert on public.polls
  for each row execute function public.drawer_owner_rows_lock();
create trigger courses_drawer_rows_lock after insert on public.courses
  for each row execute function public.drawer_owner_rows_lock();

-- 탈퇴는 auth.uid() 가 없고 후보 행을 투표 행보다 먼저 바꾼다. 다른 작업과 순서가 같도록 첫 게시물에서 잠금과 투표 행을 먼저 얻는다
create or replace function public.posts_drawer_owner_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from auth.users u where u.id = old.user_id) then
    perform public.drawer_rows_lock(old.user_id);
    perform 1 from public.polls p where p.user_id = old.user_id order by p.id for update;
  end if;
  return old;
end;
$$;

create trigger posts_drawer_owner_deleted before delete on public.posts
  for each row execute function public.posts_drawer_owner_deleted();

-- 장소의 종류를 고치는 트리거는 투표 행을 잠그지 않고 후보 행을 바꾼다. 투표 삭제와 순서가 같도록 투표 행을 먼저 잠근다
-- (이름 순으로 실행되므로 places_forget_* 보다 앞선다)
create or replace function public.places_drawer_lock_polls()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.polls p
   where exists (select 1 from public.poll_options o where o.poll_id = p.id and o.place_id = old.id)
   order by p.id for update;
  return new;
end;
$$;

create trigger places_drawer_lock_polls after update of category on public.places
  for each row when (old.category is distinct from new.category)
  execute function public.places_drawer_lock_polls();

create or replace function public.drawer_holds()
returns table (place_id uuid, kind text, until_on date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := public.drawer_today();
begin
  if v_uid is null then
    raise exception 'drawer_holds: 로그인 필요' using errcode = '42501';
  end if;
  return query
  select h.place_id, h.kind, max(h.until_on)
  from (
    select s.place_id, 'course'::text as kind, public.drawer_course_until(c) as until_on
    from public.course_stops s join public.courses c on c.id = s.course_id
    where c.user_id = v_uid and s.place_id is not null
    union all
    select o.place_id, 'poll', public.drawer_poll_until(p, o.position)
    from public.poll_options o join public.polls p on p.id = o.poll_id
    where p.user_id = v_uid and o.place_id is not null
    union all
    select e.place_id, 'ended', e.until_on
    from public.drawer_ended_holds e join public.places pl on pl.id = e.place_id
    where pl.user_id = v_uid and e.until_on >= v_today - 7
  ) h
  group by h.place_id, h.kind
  having max(h.until_on) >= v_today - 7;
end;
$$;

revoke all on function public.drawer_course_until(public.courses) from public, anon, authenticated;
revoke all on function public.drawer_poll_until(public.polls, integer) from public, anon, authenticated;
revoke all on function public.drawer_hold_ended(uuid, uuid[], date) from public, anon, authenticated;
revoke all on function public.drawer_place_deleted() from public, anon, authenticated;
revoke all on function public.drawer_course_deleted() from public, anon, authenticated;
revoke all on function public.drawer_poll_changed() from public, anon, authenticated;
revoke all on function public.drawer_poll_option_deleted() from public, anon, authenticated;
revoke all on function public.places_drawer_rows_lock() from public, anon, authenticated;
revoke all on function public.drawer_owner_rows_lock() from public, anon, authenticated;
revoke all on function public.posts_drawer_owner_deleted() from public, anon, authenticated;
revoke all on function public.places_drawer_lock_polls() from public, anon, authenticated;

-- 8. 권한 ------------------------------------------------------------------------
revoke all on function public.start_drawer() from public, anon;
revoke all on function public.take_out_places(uuid[]) from public, anon;
revoke all on function public.set_place_later(uuid, boolean) from public, anon;
revoke all on function public.drawer_holds() from public, anon;
grant execute on function public.start_drawer() to authenticated;
grant execute on function public.take_out_places(uuid[]) to authenticated;
grant execute on function public.set_place_later(uuid, boolean) to authenticated;
grant execute on function public.drawer_holds() to authenticated;
