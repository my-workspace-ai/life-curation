-- 담았어요 표시와 연결 요청(20261204040000)을 되돌린다. plan_lifecycle_down.sql 보다 먼저 실행한다 (plan_lifecycle_down.sql 은 이 되돌리기를 하지 않았으면 멈춘다).
-- 담았다고 알리는 동의와 연결 요청이 모두 지워지며 복구할 수 없다. 담은 코스와 이미 이은 연결은 남는다. polls 함수와 앱은 이 마이그레이션이 없는 서버로 동작한다.
-- 확인 값을 같은 세션에서 먼저 설정해야 실행된다: set lc.rollback = 'saved_mark_connect';
begin;
do $$ begin
  if current_setting('lc.rollback', true) is distinct from 'saved_mark_connect' then
    raise exception '되돌리기를 확인하지 않았다. 같은 세션에서 set lc.rollback = ''saved_mark_connect''; 를 먼저 실행한다';
  end if;
end $$;
set local lock_timeout = '5s';
drop trigger polls_forget_plan_connects on public.polls;
drop trigger friend_blocks_forget_plan_connects on public.friend_blocks;
drop trigger courses_forget_saved_mark on public.courses;
drop trigger plan_shares_saved_reset on public.plan_shares;

-- 20261204020000 의 정의로 되돌린다 (권한은 create or replace 가 유지한다)
create or replace function public.plan_inbox(p_seen boolean default false) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_out jsonb;
  v_ids uuid[];
  v_marks text[];
  v_votes uuid[];
  v_cancels uuid[];
begin
  if v_uid is null then
    raise exception 'plan_inbox: 로그인 필요' using errcode = '42501';
  end if;
  if not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  -- 담은 코스에 취소된 것을 기록해 취소 표시를 지운 뒤에도 알 수 있게 한다. 잠긴 행은 다음에 기록한다
  if exists (select 1 from public.courses c where c.user_id = v_uid and c.received_token is not null and c.received_cancelled_at is null and public.plan_is_cancelled(v_uid, c.received_token)) then
    perform 1 from auth.users u where u.id = v_uid for key share skip locked;
    if found then
      update public.courses c set received_cancelled_at = now() where c.id in (
        select x.id from public.courses x
         where x.user_id = v_uid and x.received_token is not null and x.received_cancelled_at is null and public.plan_is_cancelled(v_uid, x.received_token)
         for no key update skip locked);
    end if;
  end if;
  -- 정하는 중에도 같은 투표가 votes 와 shares 에 함께 보이지 않고, 취소 표시를 한 번만 계산하도록 한 문장에서 읽는다
  with i as materialized (select * from public.plan_share_items(v_uid)),
       v as materialized (select * from public.plan_vote_items(v_uid)),
       k as materialized (select * from public.plan_cancel_items(v_uid)),
       fresh as (select * from i where i.fresh and (i.on_date is null or i.on_date >= public.drawer_today()))
  select jsonb_build_object(
           'plans', public.plan_received_json(v_uid, (select jsonb_agg(jsonb_build_object('token', k.token, 'pair_id', k.pair_id, 'nickname', k.nickname)) from k)),
           'shares', coalesce((select jsonb_agg(i.item order by i.sent_at desc, i.id) from i), '[]'),
           'votes', coalesce((select jsonb_agg(v.item order by v.sent_at desc, v.id) from v), '[]'),
           'cancelled', coalesce((select jsonb_agg(k.item order by k.created_at desc, k.id) from k), '[]'),
           'summary', jsonb_build_object('new_count', (select count(*) from fresh),
             'next', (select f.item from fresh f order by f.on_date nulls last, f.sent_at, f.id limit 1))),
         (select array_agg(i.id order by i.id) from i), (select array_agg(i.mark order by i.id) from i), (select array_agg(v.id) from v), (select array_agg(k.id) from k)
    into v_out, v_ids, v_marks, v_votes, v_cancels;
  if p_seen and (v_ids is not null or v_votes is not null or v_cancels is not null) then
    perform 1 from auth.users u where u.id = v_uid for key share;
    update public.plan_shares s set seen_at = coalesce(s.seen_at, clock_timestamp()), seen_mark = y.mark
      from (select x.id, m.mark from public.plan_shares x join unnest(v_ids, v_marks) m (id, mark) on m.id = x.id
             where x.recipient_id = v_uid and x.seen_mark is distinct from m.mark for update of x skip locked) y
     where s.id = y.id;
    update public.plan_shares s set vote_seen_at = clock_timestamp()
      from (select x.id from public.plan_shares x where x.id = any (v_votes) and x.recipient_id = v_uid and x.vote_seen_at is null for update of x skip locked) y
     where s.id = y.id;
    update public.plan_cancels t set seen_at = clock_timestamp()
      from (select x.id from public.plan_cancels x where x.id = any (v_cancels) and x.recipient_id = v_uid and x.seen_at is null for update of x skip locked) y
     where t.id = y.id;
  end if;
  return v_out;
end;
$$;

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
    'plan_time', p.plan_time, 'direct', p.direct, 'cancelled_at', p.cancelled_at, 'cancelled_position', p.cancelled_position,
    'created_at', p.created_at, 'closes_at', p.closes_at, 'purge_at', p.purge_at,
    'closed', public.poll_is_closed(p), 'decided', p.decided_position, 'hidden', p.hidden_at is not null,
    'can_reopen', p.hidden_at is not null and p.reopened_at is null, 'removed', p.removed_count,
    'course_id', case when p.course_id is not null and public.poll_course_json(p) is not null then p.course_id end,
    'linked_course_id', p.linked_course_id,
    'sent_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and not s.sent_voting and public.plan_share_live(s, p, f)),
    'vote_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and s.sent_voting and public.plan_share_live(s, p, f)),
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

create or replace function public.plan_share_sweep() returns void language sql security definer set search_path = '' as $$
  delete from public.plan_shares s where s.id in (
    select x.id from public.plan_shares x
     where not exists (select 1 from public.polls p where p.id = x.poll_id) or not exists (select 1 from public.friend_pairs f where f.id = x.pair_id)
     limit 200 for update skip locked);
  delete from public.plan_cancels t where t.id in (
    select x.id from public.plan_cancels x
     where x.expires_at <= now() or public.friend_blocked_between(x.sender_id, x.recipient_id)
        or not exists (select 1 from auth.users u where u.id = x.sender_id) or not exists (select 1 from auth.users u where u.id = x.recipient_id)
        or (x.pair_id is not null and not exists (select 1 from public.friend_pairs f where f.id = x.pair_id and f.active and f.connected_at < x.created_at))
     limit 200 for update skip locked);
  update public.plan_cancels t set place_name = null, place_id = null, place_mark = null where t.id in (
    select x.id from public.plan_cancels x
     where x.place_id is not null and not exists (select 1 from public.places pl where pl.id = x.place_id and public.poll_place_mark(pl) = x.place_mark)
     limit 200 for update skip locked)
$$;

drop function public.plan_connect_answer(uuid, boolean, text);
drop function public.plan_connect_list();
drop function public.plan_connect_request(text, text);
drop function public.plan_connect_name(uuid, text);
drop function public.plan_connect_live(public.plan_connects, public.polls);
drop function public.plan_connect_met(public.plan_connects);
drop function public.plan_connect_open(public.polls);
drop function public.plan_connects_forget();
drop function public.save_received_notified(text, boolean, boolean);
drop function public.courses_forget_saved_mark();
drop function public.plan_shares_saved_reset();
drop table public.plan_connects;
alter table public.plan_shares drop column saved_course_id;
notify pgrst, 'reload schema';
commit;
