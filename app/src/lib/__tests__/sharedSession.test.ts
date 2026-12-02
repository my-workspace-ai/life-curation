import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createSharedSessionStorage,
  keychainKeyOf,
  shareConfigOf,
  supabaseSessionKeyOf,
  type SessionStorage,
} from '../sharedSession.ts';
import { palettes } from '../../theme/tokens.ts';

function memory(opts: { failWrite?: boolean; failRead?: boolean } = {}): SessionStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(k) {
      if (opts.failRead) throw new Error('read failed');
      return data.get(k) ?? null;
    },
    async setItem(k, v) {
      if (opts.failWrite) throw new Error('-34018 missing entitlement');
      data.set(k, v);
    },
    async removeItem(k) {
      data.delete(k);
    },
  };
}

const KEY = 'sb-txxxapjwlakspgzydgtl-auth-token';

test('키체인에 있으면 키체인 값을 읽는다', async () => {
  const shared = memory();
  const legacy = memory();
  shared.data.set(KEY, 'new');
  legacy.data.set(KEY, 'old');
  const s = createSharedSessionStorage({ shared, legacy });
  assert.equal(await s.getItem(KEY), 'new');
});

test('예전 저장소에만 있으면 키체인으로 옮기고 예전 값은 지운다', async () => {
  const shared = memory();
  const legacy = memory();
  legacy.data.set(KEY, 'session');
  const s = createSharedSessionStorage({ shared, legacy });
  assert.equal(await s.getItem(KEY), 'session');
  assert.equal(shared.data.get(KEY), 'session');
  assert.equal(legacy.data.has(KEY), false);
});

test('옮기기에 실패해도 예전 값을 돌려주고 남겨 둔다', async () => {
  const shared = memory({ failWrite: true });
  const legacy = memory();
  legacy.data.set(KEY, 'session');
  const s = createSharedSessionStorage({ shared, legacy });
  assert.equal(await s.getItem(KEY), 'session');
  assert.equal(legacy.data.get(KEY), 'session');
});

test('키체인 읽기 오류면 예전 저장소로 넘어간다', async () => {
  const legacy = memory();
  legacy.data.set(KEY, 'session');
  const s = createSharedSessionStorage({ shared: memory({ failRead: true }), legacy });
  assert.equal(await s.getItem(KEY), 'session');
});

test('둘 다 없으면 null', async () => {
  const s = createSharedSessionStorage({ shared: memory(), legacy: memory() });
  assert.equal(await s.getItem(KEY), null);
});

test('쓰기: 키체인에 쓰고 예전 값은 지운다', async () => {
  const shared = memory();
  const legacy = memory();
  legacy.data.set(KEY, 'old');
  const s = createSharedSessionStorage({ shared, legacy });
  await s.setItem(KEY, 'new');
  assert.equal(shared.data.get(KEY), 'new');
  assert.equal(legacy.data.has(KEY), false);
});

test('쓰기: 키체인이 실패하면 예전 저장소에 쓰고, 그 뒤 읽기도 새 값이다', async () => {
  const shared = memory();
  shared.data.set(KEY, 'stale');
  const failing: SessionStorage = { ...shared, setItem: async () => Promise.reject(new Error('no')) };
  const legacy = memory();
  const s = createSharedSessionStorage({ shared: failing, legacy });
  await s.setItem(KEY, 'new');
  assert.equal(legacy.data.get(KEY), 'new');
  assert.equal(shared.data.has(KEY), false, '키체인의 예전 값이 먼저 읽히지 않게 지운다');
  assert.equal(await s.getItem(KEY), 'new');
});

test('지우기: 두 저장소 모두', async () => {
  const shared = memory();
  const legacy = memory();
  shared.data.set(KEY, 'a');
  legacy.data.set(KEY, 'b');
  const s = createSharedSessionStorage({ shared, legacy });
  await s.removeItem(KEY);
  assert.equal(shared.data.size + legacy.data.size, 0);
});

test('키체인 키: 허용되지 않는 글자는 _ 로', () => {
  assert.equal(keychainKeyOf(KEY), KEY);
  assert.equal(keychainKeyOf('sb-a-auth-token-code-verifier/x:y'), 'sb-a-auth-token-code-verifier_x_y');
});

test('supabase-js 기본 세션 키와 같다', () => {
  assert.equal(supabaseSessionKeyOf('https://txxxapjwlakspgzydgtl.supabase.co'), KEY);
  assert.deepEqual(shareConfigOf('https://abc.supabase.co/', 'anon'), {
    supabaseUrl: 'https://abc.supabase.co',
    anonKey: 'anon',
    sessionKey: 'sb-abc-auth-token',
  });
});

// 확장(Swift)과 앱이 같은 값을 쓰는지: 플러그인 상수 ↔ app.json ↔ 디자인 토큰
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const constants = JSON.parse(readFileSync(here('../../../plugins/share-extension/constants.json'), 'utf8'));
const appJson = JSON.parse(readFileSync(here('../../../app.json'), 'utf8'));

test('App Group: 플러그인 상수 = app.json 확장 자격', () => {
  const ext = appJson.expo.extra.eas.build.experimental.ios.appExtensions.find(
    (e: { targetName: string }) => e.targetName === 'expo-sharing-extension',
  );
  assert.deepEqual(ext.entitlements['com.apple.security.application-groups'], [constants.appGroupId]);
  assert.equal(constants.appGroupId, `group.${appJson.expo.ios.bundleIdentifier}`);
});

test('확장 카드 색 = 디자인 토큰', () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const name of ['accent', 'surface', 'textPrimary', 'textSecondary'] as const) {
      assert.equal(constants.colors[scheme][name], palettes[scheme][name], `${scheme}.${name}`);
    }
  }
});
