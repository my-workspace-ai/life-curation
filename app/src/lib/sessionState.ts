/**
 * 빈 세션이 로그아웃인지 판단한다 — 순수 함수 (Node 테스트용).
 * 만료된 토큰을 오프라인에서 갱신하지 못하면 supabase-js 는 빈 세션을 주지만 저장한 세션은 지우지 않는다.
 * 로그아웃하거나 토큰이 무효가 되면 저장한 세션을 지우고 SIGNED_OUT 을 보낸다.
 */
import type { Session } from '@supabase/supabase-js';

/** 기기에 저장한 세션. 형식이 다르면 null */
export function parseStoredSession(raw: string | null | undefined): Session | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { access_token?: unknown; refresh_token?: unknown; user?: { id?: unknown } } | null;
    const ok = v && typeof v.access_token === 'string' && typeof v.refresh_token === 'string' && typeof v.user?.id === 'string';
    return ok ? (v as unknown as Session) : null;
  } catch {
    return null;
  }
}

/** 화면과 예약이 따라야 할 세션. 로그아웃이 아닌 빈 세션이면 저장한 세션을 그대로 사용한다 */
export async function effectiveSession(event: string | null, session: Session | null, readStored: () => Promise<Session | null>): Promise<Session | null> {
  if (session || event === 'SIGNED_OUT') return session;
  return readStored().catch(() => null);
}

/** 이벤트를 받은 순서대로만 알린다. 저장한 세션을 읽는 동안 새 이벤트가 오면 앞 결과를 버린다 */
export function sessionFollower(readStored: () => Promise<Session | null>, apply: (event: string | null, session: Session | null) => void) {
  let seq = 0;
  return (event: string | null, session: Session | null): void => {
    const mine = ++seq;
    if (session || event === 'SIGNED_OUT') return apply(event, session);
    void effectiveSession(event, session, readStored).then((s) => {
      if (mine === seq) apply(event, s);
    });
  };
}
