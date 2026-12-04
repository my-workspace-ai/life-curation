-- 바로 약속, 약속 시간, 약속 취소(20261204020000)를 되돌린다. vote_shares_down.sql 보다 먼저 실행한다 (vote_shares_down.sql 은 이 되돌리기를 하지 않았으면 멈춘다).
-- 시간, 취소 표시, 약속과 나만 저장한 코스의 짝, 담은 때의 날짜가 지워지며 복구할 수 없다. 바로 약속은 후보가 하나인 정한 투표로, 취소한 약속은 정하지 않고 마감한 투표로 남으며 친구의 받은 목록에는 나타나지 않는다.
-- 시간을 정했거나 정한 곳의 칸이 달라진 약속을 담은 코스는 되돌린 뒤 한 번 바뀐 것으로 보인다. 확인 값을 같은 세션에서 먼저 설정해야 실행된다: set lc.rollback = 'plan_lifecycle';
begin;
do $$ begin
  if current_setting('lc.rollback', true) is distinct from 'plan_lifecycle' then
    raise exception '되돌리기를 확인하지 않았다. 같은 세션에서 set lc.rollback = ''plan_lifecycle''; 를 먼저 실행한다';
  end if;
  if to_regclass('public.plan_connects') is not null then
    raise exception 'saved_mark_connect_down.sql 을 먼저 실행한다';
  end if;
end $$;
set local lock_timeout = '5s';
drop trigger plan_cancels_forget_user on auth.users;
drop trigger places_forget_plan_cancel_on_delete on public.places;
drop trigger places_forget_plan_cancel_on_update on public.places;
drop trigger friend_pairs_forget_plan_cancels on public.friend_pairs;
drop trigger friend_pairs_drop_plan_cancels on public.friend_pairs;
drop trigger friend_blocks_forget_plan_cancels on public.friend_blocks;
drop trigger polls_plan_time on public.polls;
drop trigger polls_direct_forgot on public.polls;
drop trigger polls_plan_cancelled on public.polls;
drop trigger polls_plan_deleted on public.polls;
drop trigger polls_linked_course on public.polls;
drop trigger polls_course_taken on public.polls;
update public.plan_shares s set withdrawn_at = clock_timestamp()
 where s.withdrawn_at is null and exists (select 1 from public.polls p where p.id = s.poll_id and p.cancelled_at is not null);

-- 앞 마이그레이션의 정의로 되돌린다 (권한은 create or replace 가 유지한다)
create or replace function public.poll_plan_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.decided_position is not null and public.poll_is_closed(p) then coalesce(
    public.poll_course_json(p),
    (select jsonb_build_object('date', public.poll_plan_date(p), 'transport', 'walk', 'total_distance_m', 0,
       'stops', jsonb_build_array(jsonb_build_object(
         'slot', case p.kind when 'meal' then 'lunch' when 'cafe' then 'cafe' when 'sight' then 'sight' when 'bar' then 'dinner'
                 else case when o.category ~ '카페|커피|디저트|베이커리' then 'cafe' else 'lunch' end end,
         'place_name', o.place_name, 'address', o.address, 'category', o.category, 'lat', o.lat, 'lng', o.lng, 'leg_distance_m', null)))
     from public.poll_options o where o.poll_id = p.id and o.position = p.decided_position)) end;
$$;

