import { authDeps } from './auth';
import { noConnect, type ConnectRequest } from './connect';
import './connectStore';
import { pollsClient, pollsReady, withPollsAuth, type PollsAuthDeps, type PollsFailure } from './polls';
import { supabase } from './supabase';

/** 누른 뒤 회원이 바뀌었으면 다른 회원으로 보내지 않는다 */
export function memberDeps(userId: string): PollsAuthDeps {
  const same = async (token: string | null) => {
    const now = (await supabase?.auth.getSession())?.data.session;
    return token !== null && now?.user.id === userId ? now.access_token : null;
  };
  return {
    getAccessToken: async () => same(await authDeps.getAccessToken()),
    refreshAccessToken: async () => ((await same('')) === null ? null : same(await authDeps.refreshAccessToken())),
  };
}

/** 연결 요청을 모르는 서버를 이때까지 다시 묻지 않는다 */
let unsupportedUntil = 0;
const UNSUPPORTED_MS = 10 * 60_000;

export async function readConnectRequests(userId: string): Promise<{ ok: true; requests: ConnectRequest[] } | PollsFailure> {
  const r = await withPollsAuth((t) => pollsClient.connectRequests(t), memberDeps(userId));
  if (!r.ok && noConnect(r)) unsupportedUntil = Date.now() + UNSUPPORTED_MS;
  return r;
}

/** 받은 요청. 쓸 수 없는 서버면 빈 배열, 읽지 못했으면 null */
export async function peekConnectRequests(userId: string): Promise<ConnectRequest[] | null> {
  if (Date.now() < unsupportedUntil || !(await pollsReady.check())) return [];
  const r = await readConnectRequests(userId);
  return r.ok ? r.requests : noConnect(r) ? [] : null;
}
