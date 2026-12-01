/**
 * 카카오 로그인(Supabase OAuth, PKCE) 콜백 URL 처리 — 순수 함수 (react-native·supabase-js import 금지, Node 테스트용)
 *
 * 흐름: signInWithOAuth(skipBrowserRedirect) → WebBrowser.openAuthSessionAsync(url, AUTH_REDIRECT_URL)
 *   → 결과 URL `lifecuration://auth-callback?code=...` 의 code 로 exchangeCodeForSession.
 * 실패하면 Supabase 가 `?error=...&error_description=...` (가끔 `#` 뒤) 로 돌려준다.
 */

export const AUTH_CALLBACK_PATH = 'auth-callback';

/** app.json scheme 과 같아야 한다. Supabase 대시보드 Auth → URL Configuration → Redirect URLs 에도 등록 */
export const AUTH_REDIRECT_URL = `lifecuration://${AUTH_CALLBACK_PATH}`;

export type AuthCallback =
  | { kind: 'code'; code: string }
  | { kind: 'error'; message: string }
  | { kind: 'none' };

/** `?a=b` 와 `#a=b` 양쪽의 파라미터 (같은 키면 query 우선) */
function paramsOf(url: string): URLSearchParams {
  const hashAt = url.indexOf('#');
  const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const hash = hashAt >= 0 ? url.slice(hashAt + 1) : '';
  const qAt = beforeHash.indexOf('?');
  const query = qAt >= 0 ? beforeHash.slice(qAt + 1) : '';
  const merged = new URLSearchParams(hash);
  for (const [k, v] of new URLSearchParams(query)) merged.set(k, v);
  return merged;
}

/** 콜백 URL → code / 오류 메시지 / 아무것도 없음. 오류가 code 보다 우선 */
export function parseAuthCallback(url: string): AuthCallback {
  const p = paramsOf(url);
  const error = p.get('error')?.trim();
  const description = p.get('error_description')?.trim();
  if (error || description) {
    return { kind: 'error', message: description || error || '로그인하지 못했어요' };
  }
  const code = p.get('code')?.trim();
  if (code) return { kind: 'code', code };
  return { kind: 'none' };
}

/**
 * 딥링크 경로가 로그인 콜백인지. +native-intent 가 받는 path 는
 * `lifecuration://auth-callback?code=..` 전체이거나 `/auth-callback?..` 일 수 있다.
 */
export function isAuthCallbackPath(path: string): boolean {
  let rest = path.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest);
  if (scheme) rest = rest.slice(scheme[0].length);
  rest = rest.replace(/^\/+/, '');
  const first = rest.split(/[/?#]/, 1)[0];
  return first.toLowerCase() === AUTH_CALLBACK_PATH;
}
