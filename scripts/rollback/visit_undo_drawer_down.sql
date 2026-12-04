-- 가 봤어요를 되돌릴 때 서랍 예정일을 보존하는 변경(20261204030000)을 되돌린다. 다른 되돌리기와 순서를 맞추지 않아도 된다.
-- 방문 전 예정일이 지워지며, 그 뒤에 가 봤어요를 되돌린 곳은 되돌린 날부터 38일을 센다. 이미 정한 예정일은 남는다.
-- 확인 값을 같은 세션에서 먼저 설정해야 실행된다: set lc.rollback = 'visit_undo_drawer';
begin;
do $$ begin
  if current_setting('lc.rollback', true) is distinct from 'visit_undo_drawer' then
    raise exception '되돌리기를 확인하지 않았다. 같은 세션에서 set lc.rollback = ''visit_undo_drawer''; 를 먼저 실행한다';
  end if;
end $$;
set local lock_timeout = '5s';

-- 20261202210000_bookmark_drawer.sql 의 정의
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

alter table public.places drop column drawer_before_visit;
commit;
