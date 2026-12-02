/**
 * 공유 완료 알림에 덧붙일 리마인드 후보 — 순수 함수 (Node 테스트용).
 *
 * 공유 확장은 앱을 열지 않고 저장하므로 사용자의 저장 장소를 조회하지 않는다. 대신 앱이 내 장소를 불러오거나 저장할 때
 * 다음 리마인드 후보 몇 곳을 App Group 공유 키체인에 미리 써 둔다 (shareReminderSync.ts). 확장은 완료 알림을 만들 때
 * 유효한 첫 후보의 문구를 본문에 붙이고, 그 후보를 `consumed` 에 적어 둔다 (ShareCore.swift `pickReminder`·`consumeReminder`).
 * 앱은 다음에 이 항목을 읽을 때 `consumed` 를 노출 기록(reminderLog)에 옮긴 뒤 새 후보로 덮어쓴다.
 * 규칙: docs/product/forgotten-revive.md 1절·6절.
 */
import { DAY_MS, dateDayNumber } from './localDay.ts';
import type { ReminderPick } from './forgotten.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import type { ReminderCopy } from './reminderCopy.ts';

export const SHARE_REMINDER_VERSION = 1;
/** 미리 써 두는 후보 수 (앱을 열지 않고 연달아 공유해도 한 번씩 붙도록) */
export const SHARE_REMINDER_MAX = 3;
/** 후보 유효 기간. 문구의 "3주 전" 같은 표현이 너무 어긋나기 전에 버린다 */
export const SHARE_REMINDER_TTL_DAYS = 3;
/** 키체인 값 크기 상한 (expo-secure-store 는 2048 바이트를 넘으면 경고한다) */
export const SHARE_REMINDER_MAX_BYTES = 2000;

export interface ShareReminderItem {
  placeId: string;
  /** 장소 버튼("잊은 곳 보기")이 열 게시물 */
  postId: string;
  placeName: string;
  /** 알림 본문에 덧붙일 한 줄 (reminderCopy.notificationLine) */
  line: string;
  /** 알림 첨부 이미지로 내려받을 썸네일 (https) */
  thumbnailUrl: string | null;
  sourceUrl: string | null;
  /** 이 시각(epoch 초)부터 붙일 수 있다 */
  notBefore: number;
  /** 이 시각(epoch 초)부터는 버린다 */
  expiresAt: number;
}

export interface ShareReminderStore {
  v: typeof SHARE_REMINDER_VERSION;
  /** 후보를 쓴 사용자 (확장은 키체인 세션의 user.id 와 같을 때만 쓴다) */
  userId: string;
  /** epoch 초 */
  writtenAt: number;
  candidates: ShareReminderItem[];
  /** 확장이 알림에 쓴 후보: 장소 id → 쓴 시각(epoch 초) */
  consumed: Record<string, number>;
}

const toEpoch = (d: Date) => Math.floor(d.getTime() / 1000);

/** 한국 날짜 'YYYY-MM-DD' 가 끝나는 시각 (다음 날 0시 KST, epoch 초). 읽을 수 없으면 null */
function endOfKstDay(date: string): number | null {
  const day = dateDayNumber(date);
  if (day === null) return null;
  return ((day + 1) * DAY_MS - KST_OFFSET_MINUTES * 60_000) / 1000;
}

/**
 * 후보를 버릴 시각 (epoch 초).
 * - 기본: 지금부터 3일 (경과 문구가 낡기 전에)
 * - 마감 임박: 마감일이 끝나면 버린다. 문구가 "오늘"·"내일"이면 오늘(한국 날짜)이 끝날 때 버린다 (날이 바뀌면 틀린 말이 된다)
 */
