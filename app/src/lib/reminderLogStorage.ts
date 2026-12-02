/**
 * 리마인드 노출 기록 저장 (AsyncStorage). 판정 로직은 reminderLog.ts (순수 함수).
 * 실패해도 앱 사용은 막지 않는다: 읽기 실패 = 빈 기록, 쓰기 실패 = 다음에 한 번 더 보일 뿐.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { parseReminderLog, recordReminderShown, REMINDER_LOG_KEY } from './reminderLog';

export async function readReminderLog(): Promise<Record<string, string>> {
  try {
    return parseReminderLog(await AsyncStorage.getItem(REMINDER_LOG_KEY));
  } catch (e) {
    console.log(`[reminder] read failed: ${String(e)}`);
    return {};
  }
}

export async function markReminderShown(placeId: string, now: Date = new Date()): Promise<void> {
  try {
    const next = recordReminderShown(await readReminderLog(), placeId, now);
    await AsyncStorage.setItem(REMINDER_LOG_KEY, JSON.stringify(next));
  } catch (e) {
    console.log(`[reminder] save failed: ${String(e)}`);
  }
}
