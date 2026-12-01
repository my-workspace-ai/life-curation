-- 관리자 화면: VIP 역할 (super_admin 한 단계 아래)
-- VIP는 가격 정책이 도입되면 최고 등급 플랜을 결제 없이 쓰는 회원이다. 지금은 my_plan()이 'premium'을 돌려주는 것까지만 한다.
-- 앱(최고 관리자)은 user ↔ vip 만 바꿀 수 있다. super_admin 지정·해제는 계속 SQL Editor에서만 한다 (docs/setup.md 6-2).

-- 1. 역할 값과 변경 기록 --------------------------------------------------------
alter table public.user_profiles drop constraint if exists user_profiles_role_check;
alter table public.user_profiles
  add constraint user_profiles_role_check check (role in ('user', 'vip', 'super_admin'));

alter table public.user_profiles
  add column if not exists role_updated_at timestamptz,
  add column if not exists role_updated_by uuid references auth.users (id) on delete set null;

-- 2. 역할 변경 (최고 관리자만, user ↔ vip) -----------------------------------------
-- 오류 코드: 42501 = 권한 없음(최고 관리자 아님·본인·다른 최고 관리자), 22023 = 허용하지 않는 역할, P0002 = 없는 회원
create or replace function public.admin_set_user_role(p_user_id uuid, p_role text)
returns table (user_id uuid, role text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current text;
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('user', 'vip') then
    raise exception 'admin_set_user_role: 앱에서는 user·vip만 지정할 수 있습니다' using errcode = '22023';
  end if;
  if p_user_id is null or p_user_id = auth.uid() then
    raise exception 'admin_set_user_role: 본인 역할은 바꿀 수 없습니다' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'admin_set_user_role: 없는 회원' using errcode = 'P0002';
  end if;

  -- 가입 트리거 이전 회원 등으로 행이 없으면 만든다
  insert into public.user_profiles (user_id) values (p_user_id) on conflict on constraint user_profiles_pkey do nothing;

  select p.role into v_current from public.user_profiles p where p.user_id = p_user_id for update;
  if v_current = 'super_admin' then
    raise exception 'admin_set_user_role: 최고 관리자의 역할은 SQL Editor에서만 바꿉니다' using errcode = '42501';
  end if;

  update public.user_profiles p
     set role = p_role,
         role_updated_at = now(),
         role_updated_by = auth.uid()
   where p.user_id = p_user_id;

  return query select p_user_id, p_role;
end;
$$;

revoke all on function public.admin_set_user_role(uuid, text) from public, anon;
grant execute on function public.admin_set_user_role(uuid, text) to authenticated;

-- 3. 플랜 판별 (결제 도입 전 연결점) ------------------------------------------------
-- 'premium' = VIP·최고 관리자, 'free' = 나머지·비로그인. 결제가 생기면 구독 상태와 합쳐 여기서 판별한다.
create or replace function public.my_plan()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.user_profiles p
      where p.user_id = auth.uid() and p.role in ('vip', 'super_admin')
    ) then 'premium'
    else 'free'
  end;
$$;

revoke all on function public.my_plan() from public, anon;
grant execute on function public.my_plan() to authenticated;

-- 4. 회원 목록: 이메일이 auth.users에 없으면 카카오 identity 이메일을 가려서 보인다 ----------------
-- (카카오 이메일 선택 동의 계정은 auth.users.email이 비고 identity_data에만 있다)
create or replace function public.admin_list_users(p_limit integer default 50, p_offset integer default 0)
returns table (
  user_id uuid,
  nickname text,
  email_masked text,
  role text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  post_count bigint,
  place_count bigint,
  analyses_30d bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_super_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select
    u.id,
    coalesce(u.raw_user_meta_data ->> 'name', u.raw_user_meta_data ->> 'nickname', u.raw_user_meta_data ->> 'full_name'),
    public.admin_mask_email(coalesce(
      nullif(u.email::text, ''),
      (select i.identity_data ->> 'email' from auth.identities i
        where i.user_id = u.id and i.identity_data ? 'email'
        order by i.created_at limit 1)
    )),
    coalesce(p.role, 'user'),
    u.created_at,
    u.last_sign_in_at,
    (select count(*) from public.posts po where po.user_id = u.id),
    (select count(*) from public.places pl where pl.user_id = u.id),
    (select count(*) from public.analyze_events e where e.user_id = u.id and e.created_at > now() - interval '30 days')
  from auth.users u
  left join public.user_profiles p on p.user_id = u.id
  order by u.last_sign_in_at desc nulls last, u.created_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 200))
  offset greatest(0, coalesce(p_offset, 0));
end;
$$;

revoke all on function public.admin_list_users(integer, integer) from public, anon;
grant execute on function public.admin_list_users(integer, integer) to authenticated;
