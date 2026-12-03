/**
 * 카카오 로그인 (Supabase Auth Kakao OAuth, PKCE) + 세션 훅.
 * 콜백 처리: openAuthSessionAsync 가 리다이렉트 URL 을 직접 받아 돌려주고, 여기서 code → 세션 교환.
 * (Android 등에서 같은 딥링크가 라우터로도 들어오면 +native-intent.ts 가 /my 로 보낸다)
 */
import { useEffect, useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import type { Session } from '@supabase/supabase-js';

import { AUTH_REDIRECT_URL, parseAuthCallback } from './authCallback';
import { sessionFollower } from './sessionState';
import { readStoredSession, supabase } from './supabase';

/** 로그아웃 전에 할 일 (푸시 토큰 해제 등). 세션이 아직 유효할 때 부르고 늦거나 실패해도 로그아웃은 막지 않는다 */
const beforeSignOut: Array<() => Promise<unknown>> = [];
const BEFORE_SIGN_OUT_MS = 3_000;

export function onBeforeSignOut(work: () => Promise<unknown>): void {
  beforeSignOut.push(work);
}

export type LoginResult = { ok: true } | { ok: false; cancelled: boolean; message: string };

export async function signInWithKakao(): Promise<LoginResult> {
  if (!supabase) {
    return { ok: false, cancelled: false, message: '앱 설정(Supabase 주소·키)이 비어 있어 로그인할 수 없어요.' };
  }
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'kakao',
    options: { redirectTo: AUTH_REDIRECT_URL, skipBrowserRedirect: true },
  });
  if (error || !data?.url) {
    console.log(`[auth] signInWithOAuth error=${error?.message ?? 'no url'}`);
    return { ok: false, cancelled: false, message: error?.message ?? '로그인 페이지를 열지 못했어요.' };
  }

  const result = await WebBrowser.openAuthSessionAsync(data.url, AUTH_REDIRECT_URL);
  if (result.type !== 'success') {
    console.log(`[auth] browser result=${result.type}`);
    return { ok: false, cancelled: true, message: '로그인을 취소했어요.' };
  }

  const cb = parseAuthCallback(result.url);
  if (cb.kind === 'error') {
    console.log(`[auth] callback error=${cb.message}`);
    return { ok: false, cancelled: false, message: cb.message };
  }
  if (cb.kind === 'none') {
    return { ok: false, cancelled: false, message: '로그인 응답에 인증 코드가 없어요.' };
  }
  const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(cb.code);
  if (exchangeError) {
    console.log(`[auth] exchange error=${exchangeError.message}`);
    return { ok: false, cancelled: false, message: exchangeError.message };
  }
  console.log('[auth] signed in');
  return { ok: true };
}

/**
 * 이 기기에서만 로그아웃 (scope: 'local'). 서버 세션 폐기('global')는 하지 않는다:
 * 다른 기기 세션까지 끊지 않고, 서버 쪽 설정 문제로 auth 호출이 실패해도 기기 세션은 확실히 지운다.
 * 코스 도착 감시는 courseWatch.ts 가 SIGNED_OUT 이벤트를 받아 끝낸다 (여기서 import 하면 notifications ↔ auth 순환 참조가 생긴다).
 */
export async function signOut(): Promise<void> {
  if (!supabase) return;
  const tasks = Promise.all(beforeSignOut.map((work) => work().catch(() => undefined)));
  await Promise.race([tasks, new Promise((done) => setTimeout(done, BEFORE_SIGN_OUT_MS))]);
  await supabase.auth.signOut({ scope: 'local' });
}

/** 현재 세션 (undefined = 아직 읽는 중, null = 비로그인) */
export function useSession(): Session | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>(supabase ? undefined : null);
  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    // 오프라인이라 비어 있는 세션은 로그아웃이 아니다 (sessionState.ts)
    const follow = sessionFollower(readStoredSession, (_event, s) => {
      if (alive) setSession(s);
    });
    const { data } = supabase.auth.onAuthStateChange(follow);
    supabase.auth.getSession().then(({ data }) => {
      if (alive) follow(null, data.session);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  return session;
}

/** 세션 사용자 표시 이름 (카카오 닉네임 → 이메일 → 기본값) */
export function displayNameOf(session: Session): string {
  const meta = session.user.user_metadata ?? {};
  const name = [meta.name, meta.full_name, meta.nickname, meta.user_name, meta.preferred_username].find(
    (v): v is string => typeof v === 'string' && v.trim() !== '',
  );
  return name ?? (session.user.email || '카카오 사용자');
}

/** analyzeWithAuth 에 넘길 의존성 */
export const authDeps = {
  getAccessToken: async (): Promise<string | null> => {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  },
  refreshAccessToken: async (): Promise<string | null> => {
    if (!supabase) return null;
    const { data, error } = await supabase.auth.refreshSession();
    if (error) console.log(`[auth] refresh error=${error.message}`);
    return data.session?.access_token ?? null;
  },
  /** 서버가 세션을 거부하지 않았는지 (거부하면 저장한 세션을 지운다). 연결 문제로 갱신하지 못했을 때 로그아웃하지 않는다 */
  keepsSession: async (): Promise<boolean> => (await readStoredSession()) !== null,
  signOut,
};
