/**
 * 공유 완료 알림 노출 기록을 서버에 보내지 못했을 때의 재전송 대기열 — 순수 함수 (Node 테스트용).
 * 저장과 전송은 reminderOutboxStorage.ts. 서버가 같은 날 같은 장소를 한 번만 남기므로 다시 보내도 안전하다.
 */
import { DAY_MS } from './localDay.ts';

export const REMINDER_OUTBOX_KEY = 'reminder-outbox-v1';
/** 서버가 소급을 허용하는 기간. 더 지나면 엉뚱한 날짜(전송 시각)로 남으므로 버린다 */
export const REMINDER_OUTBOX_TTL_MS = 7 * DAY_MS;
export const REMINDER_OUTBOX_MAX = 50;

export interface OutboxItem {
  userId: string;
  placeId: string;
  /** 알림을 보낸 시각 (epoch ms) */
  at: number;
}

const keyOf = (i: OutboxItem) => `${i.userId}|${i.placeId}|${i.at}`;

export function parseOutbox(raw: string | null | undefined): OutboxItem[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.flatMap((x): OutboxItem[] => {
      if (typeof x !== 'object' || x === null) return [];
      const { userId, placeId, at } = x as Record<string, unknown>;
      if (typeof userId !== 'string' || userId === '' || typeof placeId !== 'string' || placeId === '') return [];
      return typeof at === 'number' && Number.isFinite(at) ? [{ userId, placeId, at }] : [];
    });
  } catch {
    return [];
  }
}

/** 새 항목 추가. 중복과 기한이 지난 항목은 빼고, 상한을 넘으면 오래된 것부터 버린다 */
export function enqueueOutbox(queue: readonly OutboxItem[], items: readonly OutboxItem[], nowMs: number): OutboxItem[] {
  const byKey = new Map<string, OutboxItem>();
  for (const i of [...queue, ...items]) {
    if (nowMs - i.at < REMINDER_OUTBOX_TTL_MS) byKey.set(keyOf(i), i);
  }
  return [...byKey.values()].sort((a, b) => a.at - b.at).slice(-REMINDER_OUTBOX_MAX);
}

/** 지금 로그인한 회원이 보낼 항목 (다른 회원 것은 남겨 둔다) */
export function pendingOutbox(queue: readonly OutboxItem[], userId: string, nowMs: number): OutboxItem[] {
  return queue.filter((i) => i.userId === userId && nowMs - i.at < REMINDER_OUTBOX_TTL_MS);
}

/** 전송을 마친 항목 제거 */
export function removeOutbox(queue: readonly OutboxItem[], done: readonly OutboxItem[]): OutboxItem[] {
  const keys = new Set(done.map(keyOf));
  return queue.filter((i) => !keys.has(keyOf(i)));
}

/** 다시 보내도 같은 결과인 오류(잘못된 요청·입력 형식)면 false, 나머지(네트워크·토큰·서버 장애)는 true */
export function shouldRetryReminder(code: string | null | undefined): boolean {
  return code !== '22023' && code !== '22P02';
}
