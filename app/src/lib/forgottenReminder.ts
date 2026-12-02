/**
 * 리마인드 불러오기 (결과 화면·공유 완료 알림 후보).
 * 후보 조회(supabase-js, RLS 본인 행) → 노출 기록 읽기 → 선정 → 문구. 실패하면 null·빈 배열 (리마인드는 없어도 되는 부가 기능).
 * 보여 준 뒤에는 markReminderShown(placeId) 로 기록한다 (보여 주지 못했으면 기록하지 않는다).
 */
import {
  rankForgottenPlaces,
  REMINDER_FETCH_LIMIT,
  REMINDER_URGENT_LIMIT,
  selectReminderCandidateRows,
  toReminderCandidates,
  urgentDeadlineWindow,
  type JustSaved,
  type ReminderPick,
} from './forgotten';
import { buildReminderCopy, type ReminderCopy } from './reminderCopy';
import { readReminderLog } from './reminderLogStorage';
import { supabase, SUPABASE_URL } from './supabase';

export interface ForgottenReminder {
  pick: ReminderPick;
  copy: ReminderCopy;
}

/** 나중에 갈 곳은 리마인드하지 않는다. 조회하지 못하면(마이그레이션 전 서버 등) 빼지 않는다 */
async function laterPlaceIds(client: NonNullable<typeof supabase>): Promise<Set<string>> {
  try {
    const { data } = await client.from('places').select('id').not('later_at', 'is', null);
    return new Set((data ?? []).map((r) => String(r.id)));
  } catch {
    return new Set();
  }
}

/** 우선순위대로 최대 limit 곳. 로그인하지 않았거나 실패하면 빈 배열 */
export async function loadForgottenReminders(justSaved: JustSaved, limit: number, now: Date = new Date()): Promise<ForgottenReminder[]> {
  const client = supabase;
  if (!client) return [];
  try {
    const { data: session } = await client.auth.getSession();
    if (!session.session) return [];
    const window = urgentDeadlineWindow(now);
    const later = laterPlaceIds(client);
    const { data, error } = await selectReminderCandidateRows((select, scope) => {
      const base = client.from('places').select(select).is('visited_at', null);
      return scope === 'urgent'
        ? base.gte('ends_on', window.from).lte('ends_on', window.to).order('ends_on', { ascending: true }).limit(REMINDER_URGENT_LIMIT)
        : base.order('created_at', { ascending: true }).limit(REMINDER_FETCH_LIMIT);
    });
    if (error) {
      console.log(`[reminder] load failed: ${error.message}`);
      return [];
    }
    const laterIds = await later;
    const picks = rankForgottenPlaces(toReminderCandidates(data, SUPABASE_URL).filter((c) => !laterIds.has(c.placeId)), justSaved, await readReminderLog(), now);
    return picks.slice(0, limit).map((pick) => ({ pick, copy: buildReminderCopy(pick, now) }));
  } catch (e) {
    console.log(`[reminder] load failed: ${String(e)}`);
    return [];
  }
}

/** 한 곳 (결과 화면) */
export async function loadForgottenReminder(justSaved: JustSaved, now: Date = new Date()): Promise<ForgottenReminder | null> {
  return (await loadForgottenReminders(justSaved, 1, now))[0] ?? null;
}
