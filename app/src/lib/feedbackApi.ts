/**
 * 의견 RPC 호출 (supabase-js). 해석과 문구는 feedback.ts. 의견 글은 로그에 남기지 않는다.
 */
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { adminErrorMessage } from './adminData';
import { appInfo, feedbackArgs, feedbackErrorOf, feedbackScreen, parseFeedbackList, type FeedbackError, type FeedbackList } from './feedback';
import { withTimeout } from './friends';
import { supabase } from './supabase';

const TIMEOUT_MS = 15_000;

export type SendResult = { ok: true } | { ok: false; error: FeedbackError };

async function sendOnce(args: ReturnType<typeof feedbackArgs>): Promise<SendResult> {
  if (!supabase) return { ok: false, error: 'unavailable' };
  const abort = new AbortController();
  const { error } = await withTimeout(supabase.rpc('send_feedback', args).abortSignal(abort.signal), TIMEOUT_MS, () => abort.abort());
  if (!error) return { ok: true };
  console.log(`[feedback] send error code=${error.code}`);
  return { ok: false, error: feedbackErrorOf(error) };
}

export async function sendFeedback(requestId: string, body: string): Promise<SendResult> {
  const ios = Platform.OS === 'ios';
  const info = appInfo({
    os: Platform.OS,
    osVersion: Platform.Version,
    idiom: Platform.OS === 'ios' ? Platform.constants.interfaceIdiom : undefined,
    version: Constants.expoConfig?.version,
    build: ios ? Constants.platform?.ios?.buildNumber : Constants.platform?.android?.versionCode,
  });
  const args = feedbackArgs(requestId, body, info, feedbackScreen.get());
  try {
    const first = await sendOnce(args);
    if (first.ok || first.error !== 'auth' || !supabase) return first;
    const { data } = await withTimeout(supabase.auth.refreshSession(), TIMEOUT_MS, () => undefined);
    return data.session ? await sendOnce(args) : first;
  } catch {
    console.log('[feedback] send failed');
    return { ok: false, error: 'retry' };
  }
}

export const FEEDBACK_PAGE = 30;

type AdminResult<T> = { ok: true; data: T } | { ok: false; message: string };

async function adminRpc<T>(name: string, args: Record<string, unknown>, parse: (d: unknown) => T): Promise<AdminResult<T>> {
  if (!supabase) return { ok: false, message: '앱 설정(Supabase 주소·키)이 비어 있어요.' };
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    console.log(`[admin] ${name} error code=${error.code}`);
    return { ok: false, message: adminErrorMessage(error) };
  }
  return { ok: true, data: parse(data) };
}

export const loadFeedback = (before: number | null): Promise<AdminResult<FeedbackList>> =>
  adminRpc('admin_list_feedback', { p_limit: FEEDBACK_PAGE, p_before: before }, parseFeedbackList);

export const setFeedbackDone = (id: number, done: boolean): Promise<AdminResult<boolean>> =>
  adminRpc('admin_set_feedback_done', { p_id: id, p_done: done }, (d) => d === true);

let sentAt: number | null = null;
/** 설정으로 돌아온 뒤에도 보냈는지 알 수 있게 앱이 켜져 있는 동안 잠깐 기억한다 */
const SENT_SHOWN_MS = 60_000;
export const feedbackSent = {
  mark: () => {
    sentAt = Date.now();
  },
  recent: () => sentAt !== null && Date.now() - sentAt < SENT_SHOWN_MS,
};
