import { authDeps } from './auth';
import { pollsClient, pollsReady, withPollsAuth, type PollsFailure } from './polls';
import type { Inbox } from './receivedPlans';

/** 받은 약속을 모르는 서버를 이때까지 다시 묻지 않는다 */
let unsupportedUntil = 0;
const UNSUPPORTED_MS = 10 * 60_000;

const watchers = new Set<(box: Inbox) => void>();
/** 받은 약속을 읽을 때마다 부른다 */
export const watchInbox = (f: (box: Inbox) => void): void => void watchers.add(f);

type Read = { ok: true; inbox: Inbox } | PollsFailure;
export const noInbox = (f: PollsFailure): boolean => f.error.code === 'BAD_REQUEST' || f.error.code === 'CONFIG_MISSING' || f.error.code === 'NOT_DEPLOYED';

/** 받은 약속. seen 은 받은 약속 화면에서만 true */
export async function readInbox(seen = false): Promise<Read> {
  const r = await withPollsAuth((t) => pollsClient.received(seen, t), authDeps);
  if (!r.ok && noInbox(r)) unsupportedUntil = Date.now() + UNSUPPORTED_MS;
  if (r.ok) for (const f of watchers) f(r.inbox);
  return r;
}

/** 다른 화면에 덧붙여 보여 줄 때. 쓸 수 없거나 읽지 못하면 null */
export async function peekInbox(): Promise<Inbox | null> {
  if (Date.now() < unsupportedUntil || !(await pollsReady.check())) return null;
  const r = await readInbox();
  return r.ok ? r.inbox : null;
}
