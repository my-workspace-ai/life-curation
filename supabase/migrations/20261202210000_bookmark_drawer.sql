-- 서랍 (설계 docs/product/bookmark-drawer.md, 명세 docs/api-contract.md "서랍")
-- 서버는 장소마다 서랍으로 내릴 예정일(drawer_on, 한국 날짜)만 정한다. 지금 서랍에 있는지는 앱이 예정일과 멈춤 사유로 계산한다.
--   drawer_on null = 예정 없음 (가 봤어요, 나중에 갈 곳, 아직 서랍을 시작하지 않은 회원)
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
-- 수치는 app/src/lib/fading.ts DRAWER_RULES 와 같다 (테스트가 비교): 38일, 하루 5곳, 유예 14일, 다시 계산할 때 최소 7일
create or replace function public.drawer_today()
returns date
language sql
stable
set search_path = ''
as $$ select (now() at time zone 'Asia/Seoul')::date $$;

-- p_from 이후로 그 회원의 예정이 5곳보다 적은 첫 날. 3년 안에 빈 날이 없으면 p_from
create or replace function public.next_drawer_day(p_user_id uuid, p_from date)
returns date
language sql
volatile
set search_path = ''
as $$
  select coalesce((
    select d.day
    from (select p_from + i as day from generate_series(0, 1095) i) d
    where (select count(*) from public.places pl where pl.user_id = p_user_id and pl.drawer_on = d.day) < 5
    order by d.day
    limit 1
  ), p_from)
$$;

revoke all on function public.drawer_today() from public, anon, authenticated;
revoke all on function public.next_drawer_day(uuid, date) from public, anon, authenticated;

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
  new.drawer_on := case when v_started then public.next_drawer_day(new.user_id, public.drawer_today() + 38) end;
  return new;
end;
$$;

revoke all on function public.places_schedule_drawer() from public, anon, authenticated;

create trigger places_schedule_drawer
  before insert or update of visited_at, later_at on public.places
  for each row execute function public.places_schedule_drawer();

-- 4. 서랍 시작 ---------------------------------------------------------------------
-- 앱이 내 장소를 읽다가 예정일 없는 장소를 보면 부른다. 여러 번 불러도 시작 시각은 바뀌지 않는다.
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
  r record;
begin
  if v_uid is null then
    raise exception 'start_drawer: 로그인 필요' using errcode = '42501';
  end if;
  insert into public.user_profiles (user_id) values (v_uid) on conflict on constraint user_profiles_pkey do nothing;
  -- 두 기기가 동시에 불러도 한 번만 배정한다
  perform 1 from public.user_profiles p where p.user_id = v_uid for update;
  update public.user_profiles p set drawer_started_at = now() where p.user_id = v_uid and p.drawer_started_at is null;
  select p.drawer_started_at into v_started from public.user_profiles p where p.user_id = v_uid;

  for r in
    select pl.id, (coalesce(pl.fade_from, pl.created_at) at time zone 'Asia/Seoul')::date as base_day
    from public.places pl
    where pl.user_id = v_uid and pl.drawer_on is null and pl.visited_at is null and pl.later_at is null
    order by coalesce(pl.fade_from, pl.created_at), pl.id
  loop
    update public.places pl
       set drawer_on = public.next_drawer_day(
             v_uid, greatest(r.base_day + 38, (v_started at time zone 'Asia/Seoul')::date + 14, v_today + 7))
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
  r record;
begin
  if v_uid is null then
    raise exception 'take_out_places: 로그인 필요' using errcode = '42501';
  end if;
  if p_place_ids is null or cardinality(p_place_ids) not between 1 and 1000 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;

  update public.places pl
     set drawer_on = null
   where pl.user_id = v_uid and pl.id = any (p_place_ids) and pl.visited_at is null and pl.later_at is null;

  for r in
    select pl.id as place_id from public.places pl
    where pl.user_id = v_uid and pl.id = any (p_place_ids) and pl.visited_at is null and pl.later_at is null
    order by pl.created_at desc, pl.id
  loop
    return query
      update public.places pl
         set fade_from = now(), drawer_on = public.next_drawer_day(v_uid, v_day)
       where pl.id = r.place_id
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
-- 장소마다 시듦을 멈추는 마지막 날(until_on, 한국 날짜). 약속이 끝나고 7일이 지난 것은 뺀다.
--   course: 진행 중이거나 날짜가 정해진 코스는 그날까지, 날짜가 없으면 만든 날부터 30일
--   poll: 열린 투표는 마감·약속 날짜까지, 정해진 곳은 약속 날짜까지 (날짜가 없으면 정한 뒤 14일)
-- 투표 테이블은 20261202200000_prompt_polls.sql 이 적용된 서버에만 있다.
-- 친구와 겹친 곳(빌드 9)은 여기에 kind 를 추가한다. 앱은 모르는 kind 도 약속으로 본다.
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
  select h.place_id, 'course'::text, max(h.until_on)
  from (
    select s.place_id,
           case
             when c.status = 'active' then greatest(c.course_date, v_today)
             else coalesce(c.course_date, (c.created_at at time zone 'Asia/Seoul')::date + 30)
           end as until_on
    from public.course_stops s
    join public.courses c on c.id = s.course_id
    where c.user_id = v_uid and s.place_id is not null and c.status in ('planned', 'active')
  ) h
  where h.until_on >= v_today - 7
  group by h.place_id;

  if to_regclass('public.polls') is null or to_regclass('public.poll_options') is null then
    return;
  end if;
  -- 투표 테이블의 열이 바뀌어도 코스로 멈춘 장소는 돌려준다
  begin
    return query execute $q$
      select h.place_id, 'poll'::text, max(h.until_on)
      from (
        select o.place_id,
               case
                 when p.closed_at is null then greatest(p.poll_date, (p.closes_at at time zone 'Asia/Seoul')::date)
                 when p.decided_position = o.position then coalesce(p.poll_date, (p.closed_at at time zone 'Asia/Seoul')::date + 14)
               end as until_on
        from public.poll_options o
        join public.polls p on p.id = o.poll_id
        where p.user_id = $1 and o.place_id is not null and p.hidden_at is null
      ) h
      where h.until_on >= $2 - 7
      group by h.place_id
    $q$ using v_uid, v_today;
  exception when undefined_column or undefined_table then
    return;
  end;
end;
$$;

-- 8. 권한 ------------------------------------------------------------------------
revoke all on function public.start_drawer() from public, anon;
revoke all on function public.take_out_places(uuid[]) from public, anon;
revoke all on function public.set_place_later(uuid, boolean) from public, anon;
revoke all on function public.drawer_holds() from public, anon;
grant execute on function public.start_drawer() to authenticated;
grant execute on function public.take_out_places(uuid[]) to authenticated;
grant execute on function public.set_place_later(uuid, boolean) to authenticated;
grant execute on function public.drawer_holds() to authenticated;
