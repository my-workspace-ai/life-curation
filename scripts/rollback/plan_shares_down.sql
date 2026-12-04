-- 친구에게 약속 보내기(20261203160000)를 되돌린다. 20261204010000 을 적용했으면 vote_shares_down.sql 을 먼저 실행한다 (아니면 멈춘다).
-- friends_down.sql 보다 먼저 실행한다 (반대로 실행하면 friends_down.sql 이 의존 오류로 멈춘다).
-- 보낸 기록이 모두 지워지며 복구할 수 없다. 투표와 담은 코스는 남는다. polls 함수와 앱은 이 마이그레이션이 없는 서버로 동작한다.
-- 확인 값을 같은 세션에서 먼저 설정해야 실행된다: set lc.rollback = 'plan_shares';
begin;
do $$ begin
  if current_setting('lc.rollback', true) is distinct from 'plan_shares' then
    raise exception '되돌리기를 확인하지 않았다. 같은 세션에서 set lc.rollback = ''plan_shares''; 를 먼저 실행한다';
  end if;
  if to_regprocedure('public.plan_vote_items(uuid)') is not null then
    raise exception 'vote_shares_down.sql 을 먼저 실행한다';
  end if;
end $$;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $cron$ select cron.unschedule(jobid) from cron.job where jobname = 'sweep-plan-shares' $cron$;
  end if;
end $$;

-- 20261203020000 의 정의로 되돌린다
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
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;
drop trigger polls_forget_plan_shares on public.polls;
drop trigger friend_pairs_forget_plan_shares on public.friend_pairs;
drop function public.plan_shares_forget();
drop function public.plan_push_gone(text[], timestamptz);
drop function public.plan_push_claim(uuid, uuid, uuid[]);
drop function public.plan_dismiss(uuid);
drop function public.plan_inbox(boolean);
drop function public.plan_unsend(uuid, uuid[]);
drop function public.plan_send(uuid, uuid[]);
drop function public.plan_share_items(uuid);
drop function public.plan_share_live(public.plan_shares, public.polls, public.friend_pairs);
drop function public.plan_share_sweep();
drop table public.plan_shares;
delete from public.analyze_rate_limits where key like 'plan-send:%' or key like 'plan-push:%';
notify pgrst, 'reload schema';
commit;
