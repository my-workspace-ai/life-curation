-- 담았어요 표시와 약속을 담은 사람의 연결 요청 (명세 docs/api-contract.md "담았어요 표시"·"담은 뒤 친구로 잇기", 설계 docs/product/prompt-poll.md 17절, docs/product/friends-overlap.md 2-3절)
-- 20261204020000 뒤에 적용한다. 함수와 앱보다 먼저 적용해도 예전 동작을 유지한다.
-- 1. 담은 사람이 알리는 데 동의한 코스의 id 를 plan_shares 에 저장한다. 코스를 지우면 id 가 맞지 않아 바로 보이지 않고, 다시 담으면 새로 동의해야 한다. 적용 전에 담은 것은 값이 없다.
-- 2. 연결 요청은 담은 사람이 누를 때만 만들고 만든 사람이 수락해야 연결한다. 이미 연결됨, 차단, 정지, 답한 요청은 요청한 사람에게 같은 응답이다.
--    요청 수의 상한은 대기 중인 행이 아니라 본인이 요청한 횟수로 센다. 거절하거나 차단해 행이 사라져도 남은 횟수로 알 수 없다.
-- 3. 잠그는 순서: 담기는 save_received_course 뒤에 plan_shares 한 행(마지막). 요청과 답은 회원 → 프로필(id 순서) → 호출 한도 → plan_connects → friend_invites → friend_pairs 다.
--    plan_connects 의 투표에는 외래 키가 없다. 투표를 지우거나 차단할 때 잠긴 행을 건너뛰고 남은 것은 plan_share_sweep 이 지운다. 남아 있어도 응답에 나타나지 않는다.
-- 오류: 비로그인·익명·정지 42501 'AUTH_REQUIRED', 담지 않음·닫힌 약속·사라진 요청 P0002 'NOT_FOUND', 22023 'BAD_REQUEST'·'NICKNAME_REQUIRED'·'LIMIT_EXCEEDED'

-- 1. 담았어요 표시 ------------------------------------------------------------------
alter table public.plan_shares add column saved_course_id uuid;
create index plan_shares_saved_course_idx on public.plan_shares (saved_course_id) where saved_course_id is not null;

-- 보내기를 취소하면 동의도 지운다. 연결을 끊었거나 링크를 다시 연 뒤에 보낸 것도 새로 동의를 받는다
create function public.plan_shares_saved_reset() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.withdrawn_at is not null or old.withdrawn_at is not null
     or (new.sent_at <> old.sent_at and not exists (
       select 1 from public.friend_pairs f, public.polls p
        where f.id = old.pair_id and p.id = old.poll_id and f.active and old.sent_at > f.connected_at and old.sent_at > coalesce(p.reopened_at, '-infinity'))) then
    new.saved_course_id := null;
  end if;
  return new;
end;
$$;
create trigger plan_shares_saved_reset before update of sent_at, withdrawn_at on public.plan_shares
  for each row when (old.saved_course_id is not null) execute function public.plan_shares_saved_reset();

create function public.courses_forget_saved_mark() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.plan_shares s set saved_course_id = null
   where s.id in (select x.id from public.plan_shares x where x.saved_course_id = old.id for no key update skip locked);
  return null;
end;
$$;
create trigger courses_forget_saved_mark after delete on public.courses
  for each row when (old.received_token is not null) execute function public.courses_forget_saved_mark();

-- 담고 나서 동의를 기록한다. 지금 나에게 보낸 약속이 아니면(링크로만 담음, 투표로만 받음) 아무것도 남기지 않는다.
-- p_notify: true 동의, false 철회, null 그대로
create function public.save_received_notified(p_token text, p_replace boolean, p_notify boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := public.save_received_course(p_token, p_replace);
begin
  if p_notify is not null and v ? 'course_id' then
    update public.plan_shares s set saved_course_id = case when p_notify then (v ->> 'course_id')::uuid end
      from public.polls p, public.friend_pairs f
     where p.token = p_token and s.poll_id = p.id and s.recipient_id = auth.uid() and f.id = s.pair_id
       and (not p_notify or (not s.sent_voting and public.plan_share_live(s, p, f)));
  end if;
  return v;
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
    -- 보낸 사람이 원래 아는 sent_pair_ids 가운데 담았다고 알리는 데 동의한 것. 순서도 보낸 순서라 담은 시각이 드러나지 않는다
    'saved_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and not s.sent_voting and p.decided_position is not null and public.plan_share_live(s, p, f)
                        and exists (select 1 from public.courses c where c.id = s.saved_course_id and c.user_id = s.recipient_id and c.received_token = p.token)),
    'vote_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and s.sent_voting and public.plan_share_live(s, p, f)),
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

