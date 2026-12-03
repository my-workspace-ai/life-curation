/**
 * 서랍 주간 알림 예약 (expo-notifications 로컬 알림). 판단은 drawerNudge.ts (순수 함수).
 * 권한을 묻지 않는다. 이미 허용한 회원에게만 예약한다.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';

import { activeNudge, buildNudgePlan, NUDGE_ENABLED_KEY, NUDGE_ID_PREFIX, NUDGE_RULES, NUDGE_STATE_KEY, parseNudgeState, reminderLogEntries, type NudgeState } from './drawerNudge';
import { loadSavedPosts } from './drawerClient';
import type { SavedPost } from './myPosts';
import { readNotificationPermission } from './notifications';
import { markReminderShown, readReminderLog } from './reminderLogStorage';
import { sessionFollower } from './sessionState';
import { readStoredSession, supabase } from './supabase';

let queue: Promise<void> = Promise.resolve();
/** 로그아웃하거나 계정이 바뀔 때마다 올린다. 진행 중이던 예약은 세대가 다르면 멈춘다 */
let generation = 0;
let currentUserId: string | null | undefined;
/** 설정을 다시 활성화할 때 예약할 목록 */
let latest: { userId: string; posts: SavedPost[]; seq: number } | null = null;
/** 예약에 사용한 목록을 읽기 시작한 순서. 이보다 먼저 읽기 시작한 목록은 늦게 와도 사용하지 않는다 */
let appliedSeq = 0;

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

async function sessionUserId(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

/** 이미 보낸 알림의 장소가 잊은 곳 되살리기로 바로 다시 나오지 않게 한다. 권한이 없으면 보내지 않았으므로 저장하지 않는다 */
async function recordSent(userId: string, granted: boolean, now: Date): Promise<void> {
  if (!granted) return;
  const prev = parseNudgeState(await AsyncStorage.getItem(NUDGE_STATE_KEY));
  for (const { placeId, at } of reminderLogEntries(prev, userId, now)) await markReminderShown(placeId, at);
}

async function clearAll(): Promise<void> {
  await cancelAll();
  await AsyncStorage.removeItem(NUDGE_STATE_KEY);
}

async function reschedule(userId: string, posts: SavedPost[], seq: number, started: number): Promise<void> {
  // 목록을 읽는 동안 로그아웃했거나 계정이 바뀌었으면 예약하지 않는다
  const valid = async () => started === generation && (await sessionUserId()) === userId && started === generation;
  if (!(await valid())) return;
  if (seq < appliedSeq) return;
  appliedSeq = seq;
  latest = { userId, posts, seq };
  const now = new Date();
  const permission = await readNotificationPermission();
  const enabled = await readNudgeEnabled();
  await recordSent(userId, permission === 'granted' && enabled, now);
  await clearAll();
  if (!activeNudge({ signedIn: true, permission, enabled })) return;
  const plan = buildNudgePlan(posts, await readReminderLog(), now);
  for (const [i, n] of plan.entries()) {
    if (!(await valid())) break;
    await Notifications.scheduleNotificationAsync({
      identifier: `${NUDGE_ID_PREFIX}${i}`,
      content: { title: n.title, body: n.body, data: { url: n.url } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: n.at },
    });
  }
  // 예약하지 못한 알림을 보낸 것으로 기록하지 않도록 예약을 마친 뒤에 저장한다
  const state: NudgeState = { userId, planned: plan.map((n) => ({ at: n.at.toISOString(), placeIds: n.placeIds })) };
  await AsyncStorage.setItem(NUDGE_STATE_KEY, JSON.stringify(state));
  // 예약하는 도중에 로그아웃했으면 되돌린다
  if (!(await valid())) {
    latest = null;
    await clearAll();
    return;
  }
  console.log(`[drawer-nudge] planned=${plan.length}`);
}

/** 내 장소를 읽은 뒤 부른다. seq 는 loadSavedPosts 가 준 값. 실패해도 화면을 막지 않는다 */
export function syncDrawerNudges(userId: string, posts: SavedPost[], seq: number): Promise<void> {
  const started = generation;
  return enqueue(() => reschedule(userId, posts, seq, started));
}

/** 장소를 바꾸거나 서랍에서 꺼낸 뒤 목록을 다시 읽어 예약한다. 약속을 모르면 그대로 둔다 */
export async function refreshDrawerNudges(): Promise<void> {
  const started = generation;
  try {
    const userId = await sessionUserId();
    if (!userId) return;
    const r = await loadSavedPosts(userId);
    if (r.error !== null || r.holds !== 'fresh') return;
    const { posts, seq } = r;
    await enqueue(() => reschedule(userId, posts, seq, started));
  } catch (e) {
    console.log(`[drawer-nudge] refresh error=${String(e)}`);
  }
}

export async function setNudgeEnabled(enabled: boolean): Promise<void> {
  const started = generation;
  await enqueue(async () => {
    if (!enabled) {
      // 해제하기 전에 보낸 알림만 기록하고, 앞으로 보낼 예정은 저장값과 함께 지운다
      const prev = parseNudgeState(await AsyncStorage.getItem(NUDGE_STATE_KEY));
      if (prev) await recordSent(prev.userId, (await readNudgeEnabled()) && (await readNotificationPermission()) === 'granted', new Date());
      await AsyncStorage.setItem(NUDGE_ENABLED_KEY, '0').catch(() => {});
      await clearAll();
      return;
    }
    await AsyncStorage.setItem(NUDGE_ENABLED_KEY, '1').catch(() => {});
    // 목록을 아직 읽지 않았으면 다음에 내 장소를 열 때 예약한다
    if (latest) await reschedule(latest.userId, latest.posts, latest.seq, started);
  });
}

/** 알림 권한을 새로 허용했을 때. 읽어 둔 목록이 없으면 다음에 내 장소를 열 때 예약한다 */
export function resyncDrawerNudges(): Promise<void> {
  const started = generation;
  return enqueue(async () => {
    if (latest) await reschedule(latest.userId, latest.posts, latest.seq, started);
  });
}

// 로그아웃, 앱을 열었을 때 세션이 끝나 있는 경우, 다른 계정으로 로그인한 경우
// 오프라인이라 비어 있는 세션은 로그아웃이 아니다
supabase?.auth.onAuthStateChange(sessionFollower(readStoredSession, (event, session) => {
  const userId = session?.user.id ?? null;
  if (event !== 'SIGNED_OUT' && userId === currentUserId) return;
  const switched = currentUserId !== undefined;
  currentUserId = userId;
  if (userId !== null && !switched) return;
  generation += 1;
  latest = null;
  void enqueue(clearAll);
}));
