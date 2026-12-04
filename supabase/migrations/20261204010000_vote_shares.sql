-- 정하기 전의 투표를 연결된 친구에게 보내기 (명세 docs/api-contract.md "친구에게 투표 보내기")
-- 20261203160000 뒤에 적용한다. 잠그는 순서, 오류, 한도, 보낸 사람에게 드러나지 않는 것은 20261203160000 과 같다.
-- 1. 같은 plan_shares 행이 투표 중에는 투표(votes), 정한 뒤에는 약속(shares)으로 보인다.
-- 2. sent_voting 은 만든 사람이 마지막으로 보낼 때 투표 중이었다는 뜻이다. 정한 뒤 다시 보내면 false 가 된다.
-- 3. 정하지 않은 투표는 sent_voting 인 행만 votes 에 보인다. 약속으로 보낸 뒤 정한 곳을 취소하면 전과 같이 사라진다.
-- 4. 본 것과 알림 확인은 투표와 약속을 따로 기록한다. 닫기와 취소는 함께 적용한다.

alter table public.plan_shares
  add column sent_voting boolean not null default false,
  add column vote_seen_at timestamptz,    -- 받은 목록에서 투표를 본 시각
  add column vote_push_at timestamptz;    -- 투표 알림을 보낼지 확인한 시각. 보냈는지와 관계없이 한 번만 확인한다