-- saved_notice 를 추가한다. 맨 위의 값은 서버가 지원한다는 뜻이고, shares 의 값은 지금 담으면 보낸 사람의 saved_pair_ids 에 나타난다는 뜻이다.
-- plan_share_items 는 정했고 지금 보낸 상태인 것만 주므로 투표로만 받은 것을 빼면 saved_pair_ids 의 조건과 같다. 나머지는 20261204020000 과 같다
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
  with i as materialized (
         select x.id, x.item || case when s.sent_voting then '{}'::jsonb else '{"saved_notice": true}'::jsonb end as item, x.mark, x.fresh, x.on_date, x.sent_at
           from public.plan_share_items(v_uid) x join public.plan_shares s on s.id = x.id),
       v as materialized (select * from public.plan_vote_items(v_uid)),
       k as materialized (select * from public.plan_cancel_items(v_uid)),
       fresh as (select * from i where i.fresh and (i.on_date is null or i.on_date >= public.drawer_today()))
  select jsonb_build_object(
           'saved_notice', true,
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

-- 2. 연결 요청 ----------------------------------------------------------------------
create table public.plan_connects (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null,
  owner_id uuid not null references auth.users (id) on delete cascade,
  requester_id uuid not null references auth.users (id) on delete cascade,
  nickname text,                                            -- 요청할 때 정한 이름. 답하거나 다른 방법으로 연결되면 비운다
  status text not null default 'open' check (status in ('open', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  unique (poll_id, requester_id),
  check (owner_id <> requester_id),
  check ((status = 'open') = (nickname is not null))
);
create index plan_connects_owner_idx on public.plan_connects (owner_id, created_at);
create index plan_connects_requester_idx on public.plan_connects (requester_id);
alter table public.plan_connects enable row level security;
revoke all on table public.plan_connects from public, anon, authenticated, service_role;

-- 거절한 기록은 차단해도 남긴다. 지우면 차단했다가 풀고 다시 요청할 수 있다
create function public.plan_connects_forget() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'polls' then
    delete from public.plan_connects c where c.id in (select x.id from public.plan_connects x where x.poll_id = old.id for update skip locked);
  else
    delete from public.plan_connects c where c.id in (
      select x.id from public.plan_connects x
       where x.status <> 'declined' and (x.owner_id, x.requester_id) in ((new.user_id, new.blocked_user_id), (new.blocked_user_id, new.user_id)) for update skip locked);
  end if;
  return null;
end;
$$;
create trigger polls_forget_plan_connects after delete on public.polls for each row execute function public.plan_connects_forget();
create trigger friend_blocks_forget_plan_connects after insert on public.friend_blocks for each row execute function public.plan_connects_forget();

-- 요청한 뒤에 두 사람이 (다른 방법으로라도) 연결됐거나 끊었는지. 끊은 연결의 행은 180일 동안 남아 요청보다 오래 남는다
create function public.plan_connect_met(c public.plan_connects) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friend_pairs f where f.user_a = least(c.owner_id, c.requester_id) and f.user_b = greatest(c.owner_id, c.requester_id)
     and (f.active or f.connected_at >= c.created_at or f.ended_at >= c.created_at))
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
     limit 200 for update skip locked);
  delete from public.plan_connects c where c.id in (
    select x.id from public.plan_connects x
     where (x.status <> 'declined' and (x.created_at <= now() - interval '14 days' or public.friend_blocked_between(x.owner_id, x.requester_id)))
        or not exists (select 1 from public.polls p where p.id = x.poll_id)
     limit 200 for update skip locked);
  update public.plan_connects c set status = 'accepted', nickname = null where c.id in (
    select x.id from public.plan_connects x where x.status = 'open' and public.plan_connect_met(x) limit 200 for update skip locked)
$$;

-- 정했고 링크로 볼 수 있는 약속
create function public.plan_connect_open(p public.polls) returns boolean language sql stable security definer set search_path = '' as $$
  select p.purge_at > now() and p.hidden_at is null and p.cancelled_at is null and p.decided_position is not null and public.poll_is_closed(p)
$$;

-- 만든 사람에게 보이는 요청인지. 요청한 사람이 담은 코스를 지우면 보이지 않고, 요청한 뒤에 연결됐다가 끊으면 다시 나타나지 않는다
create function public.plan_connect_live(c public.plan_connects, p public.polls) returns boolean language sql stable security definer set search_path = '' as $$
  select c.status = 'open' and c.created_at > now() - interval '14 days' and p.user_id = c.owner_id and public.plan_connect_open(p)
     and public.friend_is_active(c.requester_id) and not public.friend_blocked_between(c.owner_id, c.requester_id)
     and exists (select 1 from public.courses x where x.user_id = c.requester_id and x.received_token = p.token)
     and not public.plan_connect_met(c)
$$;

-- 초대 수락과 같은 이름 규칙. 같은 이름이면 프로필을 바꾸지 않는다. 두 회원을 잠근 뒤에 부른다
create function public.plan_connect_name(p_user uuid, p_nickname text) returns void language plpgsql security definer set search_path = '' as $$
declare v public.friend_profiles;
begin
  select * into v from public.friend_profiles f where f.user_id = p_user;
  if p_nickname is null then
    if v.user_id is null then raise exception 'NICKNAME_REQUIRED' using errcode = '22023'; end if;
  elsif v.nickname is distinct from normalize(btrim(p_nickname), NFC) then
    perform public.friend_set_profile(p_nickname, coalesce(v.paused, false));
  end if;
end;
$$;

-- 약속을 만든 사람에게 연결을 요청한다. 보내지 않는 때(이미 연결됨, 차단, 정지, 이미 답함)도 같은 응답이며 횟수와 이름도 똑같이 처리한다.
-- 상한: 하루 10번, 오늘을 포함한 15일 20번 (요청이 대기하는 14일은 달력으로 최대 15일에 걸치므로 대기 중인 요청도 20건을 넘지 않는다)
create function public.plan_connect_request(p_token text, p_nickname text) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_at timestamptz;
  v_today date;
  v_key text := 'plan-connect:user:' || v_uid || ':d:';
  v_owner uuid;
  v_poll public.polls;
begin
  if v_uid is null or not public.friend_is_active(v_uid) then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  if p_nickname is null then raise exception 'BAD_REQUEST' using errcode = '22023'; end if;
  select p.user_id into v_owner from public.polls p where p.token = p_token and p.user_id <> v_uid
     and exists (select 1 from public.courses c where c.user_id = v_uid and c.received_token = p_token);
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_lock_two(v_uid, v_owner);
  -- 잠금을 기다리는 동안 탈퇴했거나 정지됐거나 약속이 닫혔는지
  if not public.friend_is_active(v_uid) then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  select * into v_poll from public.polls p where p.token = p_token and public.plan_connect_open(p)
     and exists (select 1 from public.courses c where c.user_id = v_uid and c.received_token = p_token);
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.plan_connect_name(v_uid, p_nickname);
  -- 잠근 뒤의 시각으로 요청과 횟수를 함께 기록한다 (자정을 넘기거나 잠금을 기다려도 어긋나지 않게)
  v_at := clock_timestamp();
  v_today := (v_at at time zone 'Asia/Seoul')::date;
  if (select coalesce(sum(r.count), 0) from public.analyze_rate_limits r
       where r.key = any (array(select v_key || to_char(v_today - i, 'YYYY-MM-DD') from generate_series(0, 14) i))) >= 20
     or public.analyze_consume_quota(array[v_key || to_char(v_today, 'YYYY-MM-DD')], array[10], array[1382400]) > 0 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  if public.friend_is_active(v_owner) and not public.friend_blocked_between(v_uid, v_owner)
     and not exists (select 1 from public.friend_pairs f where f.active and f.user_a = least(v_uid, v_owner) and f.user_b = greatest(v_uid, v_owner)) then
    -- 답한 요청은 그대로 둔다. 기간이 지나 지우기를 기다리는 요청만 새로 시작한다
    insert into public.plan_connects as c (poll_id, owner_id, requester_id, nickname, created_at) values (v_poll.id, v_owner, v_uid, normalize(btrim(p_nickname), NFC), v_at)
    on conflict (poll_id, requester_id) do update
       set nickname = excluded.nickname, created_at = case when c.created_at > now() - interval '14 days' then c.created_at else v_at end
     where c.status = 'open';
  end if;
  perform public.plan_share_sweep();
end;
$$;

-- 내가 만든 약속을 담은 사람의 요청. 요청한 사람의 회원 id 와 시각은 넣지 않는다
create function public.plan_connect_list() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.friend_is_active(v_uid) then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('request_id', x.id, 'poll_id', x.poll_id, 'nickname', x.nickname, 'plan_title', x.title) order by x.created_at, x.id), '[]')
      from (select c.id, c.poll_id, c.nickname, c.created_at, coalesce(o.place_name, p.region_label || ' 약속') as title
              from public.plan_connects c join public.polls p on p.id = c.poll_id
              left join public.poll_options o on o.poll_id = p.id and o.position = p.decided_position
             where c.owner_id = v_uid and public.plan_connect_live(c, p)
             order by c.created_at, c.id limit 100) x);
