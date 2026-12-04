-- 친구에게 투표 보내기(20261204010000)를 되돌린다. plan_shares_down.sql 보다 먼저 실행한다 (plan_shares_down.sql 은 이 되돌리기를 하지 않았으면 멈춘다).
-- 정하지 않은 투표를 보낸 기록은 취소한 것으로 바꾼다(닫은 기록은 남는다). 이미 정한 것은 약속으로 보낸 것으로 남는다. 투표에 대해 본 시각과 알림 기록은 복구할 수 없다.
-- 20261204020000 을 적용했으면 plan_lifecycle_down.sql 을 먼저 실행한다 (아니면 멈춘다).
-- 되돌린 뒤의 함수·테이블은 20261203160000 과 같다. 확인 값을 같은 세션에서 먼저 설정해야 실행된다: set lc.rollback = 'vote_shares';
begin;
do $$ begin
  if current_setting('lc.rollback', true) is distinct from 'vote_shares' then
    raise exception '되돌리기를 확인하지 않았다. 같은 세션에서 set lc.rollback = ''vote_shares''; 를 먼저 실행한다';
  end if;
  if to_regclass('public.plan_cancels') is not null then
    raise exception 'plan_lifecycle_down.sql 을 먼저 실행한다';
  end if;
end $$;
set local lock_timeout = '5s';
lock table public.plan_shares in access exclusive mode;
update public.plan_shares s set withdrawn_at = clock_timestamp()
 where s.sent_voting and s.withdrawn_at is null and exists (select 1 from public.polls p where p.id = s.poll_id and p.decided_position is null);

-- 20261203160000 의 정의로 되돌린다 (권한은 create or replace 가 유지한다)
create or replace function public.plan_send(p_poll_id uuid, p_pair_ids uuid[]) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_day text := to_char(public.friend_now() at time zone 'Asia/Seoul', 'YYYY-MM-DD');
  v_poll public.polls;
  v_plan jsonb;
  v_sent uuid[] := '{}';
  v_share public.plan_shares;
  v_pair public.friend_pairs;
  v_other uuid;
begin
  if coalesce(cardinality(p_pair_ids), 0) not between 1 and 10 or array_position(p_pair_ids, null) is not null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  perform 1 from auth.users u where u.id = v_uid for key share;
  if v_uid is null or not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for no key update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.hidden_at is not null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  v_plan := public.poll_plan_json(v_poll);
  if v_plan is null then
    raise exception 'NOT_DECIDED' using errcode = '22023';
  end if;
  if (v_plan ->> 'date')::date < public.drawer_today() then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  for v_pair in
    select f.* from public.friend_pairs f where f.id = any (p_pair_ids) and f.active and v_uid in (f.user_a, f.user_b) order by f.id
  loop
    v_other := case when v_pair.user_a = v_uid then v_pair.user_b else v_pair.user_a end;
    continue when not public.friend_is_active(v_other);
    v_sent := v_sent || v_pair.id;
    perform 1 from auth.users u where u.id = v_other for key share skip locked;
    continue when not found;   -- 탈퇴 중
    select * into v_share from public.plan_shares s where s.poll_id = p_poll_id and s.pair_id = v_pair.id for no key update;
    continue when found and v_share.withdrawn_at is null and v_share.sent_at > v_pair.connected_at and v_share.sent_at > coalesce(v_poll.reopened_at, '-infinity');
    if public.analyze_consume_quota(array['plan-send:user:' || v_uid || ':d:' || v_day, 'plan-send:pair:' || v_pair.id || ':' || v_uid || ':d:' || v_day], array[30, 5], array[172800, 172800]) > 0 then
      raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
    end if;
    insert into public.plan_shares as s (poll_id, pair_id, recipient_id) values (p_poll_id, v_pair.id, v_other)
    on conflict (poll_id, pair_id) do update set sent_at = clock_timestamp(), withdrawn_at = null;
  end loop;
  if (select count(*) from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
       where s.poll_id = p_poll_id and public.plan_share_live(s, v_poll, f)) > 10 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  perform public.plan_share_sweep();
  return to_jsonb(v_sent);
end;
$$;

create or replace function public.plan_inbox(p_seen boolean default false) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_plans jsonb := public.received_plans();   -- 비로그인이면 42501
  v_out jsonb;
  v_ids uuid[];
  v_marks text[];
