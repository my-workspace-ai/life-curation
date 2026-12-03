/**
 * 친구 RPC 호출 (supabase-js). 파싱·문구는 friends.ts. 모든 함수는 서버가 auth.uid() 로 본인을 확인한다.
 */
import { isAuthRetryableFetchError } from '@supabase/supabase-js';

import {
  CALL_TIMEOUT_MS, classifyFriendError, inviteArgs, joinOnce, parseCandidates, parseConfirm, parseFriendState, parseInvite, parseInviteCandidates, parseJoin, parseOverlaps, parsePeek, parsePublicInvite, withFriendAuth, withTimeout,
  type Candidate, type ConfirmResult, type FriendError, type FriendOverlaps, type FriendState, type InviteCandidate, type InvitePeek, type InvitePlace, type JoinResult,
} from './friends';
import { ackArgs, parseSavedOverlaps, type OverlapNotice, type SavedOverlaps } from './friendAlerts';
import { supabase, SUPABASE_URL } from './supabase';

export type FriendResult<T> = { ok: true; value: T } | { ok: false; error: FriendError };

let refreshing: Promise<'ok' | 'auth' | 'network'> | null = null;

/** 여러 호출이 함께 실패해도 세션은 한 번만 갱신한다 */
function refreshSession(): Promise<'ok' | 'auth' | 'network'> {
  refreshing ??= (async () => {
    if (!supabase) return 'network' as const;
    const { data, error } = await withTimeout(supabase.auth.refreshSession(), CALL_TIMEOUT_MS, () => undefined);
    if (data.session) return 'ok' as const;
    return isAuthRetryableFetchError(error) ? ('network' as const) : ('auth' as const);
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function sessionUser(): Promise<string | null | undefined> {
  if (!supabase) return undefined;
  const { data, error } = await withTimeout(supabase.auth.getSession(), CALL_TIMEOUT_MS, () => undefined);
  return data.session?.user.id ?? (error ? undefined : null);
}

const call = <T>(fn: string, args: Record<string, unknown>, parse: (raw: unknown) => T | null): Promise<FriendResult<T>> =>
  withFriendAuth<FriendResult<T>>(() => callOnce(fn, args, parse), refreshSession, sessionUser);

async function callOnce<T>(fn: string, args: Record<string, unknown>, parse: (raw: unknown) => T | null): Promise<FriendResult<T>> {
  if (!supabase) return { ok: false, error: 'network' };
  try {
    const abort = new AbortController();
    const { data, error } = await withTimeout(supabase.rpc(fn, args).abortSignal(abort.signal), CALL_TIMEOUT_MS, () => abort.abort());
    if (error) {
      // 코드·이름이 로그에 남지 않게 인자는 적지 않는다
      console.log(`[friends] ${fn} error=${error.code}`);
      return { ok: false, error: classifyFriendError(error) };
    }
    const value = parse(data);
    return value === null ? { ok: false, error: 'network' } : { ok: true, value };
  } catch {
    console.log(`[friends] ${fn} failed`);
    return { ok: false, error: 'network' };
  }
}

/** 로그인 버튼을 오래 가리지 않는다 */
const PUBLIC_TIMEOUT_MS = 4_000;

const done = (): true => true;
const bool = (raw: unknown): boolean | null => (typeof raw === 'boolean' ? raw : null);

export const friendsApi = {
  state: (): Promise<FriendResult<FriendState>> => call('friend_state', {}, parseFriendState),
  overlaps: (pairId: string): Promise<FriendResult<FriendOverlaps>> => call('friend_overlaps', { p_pair_id: pairId }, parseOverlaps),
  setProfile: (nickname: string, paused: boolean) => call('friend_set_profile', { p_nickname: nickname, p_paused: paused }, done),
  /** 초대에 붙일 최근 내 장소. 준비되지 않은 서버면 not_ready */
  inviteCandidates: (): Promise<FriendResult<InviteCandidate[]>> => call('friend_invite_candidates', {}, parseInviteCandidates),
  /** 수락하면 바로 연결되는 초대. 준비되지 않은 서버면 확인 숫자를 사용하는 초대를 만든다 */
  createInvite: async (placeIds: readonly string[]) => {
    const r = await call('friend_create_direct_invite', inviteArgs(placeIds), parseInvite);
    return !r.ok && r.error === 'not_ready' ? call('friend_create_invite', {}, parseInvite) : r;
  },
  cancelInvite: (id: string) => call('friend_cancel_invite', { p_id: id }, done),
  peekInvite: (code: string): Promise<FriendResult<InvitePeek>> => call('friend_peek_invite', { p_code: code }, parsePeek),
  /** nickname 이 null 이면 이미 정한 이름, positions 가 null 이면 장소를 저장하지 않는다 */
  joinInvite: (code: string, nickname: string | null, positions: readonly number[] | null): Promise<FriendResult<JoinResult>> =>
    joinOnce(() =>
      call('friend_join_invite', { p_code: code, ...(nickname === null ? {} : { p_nickname: nickname }), ...(positions === null ? {} : { p_positions: positions }) }, parseJoin),
    ),
  /** 확인 숫자를 사용하는 수락 (friend_join_invite 가 없는 서버) */
  acceptInvite: (code: string, nickname: string): Promise<FriendResult<JoinResult>> =>
    call('friend_accept_invite', { p_code: code, p_nickname: nickname }, (raw) => parseJoin({ ...(raw as object), result: 'check' })),
  /** 새로 연결된 친구를 확인했다 (나에게만 남는 표시) */
  ackFriends: (pairIds: readonly string[]) => call('friend_ack_friends', { p_pair_ids: pairIds }, done),
  confirmInvite: (id: string, checkCode: string): Promise<FriendResult<ConfirmResult>> =>
    call('friend_confirm_invite', { p_id: id, p_check_code: checkCode }, parseConfirm),
  disconnect: (pairId: string) => call('friend_disconnect', { p_pair_id: pairId }, done),
  block: (target: { pairId: string } | { inviteId: string }) =>
    call('friend_block', { p_pair_id: 'pairId' in target ? target.pairId : null, p_invite_id: 'inviteId' in target ? target.inviteId : null }, done),
  unblock: (id: string) => call('friend_unblock', { p_id: id }, done),
  candidates: (): Promise<FriendResult<Candidate[]>> => call('friend_candidates', {}, parseCandidates),
  savedOverlaps: (postId: string | null): Promise<FriendResult<SavedOverlaps>> => call('friend_saved_overlaps', { p_post_id: postId }, parseSavedOverlaps),
  setAlert: (pairId: string, on: boolean) => call('friend_set_alert', { p_pair_id: pairId, p_on: on }, done),
  /** 화면에 그린 안내를 본 것으로 기록한다 */
  ackNotices: (notices: OverlapNotice[]) => call('friend_ack_notices', ackArgs(notices), done),
  registerPush: (token: string, deviceKey: string) => call('friend_register_push', { p_token: token, p_device_key: deviceKey }, bool),
  pushRegistered: (deviceKey: string) => call('friend_push_registered', { p_device_key: deviceKey }, bool),
  unregisterPush: (deviceKey: string) => call('friend_unregister_push', { p_device_key: deviceKey }, done),
  setExcluded: (placeId: string, excluded: boolean) => call('friend_set_place_excluded', { p_place_id: placeId, p_excluded: excluded }, done),
};

/** 로그인하기 전에 초대한 사람과 장소를 읽는다. 쓸 수 없거나 읽지 못하면 null (구분하지 않는다) */
export async function readPublicInvite(code: string): Promise<{ nickname: string; places: InvitePlace[] } | null> {
  if (!SUPABASE_URL) return null;
  try {
    const abort = new AbortController();
    const res = await withTimeout(
      fetch(`${SUPABASE_URL}/functions/v1/friend-invite`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), signal: abort.signal }),
      PUBLIC_TIMEOUT_MS,
      () => abort.abort(),
    );
    return res.ok ? parsePublicInvite(await res.json()) : null;
  } catch {
    return null;
  }
}
