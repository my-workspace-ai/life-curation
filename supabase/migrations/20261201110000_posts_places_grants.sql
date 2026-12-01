-- posts·places 테이블 권한: RLS 정책(본인 행 조회·삭제)이 동작하려면 authenticated 역할에 테이블 권한이 있어야 한다.
-- 이 프로젝트는 public 스키마 새 테이블에 API 역할 기본 권한을 주지 않아 앱 조회가 "permission denied for table posts"로 실패했다.
-- 추가는 save_analysis(security definer)로만 하므로 insert·update 권한은 주지 않는다.

revoke all on table public.posts from anon, authenticated;
revoke all on table public.places from anon, authenticated;
grant select, delete on table public.posts to authenticated;
grant select, delete on table public.places to authenticated;
grant select, insert, update, delete on table public.posts to service_role;
grant select, insert, update, delete on table public.places to service_role;
