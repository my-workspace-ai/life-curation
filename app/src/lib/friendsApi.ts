/**
 * 친구 RPC 호출 (supabase-js). 파싱·문구는 friends.ts. 모든 함수는 서버가 auth.uid() 로 본인을 확인한다.
 */
import { isAuthRetryableFetchError } from '@supabase/supabase-js';

import {
  CALL_TIMEOUT_MS, classifyFriendError, parseAccepted, parseCandidates, parseConfirm, parseFriendState, parseInvite, parseOverlaps, withFriendAuth, withTimeout,
  type Candidate, type ConfirmResult, type FriendError, type FriendOverlaps, type FriendState,
} from './friends';
import { ackArgs, parseSavedOverlaps, type OverlapNotice, type SavedOverlaps } from './friendAlerts';
import { supabase } from './supabase';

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

const done = (): true => true;
const bool = (raw: unknown): boolean | null => (typeof raw === 'boolean' ? raw : null);

export const friendsApi = {
  state: (): Promise<FriendResult<FriendState>> => call('friend_state', {}, parseFriendState),
  overlaps: (pairId: string): Promise<FriendResult<FriendOverlaps>> => call('friend_overlaps', { p_pair_id: pairId }, parseOverlaps),
  setProfile: (nickname: string, paused: boolean) => call('friend_set_profile', { p_nickname: nickname, p_paused: paused }, done),
  createInvite: () => call('friend_create_invite', {}, parseInvite),
  cancelInvite: (id: string) => call('friend_cancel_invite', { p_id: id }, done),
  peekInvite: (code: string) =>
    call('friend_peek_invite', { p_code: code }, (raw) => {
      const nickname = (raw as { nickname?: unknown } | null)?.nickname;
      return typeof nickname === 'string' ? nickname : null;
    }),
  acceptInvite: (code: string, nickname: string) => call('friend_accept_invite', { p_code: code, p_nickname: nickname }, parseAccepted),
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
