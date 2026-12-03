-- 운영 API 역할은 safeupdate를 미리 불러와 WHERE 없는 UPDATE를 400으로 거절한다. 행이 하나여도 조건을 적는다
create or replace function public.friend_alert_ran(p_accepted boolean) returns void language sql security definer set search_path = '' as $$
  update public.friend_alert_health h
     set prepared_at = public.friend_now(),
         rejected_at = case when p_accepted then null when not p_accepted then public.friend_now() else h.rejected_at end
   where h.only_row
$$;