create or replace function public.poll_plan_mark(p_plan jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select md5(jsonb_build_array(p_plan -> 'date', p_plan -> 'transport',
    (select jsonb_agg(jsonb_build_array(s -> 'slot', s -> 'place_name', s -> 'address', s -> 'lat', s -> 'lng') order by i)
     from jsonb_array_elements(p_plan -> 'stops') with ordinality t (s, i)))::text);
$$;

create or replace function public.plan_share_live(s public.plan_shares, p public.polls, f public.friend_pairs) returns boolean language sql stable security definer set search_path = '' as $$
  select s.withdrawn_at is null and f.active and s.sent_at > f.connected_at and s.sent_at > coalesce(p.reopened_at, '-infinity')
     and p.purge_at > now() and p.hidden_at is null
     and public.friend_is_active(f.user_a) and public.friend_is_active(f.user_b) and not public.friend_blocked_between(f.user_a, f.user_b)
$$;

create or replace function public.plan_share_sweep() returns void language sql security definer set search_path = '' as $$
  delete from public.plan_shares s where s.id in (
    select x.id from public.plan_shares x
     where not exists (select 1 from public.polls p where p.id = x.poll_id) or not exists (select 1 from public.friend_pairs f where f.id = x.pair_id)
     limit 200 for update skip locked)
$$;

create or replace function public.purge_expired_polls()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.polls where id in (select p.id from public.polls p where p.purge_at <= now() order by p.purge_at limit 50
    for update skip locked);
$$;

create or replace function public.close_poll(p_poll_id uuid, p_position smallint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_poll public.polls;
begin
  if v_uid is null then
    raise exception 'close_poll: 로그인 필요' using errcode = '42501';
  end if;
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_position is not null and not exists (select 1 from public.poll_options o where o.poll_id = p_poll_id and o.position = p_position) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.polls p
     set closed_at = coalesce(p.closed_at, least(now(), p.closes_at)), decided_position = p_position
   where p.id = p_poll_id
  returning * into v_poll;
  return public.poll_owner_json(v_poll);
end;
$$;

create or replace function public.save_received_course(p_token text, p_replace boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_poll record;
  v_course public.courses;
  v_stop jsonb;
  v_pos smallint := 0;
  v_place uuid;
  v_existing boolean;
begin
  -- 회원 행을 먼저 잠근다. 순서가 반대면 탈퇴와 교착이 생긴다
  perform 1 from auth.users u where u.id = v_uid and not coalesce(u.is_anonymous, false)
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now()) for key share;
  if not found then
    raise exception 'save_received_course: 로그인 필요' using errcode = '42501';
  end if;
  perform public.drawer_rows_lock(v_uid);
  -- 투표와 코스를 한 문장에서 읽어 떼거나 고치는 중인 값이 섞이지 않게 한다
  select p.id, p.user_id, p.region_label, public.poll_plan_json(p) as plan into v_poll
  from public.polls p where p.token = p_token and p.purge_at > now() and p.hidden_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.user_id = v_uid then
    return jsonb_build_object('own_poll_id', v_poll.id);
  end if;
  select * into v_course from public.courses c where c.user_id = v_uid and c.received_token = p_token for no key update;
  v_existing := found;
  if v_existing and p_replace is not true then
    return jsonb_build_object('course_id', v_course.id, 'created', false, 'replaced', false);
  end if;
  if v_poll.plan is null then
    raise exception 'NOT_DECIDED' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(v_poll.plan -> 'stops') s where jsonb_typeof(s -> 'lat') <> 'number' or jsonb_typeof(s -> 'lng') <> 'number') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if v_existing then
    -- 후기를 쓰는 중이면 기다렸다가 확인한다
    perform 1 from public.course_stops s where s.course_id = v_course.id order by s.position for update;
    if v_course.status <> 'planned' or exists (select 1 from public.reviews r join public.course_stops s on s.id = r.stop_id where s.course_id = v_course.id) then
      raise exception 'NOT_REPLACEABLE' using errcode = '22023';
    end if;
  elsif (select count(*) from public.courses c where c.user_id = v_uid) >= 200 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  if public.analyze_consume_quota(array['plan-receive:user:' || v_uid || ':d:' || to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD')], array[20], array[172800]) > 0 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if v_existing then
    -- 빠지는 장소는 서랍 여유 7일을 남긴다
    perform public.drawer_hold_ended(v_uid, (select array_agg(s.place_id) from public.course_stops s where s.course_id = v_course.id and s.place_id is not null), public.drawer_course_until(v_course));
    delete from public.course_stops s where s.course_id = v_course.id;
    update public.courses c
       set title = v_poll.region_label || ' 약속', region_label = v_poll.region_label, course_date = (v_poll.plan ->> 'date')::date,
           transport = v_poll.plan ->> 'transport', total_distance_m = (v_poll.plan ->> 'total_distance_m')::integer,
           received_mark = public.poll_plan_mark(v_poll.plan), updated_at = now()
     where c.id = v_course.id;
  else
    insert into public.courses (user_id, title, region_label, course_date, transport, total_distance_m, received_token, received_mark)
    values (v_uid, v_poll.region_label || ' 약속', v_poll.region_label, (v_poll.plan ->> 'date')::date, v_poll.plan ->> 'transport',
            (v_poll.plan ->> 'total_distance_m')::integer, p_token, public.poll_plan_mark(v_poll.plan))
    returning * into v_course;
  end if;
  for v_stop in select s from jsonb_array_elements(v_poll.plan -> 'stops') with ordinality t (s, i) order by i loop
    v_place := public.received_place(v_uid, v_stop);
    insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, leg_distance_m)
    select v_course.id, v_uid, v_pos, v_stop ->> 'slot', case when v_place is null then 'suggested' else 'saved' end, v_place,
           v_stop ->> 'place_name', v_stop ->> 'address', v_stop ->> 'category', (v_stop ->> 'lat')::double precision, (v_stop ->> 'lng')::double precision,
           m.naver, m.kakao, (v_stop ->> 'leg_distance_m')::integer
    from public.poll_map_links(v_stop ->> 'place_name', v_stop ->> 'address', (v_stop ->> 'lat')::double precision, (v_stop ->> 'lng')::double precision) m;
    v_pos := v_pos + 1;
  end loop;
  return jsonb_build_object('course_id', v_course.id, 'created', not v_existing, 'replaced', v_existing);
end;
$$;

create or replace function public.received_plans()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'received_plans: 로그인 필요' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'course_id', c.id, 'token', c.received_token, 'title', c.title, 'date', c.course_date, 'status', c.status, 'created_at', c.created_at,
        'place_name', (select s.place_name from public.course_stops s where s.course_id = c.id order by s.position limit 1),
        'stop_count', (select count(*) from public.course_stops s where s.course_id = c.id),
        'link', case when x.id is null then 'closed' when x.plan is null then 'undecided' else 'open' end,
        'changed', x.plan is not null and public.poll_plan_mark(x.plan) <> c.received_mark,
        'replaceable', x.plan is not null and c.status = 'planned'
          and not exists (select 1 from public.reviews r join public.course_stops s on s.id = r.stop_id where s.course_id = c.id)
      ) order by c.created_at desc, c.id)
    from public.courses c
    left join lateral (
      select p.id, public.poll_plan_json(p) as plan from public.polls p
      where p.token = c.received_token and p.purge_at > now() and p.hidden_at is null) x on true
    where c.user_id = v_uid and c.received_token is not null), '[]'::jsonb);
