/**
 * 로그인 상태를 고려한 analyze 호출 — 순수 로직 (의존성 주입, Node 테스트용)
 *
 * 계약(docs/api-contract.md): 사용자 토큰이 AUTH_INVALID 면 세션을 새로 고쳐 한 번 재시도하고,
 * 그래도 실패하면 로그아웃 후 비로그인으로 다시 분석한다 (분석은 비로그인으로도 된다).
 */
import type { AnalyzeOptions, AnalyzeOutcome } from './analyzeClient.ts';

export interface AnalyzeAuthDeps {
  analyze: (url: string, opts?: AnalyzeOptions) => Promise<AnalyzeOutcome>;
  /** 현재 세션의 access token (없으면 null) */
  getAccessToken: () => Promise<string | null>;
  /** refreshSession() 후 새 access token (실패하면 null) */
  refreshAccessToken: () => Promise<string | null>;
  /** 갱신에 실패한 뒤에도 기기에 세션이 남아 있는지 (연결 문제). 없으면 거부된 것으로 본다 */
  keepsSession?: () => Promise<boolean>;
  signOut: () => Promise<void>;
}

export interface AnalyzeAuthResult {
  outcome: AnalyzeOutcome;
  /** 마지막 요청이 사용자 토큰으로 갔는지 (true 면 저장 대상) */
  authed: boolean;
  /** 토큰이 끝내 거부돼 로그아웃했는지 */
  signedOut: boolean;
}

function isAuthInvalid(o: AnalyzeOutcome): boolean {
  return !o.ok && o.error.code === 'AUTH_INVALID';
}

export async function analyzeWithAuth(url: string, deps: AnalyzeAuthDeps): Promise<AnalyzeAuthResult> {
  const token = await safe(deps.getAccessToken, null);
  if (!token) {
    return { outcome: await deps.analyze(url), authed: false, signedOut: false };
  }

  const first = await deps.analyze(url, { accessToken: token });
  if (!isAuthInvalid(first)) return { outcome: first, authed: true, signedOut: false };

  const refreshed = await safe(deps.refreshAccessToken, null);
  if (refreshed) {
    const second = await deps.analyze(url, { accessToken: refreshed });
    if (!isAuthInvalid(second)) return { outcome: second, authed: true, signedOut: false };
  }

  // 연결 문제로 갱신하지 못했으면 로그아웃하지 않는다. 화면은 오류와 다시 시도를 보여 준다
  if (!refreshed && deps.keepsSession && (await safe(deps.keepsSession, false))) return { outcome: first, authed: true, signedOut: false };

  await safe(deps.signOut, undefined);
  return { outcome: await deps.analyze(url), authed: false, signedOut: true };
}

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}
