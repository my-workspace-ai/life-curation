/**
 * 리마인드 노출 기록 재전송 대기열의 저장과 전송 (AsyncStorage). 판정 로직은 reminderOutbox.ts (순수 함수).
 * 실패해도 앱 사용은 막지 않는다.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { logReminderShown } from './reminderEvents';
import { enqueueOutbox, parseOutbox, pendingOutbox, removeOutbox, REMINDER_OUTBOX_KEY, type OutboxItem } from './reminderOutbox';

// 읽고 고쳐 쓰는 작업이 동시에 실행되어 서로의 변경을 덮어쓰지 않게 순서대로 실행한다
let updating: Promise<void> = Promise.resolve();
let flushing: Promise<void> = Promise.resolve();

const read = async () => parseOutbox(await AsyncStorage.getItem(REMINDER_OUTBOX_KEY));

function update(change: (queue: OutboxItem[]) => OutboxItem[]): Promise<void> {
  updating = updating.then(async () => {
    try {
      await AsyncStorage.setItem(REMINDER_OUTBOX_KEY, JSON.stringify(change(await read())));
    } catch (e) {
      console.log(`[reminder-outbox] update error=${String(e)}`);
    }
  });
  return updating;
}

export async function enqueueReminderShown(items: readonly OutboxItem[]): Promise<void> {
  if (items.length > 0) await update((q) => enqueueOutbox(q, items, Date.now()));
}

/** 대기 중인 기록을 보내고, 성공했거나 다시 보낼 필요가 없는 것만 지운다 */
export function flushReminderOutbox(userId: string): Promise<void> {
  flushing = flushing.then(async () => {
    try {
      await updating;
      const done: OutboxItem[] = [];
      for (const item of pendingOutbox(await read(), userId, Date.now())) {
        if (!(await logReminderShown(item.placeId, 'notification', new Date(item.at)))) break;
        done.push(item);
      }
      if (done.length > 0) await update((q) => removeOutbox(q, done));
    } catch (e) {
      console.log(`[reminder-outbox] flush error=${String(e)}`);
    }
  });
  return flushing;
}
