-- 가 봤어요를 되돌리면 서랍 예정일을 방문 전으로 되돌린다 (명세 docs/api-contract.md "서랍")
-- 나중에 갈 곳을 해제하면 전과 같이 해제한 때부터 센다. 저장·꺼내기·서랍 시작은 바꾸지 않는다.

-- 가 봤어요를 누를 때의 예정일. 예정이 없었거나 이 파일을 적용하기 전의 기록이면 null
alter table public.places add column drawer_before_visit date;

create or replace function public.places_schedule_drawer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_started timestamptz;
  v_today date := public.drawer_today();
  v_saved date;
  v_day date;
begin
  if tg_op = 'UPDATE' then
    if old.later_at is not null and new.later_at is null then
      new.fade_from := now();
    end if;
    if old.visited_at is null and new.visited_at is not null then
      new.drawer_before_visit := old.drawer_on;
    end if;
    -- 나중에 갈 곳으로 바꾸면 그 전의 예정일로 돌아가지 않는다
    if new.later_at is not null then
      new.drawer_before_visit := null;
    end if;
  end if;

  if new.visited_at is not null or new.later_at is not null then
    new.drawer_on := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.visited_at is null and old.later_at is null then
    return new;
  end if;

  v_saved := new.drawer_before_visit;
  new.drawer_before_visit := null;
  new.drawer_on := null;
  select p.drawer_started_at into v_started from public.user_profiles p where p.user_id = new.user_id;
  if v_started is null then
    return new;
  end if;

  v_day := v_today + 38;
  if tg_op = 'UPDATE' and old.visited_at is not null then
    if v_saved > v_today or v_saved <= (old.visited_at at time zone 'Asia/Seoul')::date then
      v_day := v_saved;
    elsif v_saved is not null then
      -- 다녀온 곳으로 둔 동안 예정일이 지났다. 알림 없이 내려가지 않게 뒤늦게 배정할 때와 같은 여유를 준다
      v_day := v_today + 8;
    else
      v_day := greatest((coalesce(new.fade_from, new.created_at) at time zone 'Asia/Seoul')::date + 38,
                        (v_started at time zone 'Asia/Seoul')::date + 14, v_today + 8);
    end if;
  end if;
  -- 이미 서랍에 있던 곳은 그 날짜 그대로, 앞날은 하루 5곳을 넘지 않게
  if v_day > v_today then
    perform public.drawer_lock(new.user_id);
    v_day := public.next_drawer_day(new.user_id, v_day);
  end if;
  new.drawer_on := v_day;
  return new;
end;
$$;

revoke all on function public.places_schedule_drawer() from public, anon, authenticated;
