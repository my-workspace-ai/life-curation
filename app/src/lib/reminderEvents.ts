/**
 * 리마인드 노출과 코스 도착 알림 열람을 서버(reminder_events)에 남긴다. 관리자 핵심 지표(리마인드 → 방문, 코스 퍼널)가 이 기록을 집계한다.
 * 재노출 간격은 기기 로컬 기록(reminderLogStorage.ts)으로 판단하고, 서버 기록은 집계에만 사용한다.
 * 로그인하지 않았거나 실패해도 앱 흐름은 막지 않는다 (await 해도 예외를 던지지 않는다).
 * 서버: log_reminder_shown / log_course_arrival_opened (supabase/migrations/20261202180000_admin_insights.sql)
 */
import { shouldRetryReminder } from './reminderOutbox';
import { supabase } from './supabase';

export type ReminderChannel = 'result' | 'notification';

async function signedIn(): Promise<boolean> {
  if (!supabase) return false;
  const { data } = await supabase.auth.getSession();
  return data.session !== null;
}

/**
 * 리마인드를 보여 줬다. at = 공유 확장이 알림을 보낸 시각 (notification 만, result 는 서버가 지금 시각으로 기록).
 * 돌려주는 값: 서버가 처리했거나 다시 보낼 필요가 없으면 true, 나중에 다시 보내야 하면 false
 */
export async function logReminderShown(placeId: string, channel: ReminderChannel, at?: Date): Promise<boolean> {
  try {
    if (!supabase || !(await signedIn())) return false;
    const { error } = await supabase.rpc('log_reminder_shown', { p_place_id: placeId, p_channel: channel, p_shown_at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null });
    if (!error) return true;
    console.log(`[reminder-event] shown error code=${error.code}`);
    return !shouldRetryReminder(error.code);
  } catch (e) {
    console.log(`[reminder-event] shown error=${String(e)}`);
    return false;
  }
}

/** 코스 도착 알림을 눌러 열었다 */
export async function logCourseArrivalOpened(stopId: string): Promise<void> {
  try {
    if (!supabase || !(await signedIn())) return;
    const { error } = await supabase.rpc('log_course_arrival_opened', { p_stop_id: stopId });
    if (error) console.log(`[reminder-event] arrival error code=${error.code}`);
  } catch (e) {
    console.log(`[reminder-event] arrival error=${String(e)}`);
  }
}
