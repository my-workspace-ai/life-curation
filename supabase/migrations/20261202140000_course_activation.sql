-- 코스 활성화 (2차 방문 감지, 설계 docs/product/course-and-review.md 8절, 계약 docs/api-contract.md "코스 활성화")
-- "오늘 이 코스로 가요"를 누르면 status = active, activated_at = now(). 한 사용자에 활성 코스는 하나뿐이다.
-- 방문 감지(지오펜싱)·알림은 기기 안에서만 하고 서버에는 위치를 보내지 않는다. 서버는 상태와 시각만 기록한다.
-- 활성 상태는 12시간 뒤 끝난 것으로 본다 (앱이 activated_at으로 판단하고, 다음 활성화나 상태 변경 때 정리된다).

alter table public.courses add column activated_at timestamptz;
alter table public.courses
  add constraint courses_activated_at_check check ((status = 'active') = (activated_at is not null));

-- 활성 코스는 사용자당 하나 (부분 유일 인덱스)
create unique index courses_one_active_per_user on public.courses (user_id) where status = 'active';

-- 코스 활성화: 날짜가 오늘(KST)이거나 비어 있는 코스만. 날짜가 비어 있으면 오늘로 채운다.
-- 이미 다녀온(done) 코스는 켤 수 없다. 다른 활성 코스는 planned로 되돌린다.
-- 오류: 없음·남의 것 = P0002 'NOT_FOUND', 날짜가 오늘이 아님·다녀온 코스 = 22023 'BAD_REQUEST'
create or replace function public.activate_course(p_course_id uuid)
returns public.courses
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_row public.courses;
begin
  if v_uid is null then
    raise exception 'activate_course: 로그인 필요' using errcode = '42501';
  end if;
  select * into v_row from public.courses c where c.id = p_course_id and c.user_id = v_uid for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_row.status = 'done' or (v_row.course_date is not null and v_row.course_date <> v_today) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;

  update public.courses c
     set status = 'planned', activated_at = null, updated_at = now()
   where c.user_id = v_uid and c.status = 'active' and c.id <> p_course_id;

  update public.courses c
     set status = 'active', activated_at = now(), course_date = coalesce(c.course_date, v_today), updated_at = now()
   where c.id = p_course_id
  returning c.* into v_row;
  return v_row;
end;
$$;

-- 상태 변경: planned·done만 (active는 activate_course로만). 활성 시각을 함께 지운다.
create or replace function public.set_course_status(p_course_id uuid, p_status text)
returns public.courses
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.courses;
begin
  if v_uid is null then
    raise exception 'set_course_status: 로그인 필요' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('planned', 'done') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.courses c
     set status = p_status, activated_at = null, updated_at = now()
   where c.id = p_course_id and c.user_id = v_uid
  returning c.* into v_row;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

revoke all on function public.activate_course(uuid) from public, anon;
grant execute on function public.activate_course(uuid) to authenticated;
