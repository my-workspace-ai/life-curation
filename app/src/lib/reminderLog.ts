/**
 * 리마인드 노출 기록 (장소 id → 마지막 노출 시각) — 순수 함수 (Node 테스트용).
 * 기기 로컬(AsyncStorage)에 둔다: reminderLogStorage.ts. 이유는 docs/product/forgotten-revive.md 1절.
 */
import { DAY_MS, parseIso } from './localDay.ts';
import type { ReminderLog } from './forgotten.ts';

export const REMINDER_LOG_KEY = 'lifecuration.forgottenReminder.shownAt.v1';
/** 이보다 오래된 기록은 지운다 (재노출 간격보다 충분히 길게) */
export const REMINDER_LOG_RETENTION_DAYS = 90;
/** 기록 수 상한 (오래된 것부터 버림) */
export const REMINDER_LOG_MAX_ENTRIES = 500;

/** 저장된 문자열 → 기록. 깨졌거나 없으면 빈 기록 */
export function parseReminderLog(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, t] of Object.entries(v)) if (typeof t === 'string' && parseIso(t) !== null) out[k] = t;
    return out;
  } catch {
    return {};
  }
}

/** 오래된 기록을 지우고 상한을 맞춘다 */
export function pruneReminderLog(log: ReminderLog, now: Date): Record<string, string> {
  const cutoff = now.getTime() - REMINDER_LOG_RETENTION_DAYS * DAY_MS;
  const entries = Object.entries(log)
    .filter(([, t]) => (parseIso(t)?.getTime() ?? -Infinity) >= cutoff)
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, REMINDER_LOG_MAX_ENTRIES);
  return Object.fromEntries(entries);
}

/** 보여 줬다고 기록한 새 객체 (원본은 바꾸지 않음) */
export function recordReminderShown(log: ReminderLog, placeId: string, now: Date): Record<string, string> {
  return pruneReminderLog({ ...log, [placeId]: now.toISOString() }, now);
}
