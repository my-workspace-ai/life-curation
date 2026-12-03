-- 친구가 수락하면 바로 연결한다 (설계·위협 모델 docs/product/friends-overlap.md 2-1절, API 명세 docs/api-contract.md "친구")
-- 1. 초대를 만든 것이 초대한 사람의 동의다. 새 앱이 만든 초대(direct)만 바로 연결한다. 빌드 8이 만든 초대와 빌드 8의 수락은 확인 숫자를 그대로 사용한다.
-- 2. friend_create_invite, friend_accept_invite, friend_confirm_invite는 바꾸지 않는다.
-- 3. 잠금 순서는 회원 → 프로필(id 순서) → 초대 → 연결이다. friend_confirm_invite, friend_block과 같다.

alter table public.friend_invites add column direct boolean not null default false;   -- 수락하면 바로 연결한다
-- 바로 연결된 사실을 아직 보지 않은 초대한 사람. 본인에게만 보인다
alter table public.friend_pairs add column unseen_by uuid check (unseen_by in (user_a, user_b));

-- 끊으면 새로 연결됨 표시도 지운다 (그 뒤 확인 숫자로 다시 연결했을 때 남지 않게)
create or replace function public.friend_end_pair(p_pair uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.friend_mark_evaded(auth.uid(), p_pair, true);
  update public.friend_pairs f set active = false, ended_at = now(), unseen_by = null,
         name_a = (select n.nickname from public.friend_profiles n where n.user_id = f.user_a),
         name_b = (select n.nickname from public.friend_profiles n where n.user_id = f.user_b)
   where f.id = p_pair and f.active;
  perform public.friend_clear_pair(p_pair);
end;
$$;

-- 상한과 만료(48시간)는 friend_create_invite와 함께 센다
create function public.friend_create_direct_invite() returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := public.friend_create_invite();
begin
  update public.friend_invites f set direct = true where f.id = (v ->> 'id')::uuid;
  return v || jsonb_build_object('direct', true);
end;
$$;

-- 새 앱이 수락 화면의 안내를 고를 수 있게 direct를 더한다
create or replace function public.friend_peek_invite(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v jsonb;
  v_inviter uuid;
begin
  select jsonb_build_object('nickname', pr.nickname, 'expires_at', f.expires_at, 'direct', f.direct), f.inviter_id into v, v_inviter
    from public.friend_invites f join public.friend_profiles pr on pr.user_id = f.inviter_id
   where f.code_hash = public.friend_code_hash(p_code) and f.status = 'open' and f.expires_at > now()
     and public.friend_is_active(f.inviter_id) and not public.friend_blocked_between(f.inviter_id, v_uid);
  if v is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_invite_mine(v_uid, v_inviter);
  return v;
end;
$$;

-- 새 앱의 수락. direct 초대면 그 자리에서 연결하고 아니면 friend_accept_invite로 처리해 확인 숫자를 돌려준다.
-- 이름을 생략하면 이미 정한 이름을 사용한다. 응답을 받지 못해 다시 불러도 같은 결과를 준다
create function public.friend_join_invite(p_code text, p_nickname text default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v_inviter uuid;
  f public.friend_invites;
  v_pair uuid;
  v_nick text;
begin
  select x.inviter_id into v_inviter from public.friend_invites x where x.code_hash = public.friend_code_hash(p_code);
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_lock_two(v_uid, v_inviter);
  perform public.friend_me();   -- 잠금을 기다리는 동안 탈퇴했거나 정지됐는지
  select * into f from public.friend_invites x where x.code_hash = public.friend_code_hash(p_code) for update;
  if not found or not public.friend_is_active(v_inviter) or public.friend_blocked_between(v_inviter, v_uid) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select pr.nickname into v_nick from public.friend_profiles pr where pr.user_id = v_inviter;
  if f.status = 'closed' and f.acceptor_id = v_uid then
    select p.id into v_pair from public.friend_pairs p where p.active and p.user_a = least(v_uid, v_inviter) and p.user_b = greatest(v_uid, v_inviter);
    if v_pair is not null then return jsonb_build_object('result', 'connected', 'pair_id', v_pair, 'nickname', v_nick); end if;
  end if;
  if f.status = 'closed' or (f.status = 'accepted' and f.acceptor_id <> v_uid) or f.expires_at <= now() then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.friend_invite_mine(v_uid, v_inviter);
  if p_nickname is not null then
    perform public.friend_set_profile(p_nickname, coalesce((select pr.paused from public.friend_profiles pr where pr.user_id = v_uid), false));
  elsif not exists (select 1 from public.friend_profiles pr where pr.user_id = v_uid) then
    raise exception 'NICKNAME_REQUIRED' using errcode = '22023';
  end if;

  if not f.direct then
    if f.status = 'accepted' then
      return jsonb_build_object('result', 'check', 'id', f.id, 'nickname', v_nick, 'check_code', f.check_code);
    end if;
    return jsonb_build_object('result', 'check')
      || public.friend_accept_invite(p_code, (select pr.nickname from public.friend_profiles pr where pr.user_id = v_uid));
  end if;

  if public.friend_count(v_uid) >= 10 then raise exception 'LIMIT_EXCEEDED' using errcode = '22023'; end if;
  if public.friend_count(v_inviter) >= 10 then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- 다시 연결하면 앞의 행을 이어서 사용한다. 첫 비교와 상한을 다시 주지 않는다
  insert into public.friend_pairs as p (user_a, user_b, requested_at, accepted_at, seen_a, seen_b, unseen_by)
  values (least(v_uid, v_inviter), greatest(v_uid, v_inviter), f.created_at, now(), public.friend_week(), public.friend_week(), v_inviter)
  on conflict (user_a, user_b) do update
     set active = true, ended_at = null, name_a = null, name_b = null, requested_at = excluded.requested_at, accepted_at = excluded.accepted_at, connected_at = now(),
         seen_a = excluded.seen_a, seen_b = excluded.seen_b, unseen_by = excluded.unseen_by
   where not p.active
  returning p.id into v_pair;
  perform public.friend_clear_pair(v_pair);
  update public.friend_invites x set status = 'closed', check_code = null, acceptor_id = v_uid
   where x.id = f.id;
  -- 두 사람 사이에 남은 다른 수락도 끝낸다
  update public.friend_invites x set status = 'closed', check_code = null
   where x.status = 'accepted' and (x.inviter_id, x.acceptor_id) in ((v_uid, v_inviter), (v_inviter, v_uid));
  return jsonb_build_object('result', 'connected', 'pair_id', v_pair, 'nickname', v_nick);
end;
$$;

-- 초대한 사람이 새로 연결된 친구를 확인했다. 본인의 표시만 지우고 상대의 응답은 바뀌지 않는다
create function public.friend_ack_friends(p_pair_ids uuid[]) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  if coalesce(cardinality(p_pair_ids), 0) not between 1 and 100 then raise exception 'BAD_REQUEST' using errcode = '22023'; end if;
  update public.friend_pairs p set unseen_by = null where p.id = any (p_pair_ids) and p.unseen_by = v_uid;
end;
$$;

-- friends에 is_new, invites에 direct를 더한다
create or replace function public.friend_state() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
begin
  return jsonb_build_object(
    'profile', (select jsonb_build_object('nickname', f.nickname, 'paused', f.paused, 'hidden_until', case when f.hidden_until > now() then f.hidden_until end) from public.friend_profiles f where f.user_id = v_uid),
    'next_batch_at', public.friend_next_week_at(),
    'friends', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', f.nickname, 'overlap_count', public.friend_overlap_count(p.id, case when p.user_a = v_uid then p.seen_a else p.seen_b end, v_uid),
               'is_new', p.unseen_by is not distinct from v_uid) order by p.connected_at, p.id), '[]')
        from public.friend_pairs p
        join public.friend_profiles f on f.user_id = case when p.user_a = v_uid then p.user_b else p.user_a end
       where p.active and v_uid in (p.user_a, p.user_b) and public.friend_is_active(f.user_id)),
    -- 지금 보이지 않는 연결(이유 구분 없음). 완전히 끊거나 차단할 수 있다
    'past', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', coalesce(case when p.user_a = v_uid then p.name_b else p.name_a end, f.nickname)) order by p.id), '[]')
        from public.friend_pairs p
        join public.friend_profiles f on f.user_id = case when p.user_a = v_uid then p.user_b else p.user_a end
       where v_uid in (p.user_a, p.user_b) and (not p.active or not public.friend_is_active(f.user_id))
         and not exists (select 1 from public.friend_blocks b where b.user_id = v_uid and b.blocked_user_id = f.user_id)),
    -- 내 초대를 수락한 사람 (확인 숫자는 주지 않는다)
    'requests', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'nickname', f.nickname) order by x.created_at, x.id), '[]')
        from public.friend_invites x join public.friend_profiles f on f.user_id = x.acceptor_id
       where x.inviter_id = v_uid and x.status = 'accepted' and x.expires_at > now() and public.friend_is_active(x.acceptor_id)),
    -- 내가 수락하고 확정을 기다리는 것
    'waiting', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'nickname', f.nickname, 'check_code', x.check_code) order by x.created_at, x.id), '[]')
        from public.friend_invites x join public.friend_profiles f on f.user_id = x.inviter_id
       where x.acceptor_id = v_uid and x.status = 'accepted' and x.expires_at > now() and public.friend_is_active(x.inviter_id)),
    'invites', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'expires_at', x.expires_at, 'direct', x.direct) order by x.created_at, x.id), '[]')
        from public.friend_invites x where x.inviter_id = v_uid and x.status = 'open' and x.expires_at > now()),
    'blocks', (
      select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'nickname', b.nickname) order by b.created_at, b.id), '[]')
        from public.friend_blocks b where b.user_id = v_uid));
end;
$$;

-- 권한 (create or replace한 함수는 앞의 권한을 유지한다)
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname = any (array['friend_create_direct_invite', 'friend_join_invite', 'friend_ack_friends']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;