end;
$$;

-- 수락하면 친구 초대의 바로 연결(friend_join_invite)과 같은 규칙으로 잇고 요청한 사람에게 새 친구로 보인다. 거절은 요청한 사람에게 드러나지 않는다.
-- 응답을 받지 못해 같은 답을 다시 보내면 같은 결과를 준다
create function public.plan_connect_answer(p_request_id uuid, p_accept boolean, p_nickname text default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_other uuid;
  v_pair uuid;
  c public.plan_connects;
begin
  if v_uid is null or not public.friend_is_active(v_uid) then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  if p_accept is null then raise exception 'BAD_REQUEST' using errcode = '22023'; end if;
  select x.requester_id into v_other from public.plan_connects x where x.id = p_request_id and x.owner_id = v_uid;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_lock_two(v_uid, v_other);
  if not public.friend_is_active(v_uid) then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  if p_accept then perform public.plan_connect_name(v_uid, p_nickname); end if;
  select * into c from public.plan_connects x where x.id = p_request_id and x.owner_id = v_uid for update;
  if not found or (c.status = 'declined' and p_accept) or (c.status = 'accepted' and not p_accept) then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if c.status = 'declined' then return '{}'; end if;
  select f.id into v_pair from public.friend_pairs f
   where f.active and f.user_a = least(v_uid, v_other) and f.user_b = greatest(v_uid, v_other) and public.friend_is_active(v_other);
  if c.status = 'accepted' then
    if v_pair is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
    return jsonb_build_object('pair_id', v_pair);
  end if;
  -- 기다리는 동안 초대로 연결됐으면 그 연결을 돌려준다
  if p_accept and v_pair is not null then
    update public.plan_connects x set status = 'accepted', nickname = null where x.id = c.id;
    return jsonb_build_object('pair_id', v_pair);
  end if;
  if not exists (select 1 from public.polls p where p.id = c.poll_id and public.plan_connect_live(c, p)) then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not p_accept then
    update public.plan_connects x set status = 'declined', nickname = null where x.id = c.id;
    return '{}';
  end if;
  if public.friend_count(v_uid) >= 10 then raise exception 'LIMIT_EXCEEDED' using errcode = '22023'; end if;
  if public.friend_count(v_other) >= 10 then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- 두 사람 사이의 다른 요청과 수락도 끝낸다
  update public.plan_connects x set status = 'accepted', nickname = null
   where x.status = 'open' and (x.owner_id, x.requester_id) in ((v_uid, v_other), (v_other, v_uid));
  update public.friend_invites x set status = 'closed', check_code = null
   where x.status = 'accepted' and (x.inviter_id, x.acceptor_id) in ((v_uid, v_other), (v_other, v_uid));
  -- 다시 연결하면 앞의 행을 이어서 사용한다. 첫 비교와 상한을 다시 주지 않는다
  insert into public.friend_pairs as p (user_a, user_b, requested_at, accepted_at, seen_a, seen_b, unseen_by)
  values (least(v_uid, v_other), greatest(v_uid, v_other), c.created_at, now(), public.friend_week(), public.friend_week(), v_other)
  on conflict (user_a, user_b) do update
     set active = true, ended_at = null, name_a = null, name_b = null, requested_at = excluded.requested_at, accepted_at = excluded.accepted_at, connected_at = now(),
         seen_a = excluded.seen_a, seen_b = excluded.seen_b, unseen_by = excluded.unseen_by
   where not p.active
  returning p.id into v_pair;
  perform public.friend_clear_pair(v_pair);
  return jsonb_build_object('pair_id', v_pair);
end;
$$;

-- 3. 권한 ------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
      'plan_shares_saved_reset', 'courses_forget_saved_mark', 'save_received_notified', 'poll_owner_json', 'plan_inbox', 'plan_share_sweep', 'plan_connects_forget',
      'plan_connect_open', 'plan_connect_met', 'plan_connect_live', 'plan_connect_name', 'plan_connect_request', 'plan_connect_list', 'plan_connect_answer']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    if r.proname in ('save_received_notified', 'plan_inbox', 'plan_connect_request', 'plan_connect_list', 'plan_connect_answer') then
      execute format('grant execute on function %s to authenticated', r.sig);
    end if;
  end loop;
end $$;
