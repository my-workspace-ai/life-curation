-- 연결된 친구에게 약속 보내기 (명세 docs/api-contract.md "친구에게 약속 보내기", 설계 docs/product/prompt-poll.md 14절)
-- 20261203030000 과 친구 마이그레이션(20261202220000, 20261202230000) 뒤에 적용한다. 20261203120000·20261203140000 은 있어도 되고 없어도 된다.
-- 1. 만든 사람이 정한 투표를 본인의 살아 있는 연결에 보낸다. 내용은 복사하지 않고 조회할 때마다 투표에서 읽는다.
-- 2. 받은 사람의 닫기·본 것·담은 것·알림 설정은 보낸 사람의 응답과 한도에 나타나지 않는다. 닫은 약속은 다시 보내도 나타나지 않는다.
-- 3. 잠그는 순서: 보낸 회원(key share) → 투표 → 받는 회원(key share, 탈퇴 중이면 건너뜀) → plan_shares → 호출 한도.
--    투표·연결을 지우는 쪽은 plan_shares 행을 기다리지 않는다. 그래서 외래 키 대신 트리거로 지우고, 잠겨서 남은 행은 plan_share_sweep 이 지운다.
-- 오류: 비로그인·익명·정지 42501 'AUTH_REQUIRED', 없음·남의 것 P0002 'NOT_FOUND', 정하지 않음 22023 'NOT_DECIDED',
--       숨김·지난 날짜·입력 22023 'BAD_REQUEST', 상한 22023 'LIMIT_EXCEEDED'

-- 1. 테이블 ------------------------------------------------------------------------
-- 연결 하나에 투표마다 한 행. 보내기를 취소해도 남겨 닫은 기록과 알림 기록을 유지하고, 투표를 지우면 함께 지운다
create table public.plan_shares (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null,
  pair_id uuid not null,
  recipient_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  sent_at timestamptz not null default clock_timestamp(),   -- 연결이나 다시 열기보다 먼저 보낸 것은 보이지 않는다
  withdrawn_at timestamptz,                                 -- 보낸 사람이 취소함
  dismissed_at timestamptz,                                 -- 받은 사람이 닫음
  seen_at timestamptz,
  seen_mark text,                                           -- 받은 목록에서 본 내용의 지문 (poll_plan_mark)
  push_at timestamptz,                                      -- 알림을 보낼지 확인한 시각. 보냈는지와 관계없이 한 번만 확인한다
  unique (poll_id, pair_id)
);
create index plan_shares_recipient_idx on public.plan_shares (recipient_id, sent_at desc);
create index plan_shares_pair_idx on public.plan_shares (pair_id);
alter table public.plan_shares enable row level security;
revoke all on table public.plan_shares from public, anon, authenticated, service_role;

create function public.plan_shares_forget() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'polls' then
    delete from public.plan_shares s where s.id in (select x.id from public.plan_shares x where x.poll_id = old.id for update skip locked);
  else
    delete from public.plan_shares s where s.id in (select x.id from public.plan_shares x where x.pair_id = old.id for update skip locked);
  end if;
  return null;
end;
$$;
create trigger polls_forget_plan_shares after delete on public.polls for each row execute function public.plan_shares_forget();
create trigger friend_pairs_forget_plan_shares after delete on public.friend_pairs for each row execute function public.plan_shares_forget();

-- 지우는 동안 잠겨 있어 남은 행. 보낼 때와 매시간(pg_cron) 지운다. 남아 있어도 어떤 응답에도 나타나지 않는다
create function public.plan_share_sweep() returns void language sql security definer set search_path = '' as $$
  delete from public.plan_shares s where s.id in (
    select x.id from public.plan_shares x
     where not exists (select 1 from public.polls p where p.id = x.poll_id) or not exists (select 1 from public.friend_pairs f where f.id = x.pair_id)
     limit 200 for update skip locked)
$$;

-- 2. 보이는 조건 ---------------------------------------------------------------------
-- 보낸 사람이 원래 알 수 있는 사실만 사용한다 (닫기, 본 것, 잠시 숨기기, 알림 설정은 넣지 않는다)
create function public.plan_share_live(s public.plan_shares, p public.polls, f public.friend_pairs) returns boolean language sql stable security definer set search_path = '' as $$
  select s.withdrawn_at is null and f.active and s.sent_at > f.connected_at and s.sent_at > coalesce(p.reopened_at, '-infinity')
     and p.purge_at > now() and p.hidden_at is null
     and public.friend_is_active(f.user_a) and public.friend_is_active(f.user_b) and not public.friend_blocked_between(f.user_a, f.user_b)
$$;