begin
  if not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  with i as materialized (select * from public.plan_share_items(v_uid)),
       fresh as (select * from i where i.fresh and (i.on_date is null or i.on_date >= public.drawer_today()))
  select jsonb_build_object(
           'plans', v_plans,
           'shares', coalesce((select jsonb_agg(i.item order by i.sent_at desc, i.id) from i), '[]'),
           'summary', jsonb_build_object('new_count', (select count(*) from fresh),
             'next', (select f.item from fresh f order by f.on_date nulls last, f.sent_at, f.id limit 1))),
         (select array_agg(i.id order by i.id) from i), (select array_agg(i.mark order by i.id) from i)
    into v_out, v_ids, v_marks;
  if p_seen and v_ids is not null then
    perform 1 from auth.users u where u.id = v_uid for key share;
    update public.plan_shares s set seen_at = coalesce(s.seen_at, clock_timestamp()), seen_mark = y.mark
      from (select x.id, m.mark from public.plan_shares x join unnest(v_ids, v_marks) m (id, mark) on m.id = x.id
             where x.recipient_id = v_uid and x.seen_mark is distinct from m.mark for update of x skip locked) y
     where s.id = y.id;
  end if;
  return v_out;
end;
$$;

create or replace function public.plan_push_claim(p_user uuid, p_poll_id uuid, p_pair_ids uuid[]) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_local constant timestamp := public.friend_now() at time zone 'Asia/Seoul';
  v_day constant text := to_char(v_local, 'YYYY-MM-DD');
  v_ttl constant integer := least(10800, extract(epoch from v_local::date + time '22:00' - v_local))::integer;
  v_out jsonb := '[]';
  s public.plan_shares;
begin
  for s in
    select x.* from public.plan_shares x join public.polls p on p.id = x.poll_id and p.user_id = p_user
     where x.poll_id = p_poll_id and x.pair_id = any (p_pair_ids) and x.push_at is null and x.sent_at > clock_timestamp() - interval '2 minutes'
     order by x.recipient_id for update of x skip locked
  loop
    update public.plan_shares x set push_at = clock_timestamp() where x.id = s.id;
    continue when v_local::time < time '08:00' or v_local::time >= time '22:00' or s.seen_at is not null or s.dismissed_at is not null;
    continue when not exists (select 1 from public.polls p join public.friend_pairs f on f.id = s.pair_id
                               where p.id = s.poll_id and public.plan_share_live(s, p, f) and public.poll_plan_json(p) is not null
                                 and not (case when f.user_a = s.recipient_id then f.alert_off_a else f.alert_off_b end)
                                 and not exists (select 1 from public.courses c where c.user_id = s.recipient_id and c.received_token = p.token))
      or public.friend_is_paused(s.recipient_id)
      or not exists (select 1 from public.friend_push_tokens t where t.user_id = s.recipient_id and t.updated_at >= public.friend_now() - interval '60 days');
    continue when public.analyze_consume_quota(array['plan-push:to:' || s.recipient_id || ':d:' || v_day, 'plan-push:pair:' || s.pair_id || ':' || s.recipient_id || ':d:' || v_day], array[5, 2], array[172800, 172800]) > 0;
    select v_out || coalesce(jsonb_agg(jsonb_build_object('token', t.token, 'ttl', v_ttl, 'at', public.friend_now())), '[]') into v_out
      from public.friend_push_tokens t where t.user_id = s.recipient_id and t.updated_at >= public.friend_now() - interval '60 days';
  end loop;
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
    'created_at', p.created_at, 'closes_at', p.closes_at, 'purge_at', p.purge_at,
    'closed', public.poll_is_closed(p), 'decided', p.decided_position, 'hidden', p.hidden_at is not null,
    'can_reopen', p.hidden_at is not null and p.reopened_at is null, 'removed', p.removed_count,
    'course_id', case when p.course_id is not null and public.poll_course_json(p) is not null then p.course_id end,
    'sent_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and public.plan_share_live(s, p, f)),
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

drop function public.plan_vote_items(uuid);
alter table public.plan_shares drop column sent_voting, drop column vote_seen_at, drop column vote_push_at;
notify pgrst, 'reload schema';
commit;