end;
$$;

create or replace function public.plan_share_items(p_user uuid)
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

create or replace function public.plan_dismiss(p_share_id uuid) returns void language plpgsql security definer set search_path = '' as $$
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

drop function public.plan_cancel_push_claim(uuid, uuid);
drop function public.create_plan(uuid, uuid, uuid, date, text, uuid[]);
drop function public.plan_region(text);
drop function public.cancel_plan(uuid);
drop function public.plan_cancel_items(uuid);
drop function public.plan_is_cancelled(uuid, text);
drop function public.plan_cancels_forget();
drop function public.plan_cancels_forget_place();
drop function public.plan_received_json(uuid, jsonb);
drop function public.poll_plan_cancelled();
drop function public.poll_direct_forgot();
drop function public.plan_cancel_record(public.polls, boolean, boolean);
drop function public.set_poll_when(uuid, date, text);
drop function public.poll_plan_time_check();
drop function public.link_poll_course(uuid, uuid);
drop function public.poll_course_linked();
drop function public.poll_course_taken();
drop function public.poll_stop_slot(text, text);
drop function public.poll_category_kind(text);
drop table public.plan_cancels;
drop index public.courses_received_holder_idx;
alter table public.courses drop constraint courses_received_values_check, drop column received_date, drop column received_time, drop column received_cancelled_at;
alter table public.polls drop constraint polls_plan_time_date_check, drop constraint polls_cancelled_check,
  drop column linked_course_id, drop column plan_time, drop column direct, drop column cancelled_at, drop column cancelled_position;
delete from public.analyze_rate_limits where key like 'plan-cancel-push:%';
notify pgrst, 'reload schema';
commit;
