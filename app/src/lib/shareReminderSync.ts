/**
 * 공유 완료 알림용 리마인드 후보를 App Group 공유 키체인에 써 두고, 확장이 쓴 후보를 노출 기록에 옮긴다 (iOS 연결부).
 * 판단·형식은 shareReminder.ts (순수 함수), 확장 쪽은 plugins/share-extension/ShareCore.swift.
 * 모두 실패해도 앱 사용은 막지 않는다 (알림에 리마인드 한 줄이 빠질 뿐).
 */
import { Platform } from 'react-native';

import shareConstants from '../../plugins/share-extension/constants.json';
import { loadForgottenReminders } from './forgottenReminder';
import { markReminderShown } from './reminderLogStorage';
import { enqueueReminderShown, flushReminderOutbox } from './reminderOutboxStorage';
import { sharedKeychain } from './sharedKeychain';
import { buildShareReminderStore, consumedReminders, parseShareReminderStore, serializeShareReminderStore, SHARE_REMINDER_MAX } from './shareReminder';
import { readStoredSession, supabase } from './supabase';

const KEY = shareConstants.reminderKey;
/** 내 장소 탭에 들어올 때마다 조회하지 않도록 (저장 직후에는 force 로 바로 쓴다) */
const MIN_INTERVAL_MS = 5 * 60_000;

let lastSyncAt = 0;
let running: Promise<void> | null = null;

const enabled = () => Platform.OS === 'ios' && supabase !== null;

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

/** 확장이 알림에 쓴 후보를 노출 기록에 옮긴다 (결과 화면 리마인드를 고르기 전에 부른다) */
export async function absorbShareReminderUsage(): Promise<void> {
  if (!enabled()) return;
  try {
    const userId = await currentUserId();
    if (!userId) return;
    const store = parseShareReminderStore(await sharedKeychain.getItem(KEY));
    const consumed = consumedReminders(store, userId);
    for (const { placeId, at } of consumed) await markReminderShown(placeId, at);
    // 관리자 지표용 서버 기록 (알림을 보낸 시각 기준). 키체인 값을 새로 쓰기 전에 대기열에 저장하고,
    // 전송은 기다리지 않는다. 실패한 기록은 다음 동기화 때 다시 보낸다
    await enqueueReminderShown(consumed.map(({ placeId, at }) => ({ userId, placeId, at: at.getTime() })));
    void flushReminderOutbox(userId);
  } catch (e) {
    console.log(`[share-reminder] absorb error=${String(e)}`);
  }
}

/**
 * 다음 공유 완료 알림에 붙일 후보를 새로 쓴다. 로그아웃 상태면 지운다.
 * force 가 아니면 5분 안에 다시 부를 때 건너뛴다.
 */
export function syncShareReminders({ force = false }: { force?: boolean } = {}): Promise<void> {
  if (!enabled()) return Promise.resolve();
  if (running) return running;
  if (!force && Date.now() - lastSyncAt < MIN_INTERVAL_MS) return Promise.resolve();
  running = (async () => {
    try {
      const userId = await currentUserId();
      if (!userId) {
        // 오프라인이라 세션을 읽지 못했으면 지우지 않는다
        if ((await readStoredSession()) === null) await clearShareReminders();
        return;
      }
      await absorbShareReminderUsage();
      const now = new Date();
      const reminders = await loadForgottenReminders({ postId: null, places: [] }, SHARE_REMINDER_MAX, now);
      await sharedKeychain.setItem(KEY, serializeShareReminderStore(buildShareReminderStore(userId, reminders, now)));
      lastSyncAt = Date.now();
      console.log(`[share-reminder] wrote candidates=${reminders.length}`);
    } catch (e) {
      console.log(`[share-reminder] sync error=${String(e)}`);
    } finally {
      running = null;
    }
  })();
  return running;
}

export async function clearShareReminders(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  lastSyncAt = 0;
  await sharedKeychain.removeItem(KEY).catch((e) => console.log(`[share-reminder] clear error=${String(e)}`));
}

// 로그아웃하면 다른 계정의 장소가 알림에 붙지 않게 지운다 (확장도 user.id 를 다시 확인한다)
if (enabled() && supabase) {
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') void clearShareReminders();
  });
}
