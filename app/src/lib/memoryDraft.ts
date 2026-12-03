/**
 * 앱이 켜져 있는 동안만 기억하는 값 (순수 함수, Node 테스트용). 회원이 다르거나 오래되면 돌려주지 않는다.
 * 기기에 저장하지 않아 로그아웃한 뒤나 다른 회원에게 보이지 않는다.
 */
export function createMemoryDraft<T>(ttlMs: number) {
  let kept: { userId: string; value: T; at: number } | null = null;
  return {
    keep(userId: string, value: T, now: number = Date.now()): void {
      kept = { userId, value, at: now };
    },
    read(userId: string | null, now: number = Date.now()): T | null {
      return kept && kept.userId === userId && now - kept.at < ttlMs ? kept.value : null;
    },
    /** 한 번 읽고 비운다 */
    take(userId: string | null, now: number = Date.now()): T | null {
      const v = this.read(userId, now);
      kept = null;
      return v;
    },
    clear(): void {
      kept = null;
    },
  };
}
