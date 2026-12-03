-- 친구 연결과 저녁 알림(20261202220000, 20261202230000, 20261203000000), 바로 연결(20261203120000), 초대 장소(20261203140000)를 되돌린다. 뒤의 두 개는 적용하지 않았어도 된다. 절차: docs/setup.md 6-5
-- 주의: 친구 연결, 초대, 차단, 숨기기, 겹친 곳, 알림 등록이 모두 지워지며 복구할 수 없다. 회원의 저장한 곳(posts, places)은 친구의 초대에서 저장한 것까지 남으므로 posts의 'friend' 플랫폼 허용은 되돌리지 않는다.
-- 확인 값을 같은 세션에서 먼저 설정해야 실행된다: set lc.rollback = 'friends';
begin;
do $$ begin
  if current_setting('lc.rollback', true) is distinct from 'friends' then
    raise exception '되돌리기를 확인하지 않았다. 같은 세션에서 set lc.rollback = ''friends''; 를 먼저 실행한다';
  end if;
end $$;
set local lock_timeout = '5s';

drop trigger friend_evidence_from_cache on public.analyze_cache;
drop trigger friend_place_deleted on public.places;
drop trigger friend_place_edited on public.places;
-- auth.users는 Supabase 역할의 소유라 트리거를 직접 지울 수 없다. 함수와 함께 지운다
drop function public.friend_withdraw_lock() cascade;

-- 위 마이그레이션이 만든 것만 이름으로 지운다. 나중에 만든 것이 의존하면 cascade 없이 실패한다
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
    'friend_valid_point', 'friend_evidence_hash', 'friend_add_evidence', 'friend_evidence_from_cache', 'friend_name_key', 'friend_name_sig',
    'friend_is_generic', 'friend_base_name', 'friend_hide_keys', 'friend_road_no', 'friend_distance_m', 'friend_same_place', 'friend_limit',
    'friend_now', 'friend_is_active', 'friend_me', 'friend_blocked_between', 'friend_week', 'friend_next_week_at', 'friend_is_analyzed',
    'friend_is_hidden', 'friend_pool', 'friend_is_paused', 'friend_visible_matches', 'friend_shown_matches', 'friend_reveal_keys',
    'friend_add_reveal', 'friend_mark_evaded', 'friend_place_changed', 'friend_sweep', 'friend_purge', 'friend_week_room', 'friend_lock_users',
    'friend_run_batch', 'friend_clear_pair', 'friend_end_pair', 'friend_lock_two', 'friend_count', 'friend_code_hash', 'friend_set_profile',
    'friend_create_invite', 'friend_cancel_invite', 'friend_invite_mine', 'friend_peek_invite', 'friend_accept_invite', 'friend_confirm_invite',
    'friend_disconnect', 'friend_block', 'friend_unblock', 'friend_candidates', 'friend_set_place_excluded', 'friend_overlaps',
    'friend_overlap_count', 'friend_state', 'friend_evening_at', 'friend_today', 'friend_next_evening', 'friend_was_revealed',
    'friend_instant_allowed', 'friend_day_seen', 'friend_day_used', 'friend_compare_saves', 'friend_saved_overlaps', 'friend_ack_notices',
    'friend_set_alert', 'friend_alert_ready', 'friend_register_push', 'friend_push_registered', 'friend_unregister_push', 'friend_alert_day',
    'friend_alert_items', 'friend_alert_ran', 'friend_alert_prepare', 'friend_alert_compare', 'friend_alert_finish', 'friend_alert_claim',
    'friend_alert_result', 'friend_alert_tickets', 'friend_create_direct_invite', 'friend_join_invite', 'friend_ack_friends',
    'friend_area', 'friend_url_encode', 'friend_map_links', 'friend_invite_category', 'friend_invite_place_ok', 'friend_invite_rows',
    'friend_invite_places_json', 'friend_invite_candidates', 'friend_public_invite', 'friend_my_same_place', 'friend_save_invite_places']) loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;
drop table if exists public.friend_invite_places;
drop table
  public.friend_profiles, public.friend_invites, public.friend_pairs, public.friend_blocks, public.friend_hidden_places, public.friend_compared,
  public.friend_judged, public.friend_matches, public.friend_reveals, public.friend_place_evidence, public.friend_save_usage,
  public.friend_compare_attempts, public.friend_push_tokens, public.friend_alert_runs, public.friend_alerts, public.friend_alert_sends,
  public.friend_alert_health;
commit;