export function shareReminderExpiry(pick: ReminderPick, now: Date): number {
  const limits = [toEpoch(now) + SHARE_REMINDER_TTL_DAYS * 86_400];
  if (pick.reason === 'deadline' && pick.candidate.endsOn) {
    const end = endOfKstDay(pick.candidate.endsOn);
    if (end !== null) limits.push(end);
    if (pick.daysLeft !== null && pick.daysLeft <= 1) {
      const today = new Date(now.getTime() + KST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
      const endToday = endOfKstDay(today);
      if (endToday !== null) limits.push(endToday);
    }
  }
  return Math.min(...limits);
}

export function buildShareReminderStore(
  userId: string,
  reminders: ReadonlyArray<{ pick: ReminderPick; copy: ReminderCopy }>,
  now: Date,
  max: number = SHARE_REMINDER_MAX,
): ShareReminderStore {
  return {
    v: SHARE_REMINDER_VERSION,
    userId,
    writtenAt: toEpoch(now),
    candidates: reminders.slice(0, max).map(({ pick, copy }) => ({
      placeId: pick.candidate.placeId,
      postId: pick.candidate.postId,
      placeName: pick.candidate.placeName,
      line: copy.notificationLine,
      thumbnailUrl: pick.candidate.thumbnailUrl,
      sourceUrl: pick.candidate.sourceUrl,
      notBefore: toEpoch(now),
      expiresAt: shareReminderExpiry(pick, now),
    })),
    consumed: {},
  };
}

/** UTF-8 바이트 수 */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4; // 서로게이트 쌍
      i += 1;
    } else n += 3;
  }
  return n;
}

/** 키체인에 쓸 문자열. 크기 상한을 넘으면 뒤 후보부터 버린다 */
export function serializeShareReminderStore(store: ShareReminderStore, maxBytes: number = SHARE_REMINDER_MAX_BYTES): string {
  let candidates = store.candidates;
  for (;;) {
    const json = JSON.stringify({ ...store, candidates });
    if (utf8Length(json) <= maxBytes || candidates.length === 0) return json;
    candidates = candidates.slice(0, -1);
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function toItem(raw: unknown): ShareReminderItem | null {
  if (!isObject(raw)) return null;
  const placeId = nonEmpty(raw.placeId);
  const postId = nonEmpty(raw.postId);
  const placeName = nonEmpty(raw.placeName);
  const line = nonEmpty(raw.line);
  const notBefore = finite(raw.notBefore);
  const expiresAt = finite(raw.expiresAt);
  if (!placeId || !postId || !placeName || !line || notBefore === null || expiresAt === null) return null;
  return {
    placeId,
    postId,
    placeName,
    line,
    thumbnailUrl: nonEmpty(raw.thumbnailUrl),
    sourceUrl: nonEmpty(raw.sourceUrl),
    notBefore,
    expiresAt,
  };
}

/** 키체인 값 → 저장소. 없거나 깨졌거나 버전이 다르면 null */
export function parseShareReminderStore(raw: string | null | undefined): ShareReminderStore | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isObject(v) || v.v !== SHARE_REMINDER_VERSION) return null;
    const userId = nonEmpty(v.userId);
    if (!userId) return null;
    const consumed: Record<string, number> = {};
    if (isObject(v.consumed)) {
      for (const [k, t] of Object.entries(v.consumed)) {
        const at = finite(t);
        if (k !== '' && at !== null) consumed[k] = at;
      }
    }
    return {
      v: SHARE_REMINDER_VERSION,
      userId,
      writtenAt: finite(v.writtenAt) ?? 0,
      candidates: Array.isArray(v.candidates)
        ? v.candidates.map(toItem).filter((c): c is ShareReminderItem => c !== null)
        : [],
      consumed,
    };
  } catch {
    return null;
  }
}

/**
 * 확장이 알림에 쓴 후보 → 노출 기록에 옮길 항목.
 * 다른 사용자가 쓴 값이면(로그아웃 뒤 다른 계정) 옮기지 않는다.
 */
export function consumedReminders(store: ShareReminderStore | null, userId: string): Array<{ placeId: string; at: Date }> {
  if (!store || store.userId !== userId) return [];
  return Object.entries(store.consumed).map(([placeId, at]) => ({ placeId, at: new Date(at * 1000) }));
}
