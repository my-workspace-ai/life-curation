-- 테스터 의견 (계약 docs/api-contract.md "의견 보내기")
-- 회원은 send_feedback, 최고 관리자는 admin_* RPC로만 접근한다.

-- 본문에 회원이 적은 개인정보가 들어갈 수 있으므로 계정을 삭제하면 의견도 함께 지운다 (on delete cascade)
create table public.app_feedback (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  request_id  uuid not null,
  body        text not null check (char_length(body) between 1 and 500),
  app_version text check (char_length(app_version) <= 20),
  build       text check (char_length(build) <= 20),
  os          text check (char_length(os) <= 40),
  device      text check (char_length(device) <= 20),
  screen      text check (char_length(screen) <= 80),
  status      text not null default 'open' check (status in ('open', 'done')),
  created_at  timestamptz not null default now(),
  unique (user_id, request_id)
);

create index app_feedback_user_created_idx on public.app_feedback (user_id, created_at);
create index app_feedback_created_idx on public.app_feedback (created_at);
create index app_feedback_open_idx on public.app_feedback (id) where status = 'open';

alter table public.app_feedback enable row level security;
revoke all on table public.app_feedback from public, anon, authenticated, service_role;

create function public.purge_feedback()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.app_feedback
  where id in (select f.id from public.app_feedback f where f.created_at < now() - interval '180 days'
               order by f.created_at limit 500 for update skip locked);
$$;

-- 앱·기기 정보는 형식에 맞지 않으면 버리고 의견은 저장한다
create function public.feedback_meta(p_value text, p_pattern text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_value ~ p_pattern then p_value end;
$$;

-- 오류: 로그인하지 않음(익명 로그인·정지·탈퇴 포함) 42501 AUTH_REQUIRED, 본문 형식 22023 BAD_REQUEST, 하루 20건 초과 22023 LIMIT_EXCEEDED.
-- 같은 p_request_id 를 다시 보내면 먼저 저장한 의견을 그대로 두고 성공으로 끝낸다.
create function public.send_feedback(
  p_request_id  uuid,
  p_body        text,
  p_app_version text default null,
  p_build       text default null,
  p_os          text default null,
  p_device      text default null,
  p_screen      text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if not exists (select 1 from auth.users u where u.id = v_uid and not coalesce(u.is_anonymous, false)
                 and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  -- 줄바꿈과 탭만 허용한다. 글 방향을 바꾸는 문자는 관리자 화면의 표시를 바꾸므로 받지 않는다
  if p_request_id is null or p_body is null or char_length(p_body) not between 1 and 500 or p_body !~ '\S'
     or p_body ~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]' then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;

  -- 동시에 보낸 요청이 하루 상한을 넘지 못하게 회원마다 순서대로 처리한다
  perform pg_advisory_xact_lock(hashtextextended('send_feedback:' || v_uid::text, 0));
  if exists (select 1 from public.app_feedback f where f.user_id = v_uid and f.request_id = p_request_id) then
    return;
  end if;
  if (select count(*) from public.app_feedback f where f.user_id = v_uid
        and f.created_at >= date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul') >= 20 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  perform public.purge_feedback();

  insert into public.app_feedback (user_id, request_id, body, app_version, build, os, device, screen)
  values (
    v_uid, p_request_id, p_body,
    public.feedback_meta(p_app_version, '^[0-9A-Za-z.+-]{1,20}$'),
    public.feedback_meta(p_build, '^[0-9A-Za-z.]{1,20}$'),
    public.feedback_meta(p_os, '^[0-9A-Za-z. ]{1,40}$'),
    public.feedback_meta(p_device, '^[A-Za-z ]{1,20}$'),
    public.feedback_meta(p_screen, '^/(\[?[A-Za-z][A-Za-z+-]{0,19}\]?(/\[?[A-Za-z][A-Za-z+-]{0,19}\]?){0,2})?$')
  );
end;
$$;

-- 최신순. 다음 쪽은 마지막 항목의 id 를 p_before 로 보낸다. 회원은 공개 코스와 같은 익명 닉네임으로만 구분한다.
create function public.admin_list_feedback(p_limit integer default 30, p_before bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public.purge_feedback();
  return jsonb_build_object(
    'open_count', (select count(*) from public.app_feedback f
                   where f.status = 'open' and f.created_at >= now() - interval '180 days'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'nickname', public.anon_nickname(x.user_id), 'body', x.body, 'app_version', x.app_version,
        'build', x.build, 'os', x.os, 'device', x.device, 'screen', x.screen, 'status', x.status, 'created_at', x.created_at
      ) order by x.id desc)
      from (
        select f.* from public.app_feedback f
        where (p_before is null or f.id < p_before) and f.created_at >= now() - interval '180 days'
        order by f.id desc
        limit greatest(1, least(coalesce(p_limit, 30), 100))
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

-- 그 사이 지워진 의견이면 false
create function public.admin_set_feedback_done(p_id bigint, p_done boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_id is null or p_done is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.app_feedback f set status = case when p_done then 'done' else 'open' end where f.id = p_id;
  return found;
end;
$$;

revoke all on function public.purge_feedback() from public, anon, authenticated, service_role;
revoke all on function public.feedback_meta(text, text) from public, anon, authenticated, service_role;
revoke all on function public.send_feedback(uuid, text, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_list_feedback(integer, bigint) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_feedback_done(bigint, boolean) from public, anon, authenticated, service_role;
grant execute on function public.send_feedback(uuid, text, text, text, text, text, text) to authenticated;
grant execute on function public.admin_list_feedback(integer, bigint) to authenticated;
grant execute on function public.admin_set_feedback_done(bigint, boolean) to authenticated;

-- 의견이 한동안 없어도 180일이 지난 글을 지우게 매일 한 번 실행한다 (pg_cron 이 설치된 프로젝트에서만)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $cron$ select cron.schedule('purge-feedback', '23 18 * * *', 'select public.purge_feedback()') $cron$;
  end if;
exception when others then
  raise notice 'purge-feedback 예약을 건너뜀: %', sqlerrm;
end;
$$;
