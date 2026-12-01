-- 가 봤어요 + 한 줄 기록 (계약 docs/api-contract.md "가 봤어요 + 한 줄 기록")
-- 앱이 supabase-js로 rpc/set_place_visit을 직접 부른다. 변경은 이 함수(security definer, 입력 검증)로만 하고
-- 테이블 update 권한은 주지 않는다.
-- 오류 구분: 장소가 없거나 남의 것 = errcode P0002 + message 'NOT_FOUND', 입력 형식·길이 = errcode 22023 + message 'BAD_REQUEST'.

-- 1. 컬럼 ----------------------------------------------------------------------
-- visited_at null = 아직 안 감. visit_note는 null 또는 앞뒤 공백 문자를 뺀 1~200자(char_length = 코드 포인트).
-- 공백 문자 = 스페이스·탭·줄바꿈(LF)·CR·VT·FF·NEL과 유니코드 공백(NBSP, U+1680, U+2000~200A, U+200B, U+2028·2029, U+202F, U+205F, U+3000, BOM).
-- 같은 문자 집합을 아래 check 제약과 set_place_visit 두 곳에 쓴다 (바꿀 때 함께 바꾼다).
-- 기록만 있고 방문 시각이 없는 상태는 만들지 않는다 (visit_note가 있으면 visited_at도 있다).
alter table public.places
  add column visited_at timestamptz,
  add column visit_note text;

alter table public.places
  add constraint places_visit_note_check
    check (visit_note is null or (
      visit_note = btrim(visit_note, E' \t\n\r\x0B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u200B\u2028\u2029\u202F\u205F\u3000\uFEFF')
      and char_length(visit_note) between 1 and 200
    )),
  add constraint places_visit_note_requires_visited_check
    check (visit_note is null or visited_at is not null);

-- 2. 방문 표시·기록 ---------------------------------------------------------------
-- p_visited = true: visited_at은 기존 값 유지(없으면 now()), visit_note = 정규화한 p_note.
-- p_visited = false: visited_at·visit_note 모두 null (p_note는 쓰지 않으므로 검증하지 않는다).
create or replace function public.set_place_visit(
  p_place_id uuid,
  p_visited boolean,
  p_note text
) returns public.places
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_note text;
  v_row public.places;
begin
  if v_uid is null then
    raise exception 'set_place_visit: 로그인 필요' using errcode = '42501';
  end if;
  if p_visited is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;

  if p_visited then
    -- 앞뒤 공백 문자(위 check 제약과 같은 집합)를 지우고, 비면 null. 길이는 정리한 뒤 잰다
    v_note := nullif(btrim(p_note, E' \t\n\r\x0B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u200B\u2028\u2029\u202F\u205F\u3000\uFEFF'), '');
    if char_length(v_note) > 200 then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
  end if;

  update public.places pl
     set visited_at = case when p_visited then coalesce(pl.visited_at, now()) else null end,
         visit_note = case when p_visited then v_note else null end,
         updated_at = now()
   where pl.id = p_place_id
     and pl.user_id = v_uid
  returning pl.* into v_row;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return v_row;
end;
$$;

-- 3. 권한 ------------------------------------------------------------------------
-- 이 프로젝트는 새 함수에 API 역할 기본 권한을 기대하지 않는다 → PUBLIC 기본 실행 권한을 회수하고 authenticated에만 준다.
-- 테이블 권한은 그대로(authenticated: select·delete). 새 컬럼은 테이블 단위 select 권한에 포함된다. update는 위 함수로만.
revoke all on function public.set_place_visit(uuid, boolean, text) from public, anon;
grant execute on function public.set_place_visit(uuid, boolean, text) to authenticated;
