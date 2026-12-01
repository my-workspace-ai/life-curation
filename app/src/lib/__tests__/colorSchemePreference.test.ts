import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLOR_SCHEME_OPTIONS,
  COLOR_SCHEME_PREFERENCE_KEY,
  loadColorSchemePreference,
  parseColorSchemePreference,
  resolveColorScheme,
  toAppearanceOverride,
} from '../colorSchemePreference.ts';

test('저장값이 올바르면 그대로 읽는다', () => {
  assert.equal(parseColorSchemePreference('system'), 'system');
  assert.equal(parseColorSchemePreference('light'), 'light');
  assert.equal(parseColorSchemePreference('dark'), 'dark');
});

test('앞뒤 공백·대문자는 허용한다', () => {
  assert.equal(parseColorSchemePreference(' Dark '), 'dark');
});

test('없거나 알 수 없는 값이면 시스템 설정 따름', () => {
  for (const raw of [null, undefined, '', 'auto', 'unspecified', 'black', 1, {}, ['dark']]) {
    assert.equal(parseColorSchemePreference(raw), 'system', `raw=${JSON.stringify(raw)}`);
  }
});

test('Appearance 로 넘길 값: 시스템은 unspecified', () => {
  assert.equal(toAppearanceOverride('system'), 'unspecified');
  assert.equal(toAppearanceOverride('light'), 'light');
  assert.equal(toAppearanceOverride('dark'), 'dark');
});

test('그릴 모드: 직접 고른 값이 OS 값보다 우선', () => {
  assert.equal(resolveColorScheme('light', 'dark'), 'light');
  assert.equal(resolveColorScheme('dark', 'light'), 'dark');
  assert.equal(resolveColorScheme('dark', null), 'dark');
});

test('그릴 모드: 시스템 따름이면 OS 값, 모르면 라이트', () => {
  assert.equal(resolveColorScheme('system', 'dark'), 'dark');
  assert.equal(resolveColorScheme('system', 'light'), 'light');
  assert.equal(resolveColorScheme('system', null), 'light');
  assert.equal(resolveColorScheme('system', undefined), 'light');
  assert.equal(resolveColorScheme('system', 'unspecified'), 'light');
});

test('저장소에서 읽기: 정해진 키로 읽는다', async () => {
  const keys: string[] = [];
  const pref = await loadColorSchemePreference({
    getItem: async (key) => {
      keys.push(key);
      return 'dark';
    },
  });
  assert.equal(pref, 'dark');
  assert.deepEqual(keys, [COLOR_SCHEME_PREFERENCE_KEY]);
});

test('저장소에서 읽기: 값이 없으면 시스템', async () => {
  assert.equal(await loadColorSchemePreference({ getItem: async () => null }), 'system');
});

test('저장소에서 읽기: 실패하면 시스템', async () => {
  const pref = await loadColorSchemePreference({
    getItem: async () => {
      throw new Error('storage unavailable');
    },
  });
  assert.equal(pref, 'system');
});

test('설정 화면 선택지는 시스템·라이트·다크 순서', () => {
  assert.deepEqual(
    COLOR_SCHEME_OPTIONS.map((o) => o.value),
    ['system', 'light', 'dark'],
  );
});
