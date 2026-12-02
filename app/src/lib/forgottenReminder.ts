/**
 * 리마인드 한 건 불러오기 (결과 화면·완료 알림에서 한 번 부른다).
 * 후보 조회(supabase-js, RLS 본인 행) → 노출 기록 읽기 → 선정 → 문구. 실패하면 null (리마인드는 없어도 되는 부가 기능).
 * 보여 준 뒤에는 markReminderShown(placeId) 로 기록한다 (보여 주지 못했으면 기록하지 않는다).
 */
import { pickForgottenPlace, REMINDER_FETCH_LIMIT, selectReminderRows, toReminderCandidates, type JustSaved, type ReminderPick } from './forgotten';
import { buildReminderCopy, type ReminderCopy } from './reminderCopy';
import { readReminderLog } from './reminderLogStorage';
import { supabase, SUPABASE_URL } from './supabase';

export interface ForgottenReminder {
  pick: ReminderPick;
  copy: ReminderCopy;
}

export async function loadForgottenReminder(justSaved: JustSaved, now: Date = new Date()): Promise<ForgottenReminder | null> {
  const client = supabase;
  if (!client) return null;
  try {
    const { data: session } = await client.auth.getSession();
    if (!session.session) return null;
    const { data, error } = await selectReminderRows((select) =>
      client
        .from('places')
        .select(select)
        .is('visited_at', null)
        .order('created_at', { ascending: true })
        .limit(REMINDER_FETCH_LIMIT),
    );
    if (error) {
      console.log(`[reminder] load failed: ${error.message}`);
      return null;
    }
    const pick = pickForgottenPlace(toReminderCandidates(data, SUPABASE_URL), justSaved, await readReminderLog(), now);
    return pick ? { pick, copy: buildReminderCopy(pick, now) } : null;
  } catch (e) {
    console.log(`[reminder] load failed: ${String(e)}`);
    return null;
  }
}
