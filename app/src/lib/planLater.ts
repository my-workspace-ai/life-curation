/** "다음에 갈게요"를 고른 코스나 투표와 그 날짜 (AsyncStorage, 이 기기에만). 판단은 planReminder.ts (순수 함수) */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { laterKey, parseLater, withLater } from './planReminder';

const KEY = 'lifecuration.plan.later.v1';

export const readLater = async (): Promise<ReadonlySet<string>> => parseLater(await AsyncStorage.getItem(KEY).catch(() => null));

export async function setLater(id: string, date: string, on: boolean, now: Date = new Date()): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, withLater(await AsyncStorage.getItem(KEY), laterKey(id, date), on, now));
  } catch (e) {
    console.log(`[plan] later error=${String(e)}`);
  }
}
