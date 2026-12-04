/**
 * 담았어요 표시와 약속을 보낸 사람과 연결하기: 순수 로직 (Node 테스트용).
 * 호출은 connectApi.ts, 기기 기억은 connectStore.ts. 흐름은 docs/product/connected-flow.md 16절
 */
import { checkNickname, type FriendState } from './friends.ts';
import type { PollsFailure } from './polls.ts';
import { isLost, type Inbox } from './receivedPlans.ts';

/** 나에게 온 연결 요청. 요청한 사람은 정한 이름으로만 보인다 */
export interface ConnectRequest {
  requestId: string;
  nickname: string;
  planTitle: string | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

export function parseConnectRequests(raw: unknown): ConnectRequest[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((x: Record<string, unknown> | null): ConnectRequest[] => {
    const requestId = text(x?.request_id);
    const nickname = text(x?.nickname);
    return requestId && nickname ? [{ requestId, nickname, planTitle: text(x?.plan_title) }] : [];
  });
}

/** 담으면 보낸 친구에게 보인다고 안내할 약속 */
export const showsSaved = (box: Inbox | null, token: string): boolean =>
  box?.savedNotice === true && (box.shares ?? []).some((s) => s.token === token && s.pairId !== null && s.savedNotice === true);

export const SAVED_NOTICE = "담으면 보낸 친구에게 '담았어요'로 보여요.";

/** 링크로만 담아 연결을 권할 약속. 친구가 보냈거나 확인하지 못했으면 권하지 않는다 */
export function canOfferConnect(box: Inbox | null, token: string): boolean {
  if (box?.savedNotice !== true) return false;
  const plan = box.plans.find((p) => p.token === token);
  return plan !== undefined && !plan.cancelled && plan.pairId === null
    && ![...(box.shares ?? []), ...(box.votes ?? [])].some((s) => s.token === token);
}

/** 홈의 연결 요청 줄. 여러 건이면 한 줄로 합친다 */
export function homeConnectLine(requests: readonly ConnectRequest[] | null): { label: string; value: string; hint: string; route: string } | null {
  if (!requests || requests.length === 0) return null;
  return {
    label: '연결 요청', hint: '요청을 보고 수락하거나 거절해요', route: '/friends',
    value: requests.length === 1 ? `${requests[0].nickname} 님이 연결을 요청했어요` : `연결 요청이 ${requests.length}건 있어요`,
  };
}

/** 이 기능이 없는 서버. BAD_REQUEST 는 모르는 액션일 때의 응답이다 */
export const noConnect = (f: PollsFailure): boolean => f.error.code === 'BAD_REQUEST' || f.error.code === 'CONFIG_MISSING' || f.error.code === 'NOT_DEPLOYED' || f.error.code === 'NOT_READY';

/** 요청이나 수락에 쓸 이름. 이미 정한 이름이 있으면 그 이름, 없으면 적은 이름. 쓸 수 없으면 null */
export const connectName = (profile: FriendState['profile'] | undefined, typed: string): string | null => profile?.nickname ?? checkNickname(typed);

const own = (f: PollsFailure, fallback: string): string => f.error.message.trim() || fallback;

export function describeConnectFailure(f: PollsFailure, kind: 'request' | 'accept' | 'decline'): { title: string; message: string } {
  if (isLost(f)) {
    return kind === 'request' ? { title: '요청했는지 확인하지 못했어요', message: '인터넷 연결을 확인하고 다시 눌러 주세요. 두 번 요청되지 않아요.' }
      : { title: kind === 'accept' ? '수락했는지 확인하지 못했어요' : '거절했는지 확인하지 못했어요', message: '인터넷 연결을 확인하고 다시 눌러 주세요.' };
  }
  switch (f.error.code) {
    case 'AUTH_REQUIRED': return { title: '다시 로그인해 주세요', message: '로그인 정보를 확인하지 못했어요.' };
    case 'NOT_FOUND': return kind === 'request' ? { title: '지금은 요청할 수 없어요', message: '약속이 닫혔거나 담은 약속을 찾지 못했어요.' } : { title: '이미 사라진 요청이에요', message: '기간이 지났거나 지금은 연결할 수 없어요.' };
    case 'LIMIT_EXCEEDED': return kind === 'request' ? { title: '지금은 더 요청할 수 없어요', message: own(f, '하루 10건까지 요청할 수 있어요. 나중에 다시 눌러 주세요.') } : { title: '더 연결할 수 없어요', message: own(f, '친구는 10명까지 연결할 수 있어요.') };
    case 'RATE_LIMITED': return { title: '요청이 너무 많아요', message: own(f, '잠시 뒤 다시 눌러 주세요.') };
    case 'BAD_REQUEST': return { title: '이름을 확인해 주세요', message: '이름은 한글, 영문, 숫자로 1~12자까지 쓸 수 있어요.' };
    case 'NICKNAME_REQUIRED': return { title: '이름을 정해 주세요', message: '친구에게 보일 이름을 정하고 다시 눌러 주세요.' };
    case 'CONFIG_MISSING': case 'NOT_DEPLOYED': case 'NOT_READY': return { title: '아직 쓸 수 없어요', message: '서버 업데이트가 끝나면 쓸 수 있어요.' };
    default: return { title: '처리하지 못했어요', message: own(f, '잠시 뒤 다시 눌러 주세요.') };
  }
}

/** 수락의 응답을 잃은 뒤 실제로 연결된 친구. 누구인지 확실하지 않으면 null */
export function acceptedFriend(before: FriendState, after: FriendState, nickname: string): string | null {
  const known = new Set(before.friends.map((f) => f.id));
  const added = after.friends.filter((f) => !known.has(f.id) && f.nickname === nickname);
  return added.length === 1 ? added[0].id : null;
}

// ---- 한 번만 묻기 ----
const PREFIX = 'lc.connectAsked.';
const MAX = 100;

export interface AskedStore {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
  getAllKeys: () => Promise<readonly string[]>;
}

const parseAsked = (raw: string | null): string[] => {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/**
 * 담은 뒤의 연결 권유. 권하면 바로 기기에 기억해 다시 담아도 묻지 않고, 답하기 전까지 앱이 켜져 있는 동안만 카드를 남긴다.
 * 다른 회원의 기록은 로그아웃하거나 회원이 바뀔 때 지운다 (keepOnly).
 */
export function createConnectOffers(store: AskedStore) {
  const open = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();
  let generation = 0;
  const id = (userId: string, token: string) => `${userId}:${token}`;
  const inOrder = <T>(run: () => Promise<T>, failed: T): Promise<T> => {
    const done = queue.then(run).catch(() => failed);
    queue = done;
    return done;
  };
  return {
    /** 방금 담았다. 이 약속에서 물은 적이 있으면 권하지 않는다 */
    put(userId: string, token: string): Promise<void> {
      const started = generation;
      return inOrder(async () => {
        const asked = parseAsked(await store.getItem(PREFIX + userId));
        if (started === generation && !asked.includes(token)) open.add(id(userId, token));
      }, undefined);
    },
    /** 지금 카드를 보일지 */
    has: (userId: string, token: string): Promise<boolean> => inOrder(async () => open.has(id(userId, token)), false),
    /** 카드를 보였다 */
    shown(userId: string, token: string): Promise<void> {
      const started = generation;
      return inOrder(async () => {
        if (started !== generation) return;
        const asked = parseAsked(await store.getItem(PREFIX + userId));
        if (started === generation && !asked.includes(token)) await store.setItem(PREFIX + userId, JSON.stringify([...asked, token].slice(-MAX)));
      }, undefined);
    },
    /** 답했다 */
    done: (userId: string, token: string): void => void open.delete(id(userId, token)),
    keepOnly(userId: string | null): Promise<void> {
      generation += 1;
      open.clear();
      return inOrder(async () => {
        const keys = (await store.getAllKeys()).filter((k) => k.startsWith(PREFIX) && k !== PREFIX + userId);
        await Promise.all(keys.map((k) => store.removeItem(k)));
      }, undefined);
    },
  };
}
