/**
 * 서랍 주간 알림 예약 (expo-notifications 로컬 알림). 판단은 drawerNudge.ts (순수 함수).
 * 권한을 묻지 않는다. 이미 허용한 회원에게만 예약한다.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';

import { activeNudge, buildNudgePlan, NUDGE_ENABLED_KEY, NUDGE_ID_PREFIX, NUDGE_RULES, NUDGE_STATE_KEY, parseNudgeState, reminderLogEntries, type NudgeState } from './drawerNudge';
import type { SavedPost } from './myPosts';
import { readNotificationPermission } from './notifications';
import { markReminderShown, readReminderLog } from './reminderLogStorage';
import { supabase } from './supabase';

let queue: Promise<void> = Promise.resolve();
/** 설정을 다시 켤 때 예약할 목록 */
let latest: { userId: string; posts: SavedPost[] } | null = null;

function enqueue(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work).catch((e) => console.log(`[drawer-nudge] error=${String(e)}`));
  return queue;
}

async function cancelAll(): Promise<void> {
  await Promise.all(
    Array.from({ length: NUDGE_RULES.maxSlots }, (_, i) => Notifications.cancelScheduledNotificationAsync(`${NUDGE_ID_PREFIX}${i}`).catch(() => {})),
  );
}

export async function readNudgeEnabled(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(NUDGE_ENABLED_KEY)) !== '0';
  } catch {
    return true;
  }
}

async function reschedule(userId: string, posts: SavedPost[]): Promise<void> {
  const now = new Date();
  const prev = parseNudgeState(await AsyncStorage.getItem(NUDGE_STATE_KEY));
  // 이미 보낸 알림의 장소가 잊은 곳 되살리기로 바로 다시 나오지 않게 한다
  for (const { placeId, at } of reminderLogEntries(prev, userId, now)) await markReminderShown(placeId, at);
  await cancelAll();
  const on = activeNudge({ signedIn: true, permission: await readNotificationPermission(), enabled: await readNudgeEnabled() });
  const plan = on ? buildNudgePlan(posts, await readReminderLog(), now) : [];
  for (const [i, n] of plan.entries()) {
    await Notifications.scheduleNotificationAsync({
      identifier: `${NUDGE_ID_PREFIX}${i}`,
      content: { title: n.title, body: n.body, data: { url: n.url } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: n.at },
    });
  }
  const state: NudgeState = { userId, planned: plan.map((n) => ({ at: n.at.toISOString(), placeIds: n.placeIds })) };
  await AsyncStorage.setItem(NUDGE_STATE_KEY, JSON.stringify(state));
  console.log(`[drawer-nudge] planned=${plan.length}`);
}

/** 내 장소를 읽거나 서랍에서 꺼낸 뒤 부른다. 실패해도 화면을 막지 않는다 */
export function syncDrawerNudges(userId: string, posts: SavedPost[]): Promise<void> {
  latest = { userId, posts };
  return enqueue(() => reschedule(userId, posts));
}

export async function setNudgeEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(NUDGE_ENABLED_KEY, enabled ? '1' : '0').catch(() => {});
  // 목록을 아직 읽지 않았으면 다음에 내 장소를 열 때 예약한다
  await enqueue(async () => {
    if (latest) await reschedule(latest.userId, latest.posts);
    else if (!enabled) await cancelAll();
  });
}

supabase?.auth.onAuthStateChange((event) => {
  if (event !== 'SIGNED_OUT') return;
  latest = null;
  void enqueue(async () => {
    await cancelAll();
    await AsyncStorage.removeItem(NUDGE_STATE_KEY);
  });
});