-- 받은 회원에게 보이는 약속 (최근에 보낸 순서로 100개). mark 는 응답에 넣지 않는다
create function public.plan_share_items(p_user uuid)
returns table (id uuid, item jsonb, mark text, fresh boolean, on_date date, sent_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with live as materialized (
    select s as share, p as poll, n.nickname, public.poll_plan_json(p) as plan
      from public.plan_shares s
      join public.polls p on p.id = s.poll_id
      join public.friend_pairs f on f.id = s.pair_id
      join public.friend_profiles n on n.user_id = p.user_id
     where s.recipient_id = p_user and s.dismissed_at is null
       -- 정하지 않은 투표는 poll_plan_json 이 null 이다. 100개를 세기 전에 거른다
       and p.decided_position is not null and public.poll_is_closed(p) and public.plan_share_live(s, p, f)
     order by s.sent_at desc limit 100),
  x as (
    select l.*, public.poll_plan_mark(l.plan) as mark, c.id as course_id, c.received_mark
      from live l left join public.courses c on c.user_id = p_user and c.received_token = (l.poll).token
     where l.plan is not null)
  select (x.share).id,
         jsonb_build_object(
           'share_id', (x.share).id, 'pair_id', (x.share).pair_id, 'nickname', x.nickname, 'token', (x.poll).token,
           'title', (x.poll).region_label || ' 약속', 'date', x.plan -> 'date', 'place_name', x.plan #> '{stops,0,place_name}',
           'stop_count', jsonb_array_length(x.plan -> 'stops'), 'course_id', x.course_id,
           'is_new', (x.share).seen_at is null and x.course_id is null,
           'changed', coalesce(x.mark <> coalesce(x.received_mark, (x.share).seen_mark), false)),
         x.mark, (x.share).seen_at is null and x.course_id is null, (x.plan ->> 'date')::date, (x.share).sent_at
    from x
$$;

-- 3. 보낸 사람 ----------------------------------------------------------------------
-- 응답은 친구 목록(friend_state)에 보이는 연결이면 모두 보낸 것으로 답한다. 이미 보냈으면 아무것도 바꾸지 않는다.
-- 상한: 한 투표에 10명, 회원마다 하루 30번, 친구마다 하루 5번(취소하고 다시 보낸 것도 센다). 모두 보낸 사람 자신의 수만 센다
create function public.plan_send(p_poll_id uuid, p_pair_ids uuid[]) returns jsonb language plpgsql security definer set search_path = '' as $$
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

-- 취소하면 받은 목록에서 사라진다. 이미 담은 코스는 남고, 받은 사람이 링크를 알고 있으면 링크는 열린다
create function public.plan_unsend(p_poll_id uuid, p_pair_ids uuid[]) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if coalesce(cardinality(p_pair_ids), 0) not between 1 and 10 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  perform 1 from auth.users u where u.id = v_uid for key share;
  if v_uid is null or not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  perform 1 from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for no key update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  update public.plan_shares s set withdrawn_at = clock_timestamp()
   where s.poll_id = p_poll_id and s.pair_id = any (p_pair_ids) and s.withdrawn_at is null;
end;
$$;

-- 4. 받은 사람 ----------------------------------------------------------------------
-- plans: 담은 약속(received_plans 그대로), shares: 친구가 보낸 약속(담은 것 포함), summary: 홈에서 사용하는 요약(지나지 않은 새 약속만).
-- p_seen 이면 지금 돌려주는 shares 를 본 것으로 기록한다. 응답의 is_new·changed 는 기록하기 전 값이다
create function public.plan_inbox(p_seen boolean default false) returns jsonb language plpgsql security definer set search_path = '' as $$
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

-- 이 약속을 받은 목록에서 닫는다. 같은 투표는 다시 보내도 나타나지 않는다. 보낸 사람에게는 달라지는 것이 없다
create function public.plan_dismiss(p_share_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  perform 1 from auth.users u where u.id = v_uid for key share;
  if v_uid is null or not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  update public.plan_shares s set dismissed_at = coalesce(s.dismissed_at, clock_timestamp()) where s.id = p_share_id and s.recipient_id = v_uid;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
end;
$$;

-- 5. 알림 (service_role만) ------------------------------------------------------------
-- 방금 보낸 것 중 알릴 기기를 가져간다. 한 번 가져간 것은 다시 가져가지 않는다 (두 번 보내는 것보다 빠뜨리는 것을 고른다).
-- 한국 시간 8시부터 22시 전까지만, 같은 친구에게 하루 2번, 받는 회원마다 하루 5번
create function public.plan_push_claim(p_user uuid, p_poll_id uuid, p_pair_ids uuid[]) returns jsonb language plpgsql security definer set search_path = '' as $$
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

-- 더 이상 쓸 수 없는 토큰을 지운다. 가져간 뒤에 다시 등록한 토큰은 지우지 않는다 (friend_alert_result 의 gone 과 같은 규칙)
create function public.plan_push_gone(p_tokens text[], p_at timestamptz) returns void language sql security definer set search_path = '' as $$
  delete from public.friend_push_tokens t where t.token in (
    select x.token from public.friend_push_tokens x where x.token = any (p_tokens) and x.updated_at <= p_at for update skip locked)
$$;

-- 6. 만든 사람의 응답에 sent_pair_ids 를 추가한다. 나머지는 20261203020000 과 같다 ------------------------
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

-- 7. 권한 ------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
      'plan_shares_forget', 'plan_share_sweep', 'plan_share_live', 'plan_share_items', 'plan_send', 'plan_unsend', 'plan_inbox', 'plan_dismiss',
      'plan_push_claim', 'plan_push_gone', 'poll_owner_json']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    if r.proname in ('plan_send', 'plan_unsend', 'plan_inbox', 'plan_dismiss') then
      execute format('grant execute on function %s to authenticated', r.sig);
    elsif r.proname in ('plan_push_claim', 'plan_push_gone') then
      execute format('grant execute on function %s to service_role', r.sig);
    end if;
  end loop;
end $$;

-- 8. 남은 행 정리 (pg_cron 이 이미 설치된 프로젝트에서만) ---------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $cron$ select cron.schedule('sweep-plan-shares', '37 * * * *', 'select public.plan_share_sweep()') $cron$;
  end if;
exception when others then
  raise notice 'sweep-plan-shares 예약을 건너뜀: %', sqlerrm;
end;
$$;
