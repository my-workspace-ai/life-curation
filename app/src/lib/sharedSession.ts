/**
 * 로그인 세션을 공유 확장(iOS Share Extension)과 나눠 쓰는 저장소 — 순수 로직 (의존성 주입, Node 테스트용)
 *
 * 공유 확장은 앱을 열지 않고 analyze 를 호출해 저장한다. 그러려면 앱의 Supabase 세션(액세스·리프레시 토큰)을 읽어야 한다.
 * 그래서 supabase-js 의 세션 저장소를 App Group 공유 키체인(expo-secure-store, accessGroup)으로 옮긴다.
 * - 확장이 토큰을 갱신하면 같은 항목에 새 세션을 쓴다. supabase-js 는 getSession() 때마다 저장소를 다시 읽으므로
 *   앱도 갱신된 세션을 그대로 이어 쓴다 (리프레시 토큰은 한 번 쓰면 바뀌므로 저장소가 하나여야 한다).
 * - 기존 사용자의 세션은 AsyncStorage 에 있다 → 처음 읽을 때 키체인으로 옮긴다 (다시 로그인할 필요 없음).
 * - 키체인 쓰기가 실패하면(권한 설정 누락 등) AsyncStorage 에 그대로 저장한다. 로그인은 유지되고 확장만 앱을 여는 방식으로 돌아간다.
 */

/** supabase-js `auth.storage` 와 같은 모양 */
export interface SessionStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface SharedSessionStorageDeps {
  /** 공유 키체인 (확장도 읽는다) */
  shared: SessionStorage;
  /** 예전 저장소 (AsyncStorage) */
  legacy: SessionStorage;
  log?: (message: string) => void;
}

export function createSharedSessionStorage({ shared, legacy, log = () => {} }: SharedSessionStorageDeps): SessionStorage {
  return {
    async getItem(key) {
      const k = keychainKeyOf(key);
      try {
        const value = await shared.getItem(k);
        if (value !== null) return value;
      } catch (e) {
        log(`[shared-session] keychain read error=${errorText(e)}`);
      }
      const old = await legacy.getItem(key).catch(() => null);
      if (old === null) return null;
      // 예전 저장소에만 있으면 키체인으로 옮긴다. 실패해도 값은 돌려준다
      try {
        await shared.setItem(k, old);
        await legacy.removeItem(key).catch(() => {});
        log('[shared-session] migrated to keychain');
      } catch (e) {
        log(`[shared-session] migrate error=${errorText(e)}`);
      }
      return old;
    },
    async setItem(key, value) {
      const k = keychainKeyOf(key);
      try {
        await shared.setItem(k, value);
        await legacy.removeItem(key).catch(() => {});
      } catch (e) {
        log(`[shared-session] keychain write error=${errorText(e)}`);
        await legacy.setItem(key, value);
        // 키체인에 남은 예전 값이 새 값보다 먼저 읽히지 않게 지운다
        await shared.removeItem(k).catch(() => {});
      }
    },
    async removeItem(key) {
      await shared.removeItem(keychainKeyOf(key)).catch((e) => log(`[shared-session] keychain remove error=${errorText(e)}`));
      await legacy.removeItem(key).catch(() => {});
    },
  };
}

/** expo-secure-store 키는 영숫자·`.`·`-`·`_` 만 된다. 나머지 글자는 `_` 로 바꾼다 */
export function keychainKeyOf(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** supabase-js 기본 세션 키 `sb-<프로젝트 ref>-auth-token` (createClient 에 storageKey 를 주지 않을 때) */
export function supabaseSessionKeyOf(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
}

/** 확장이 읽는 설정 항목. anon 키는 앱에 이미 들어 있는 공개 키다 (service_role 아님) */
export interface ShareConfig {
  supabaseUrl: string;
  anonKey: string;
  /** 키체인에서 세션을 찾을 키 (keychainKeyOf 적용) */
  sessionKey: string;
}

export function shareConfigOf(supabaseUrl: string, anonKey: string): ShareConfig {
  return {
    supabaseUrl: supabaseUrl.replace(/\/+$/, ''),
    anonKey,
    sessionKey: keychainKeyOf(supabaseSessionKeyOf(supabaseUrl)),
  };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