-- 1. 받은 회원에게 보이는 투표 (최근에 보낸 순서로 100개). 득표·투표한 사람 수·내 투표는 넣지 않는다.
-- region·kind 는 polls 함수가 공개 조회와 같은 제목을 만들 때만 사용한다 (date 도 공개 조회와 같은 값이다)
create function public.plan_vote_items(p_user uuid)
returns table (id uuid, item jsonb, sent_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id,
         jsonb_build_object(
           'share_id', s.id, 'pair_id', s.pair_id, 'nickname', n.nickname, 'token', p.token,
           'region', p.region_label, 'kind', p.kind, 'date', public.poll_plan_date(p),
           'option_names', (select coalesce(jsonb_agg(o.place_name order by o.position), '[]') from public.poll_options o where o.poll_id = p.id),
           'closes_at', p.closes_at, 'closed', public.poll_is_closed(p),
           -- 약속일 때 이미 본 뒤 정한 곳을 취소한 투표는 새 투표가 아니다
           'is_new', s.vote_seen_at is null and s.seen_at is null),
         s.sent_at
    from public.plan_shares s
    join public.polls p on p.id = s.poll_id
    join public.friend_pairs f on f.id = s.pair_id
    join public.friend_profiles n on n.user_id = p.user_id
   where s.recipient_id = p_user and s.dismissed_at is null and s.sent_voting
     and p.decided_position is null and public.plan_share_live(s, p, f)
   order by s.sent_at desc limit 100
$$;

-- 2. 보내기. 열려 있는 정하지 않은 투표도 받는다 (나머지는 20261203160000 과 같다) -----------------
create or replace function public.plan_send(p_poll_id uuid, p_pair_ids uuid[]) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_day text := to_char(public.friend_now() at time zone 'Asia/Seoul', 'YYYY-MM-DD');
  v_poll public.polls;
  v_plan jsonb;
  v_voting boolean;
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
  v_voting := v_poll.decided_position is null and not public.poll_is_closed(v_poll);
  if v_plan is null and not v_voting then
    raise exception 'NOT_DECIDED' using errcode = '22023';
  end if;
  if (case when v_voting then v_poll.poll_date else (v_plan ->> 'date')::date end) < public.drawer_today() then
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
    -- 투표 중에 보낸 것을 정한 뒤 다시 보내면 약속으로 보낸 것으로 바꾼다
    continue when found and (v_voting or not v_share.sent_voting) and v_share.withdrawn_at is null and v_share.sent_at > v_pair.connected_at and v_share.sent_at > coalesce(v_poll.reopened_at, '-infinity');
    if public.analyze_consume_quota(array['plan-send:user:' || v_uid || ':d:' || v_day, 'plan-send:pair:' || v_pair.id || ':' || v_uid || ':d:' || v_day], array[30, 5], array[172800, 172800]) > 0 then
      raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
    end if;
    insert into public.plan_shares as s (poll_id, pair_id, recipient_id, sent_voting) values (p_poll_id, v_pair.id, v_other, v_voting)
    on conflict (poll_id, pair_id) do update set sent_at = clock_timestamp(), withdrawn_at = null, sent_voting = excluded.sent_voting;
  end loop;
  if (select count(*) from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
       where s.poll_id = p_poll_id and public.plan_share_live(s, v_poll, f)) > 10 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  perform public.plan_share_sweep();
  return to_jsonb(v_sent);
end;
$$;

-- 3. 받은 목록에 votes 를 추가한다. summary 와 shares 는 그대로다 ---------------------------------
create or replace function public.plan_inbox(p_seen boolean default false) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_plans jsonb := public.received_plans();   -- 비로그인이면 42501
  v_out jsonb;
  v_ids uuid[];
  v_marks text[];
  v_votes uuid[];
begin
  if not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  -- 정하는 중에도 같은 투표가 votes 와 shares 에 함께 보이지 않게 한 문장에서 읽는다
  with i as materialized (select * from public.plan_share_items(v_uid)),
       v as materialized (select * from public.plan_vote_items(v_uid)),
       fresh as (select * from i where i.fresh and (i.on_date is null or i.on_date >= public.drawer_today()))
  select jsonb_build_object(
           'plans', v_plans,
           'shares', coalesce((select jsonb_agg(i.item order by i.sent_at desc, i.id) from i), '[]'),
           'votes', coalesce((select jsonb_agg(v.item order by v.sent_at desc, v.id) from v), '[]'),
           'summary', jsonb_build_object('new_count', (select count(*) from fresh),
             'next', (select f.item from fresh f order by f.on_date nulls last, f.sent_at, f.id limit 1))),
         (select array_agg(i.id order by i.id) from i), (select array_agg(i.mark order by i.id) from i), (select array_agg(v.id) from v)
    into v_out, v_ids, v_marks, v_votes;
  if p_seen and (v_ids is not null or v_votes is not null) then
    perform 1 from auth.users u where u.id = v_uid for key share;
    update public.plan_shares s set seen_at = coalesce(s.seen_at, clock_timestamp()), seen_mark = y.mark
      from (select x.id, m.mark from public.plan_shares x join unnest(v_ids, v_marks) m (id, mark) on m.id = x.id
             where x.recipient_id = v_uid and x.seen_mark is distinct from m.mark for update of x skip locked) y
     where s.id = y.id;
    update public.plan_shares s set vote_seen_at = clock_timestamp()
      from (select x.id from public.plan_shares x where x.id = any (v_votes) and x.recipient_id = v_uid and x.vote_seen_at is null for update of x skip locked) y
     where s.id = y.id;
  end if;
  return v_out;
end;
$$;

-- 4. 알림. 투표와 약속을 각각 한 번 확인하고 하루 한도는 함께 센다 -------------------------------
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
     where x.poll_id = p_poll_id and x.pair_id = any (p_pair_ids) and (case when x.sent_voting then x.vote_push_at else x.push_at end) is null and x.sent_at > clock_timestamp() - interval '2 minutes'
     order by x.recipient_id for update of x skip locked
  loop
    update public.plan_shares x
       set push_at = case when s.sent_voting then x.push_at else clock_timestamp() end, vote_push_at = case when s.sent_voting then clock_timestamp() else x.vote_push_at end
     where x.id = s.id;
    continue when v_local::time < time '08:00' or v_local::time >= time '22:00' or (case when s.sent_voting then s.vote_seen_at else s.seen_at end) is not null or s.dismissed_at is not null;
    continue when not exists (select 1 from public.polls p join public.friend_pairs f on f.id = s.pair_id
                               where p.id = s.poll_id and public.plan_share_live(s, p, f)
                                 and (case when s.sent_voting then p.decided_position is null and not public.poll_is_closed(p) else public.poll_plan_json(p) is not null end)
                                 and not (case when f.user_a = s.recipient_id then f.alert_off_a else f.alert_off_b end)
                                 and not exists (select 1 from public.courses c where c.user_id = s.recipient_id and c.received_token = p.token))
      or public.friend_is_paused(s.recipient_id)
      or not exists (select 1 from public.friend_push_tokens t where t.user_id = s.recipient_id and t.updated_at >= public.friend_now() - interval '60 days');
    continue when public.analyze_consume_quota(array['plan-push:to:' || s.recipient_id || ':d:' || v_day, 'plan-push:pair:' || s.pair_id || ':' || s.recipient_id || ':d:' || v_day], array[5, 2], array[172800, 172800]) > 0;
    select v_out || coalesce(jsonb_agg(jsonb_build_object('token', t.token, 'ttl', v_ttl, 'voting', s.sent_voting, 'at', public.friend_now())), '[]') into v_out
      from public.friend_push_tokens t where t.user_id = s.recipient_id and t.updated_at >= public.friend_now() - interval '60 days';
  end loop;
  return v_out;
end;
$$;

-- 5. 만든 사람의 응답. sent_pair_ids 와 vote_pair_ids 는 겹치지 않는다 -----------------------------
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
                      where s.poll_id = p.id and not s.sent_voting and public.plan_share_live(s, p, f)),
    'vote_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and s.sent_voting and public.plan_share_live(s, p, f)),
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

-- 6. 권한 (20261203160000 7절과 같은 방식) ----------------------------------------------
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
      'plan_vote_items', 'plan_send', 'plan_inbox', 'plan_push_claim', 'poll_owner_json']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    if r.proname in ('plan_send', 'plan_inbox') then
      execute format('grant execute on function %s to authenticated', r.sig);
    elsif r.proname = 'plan_push_claim' then
      execute format('grant execute on function %s to service_role', r.sig);
    end if;
  end loop;
end $$;
