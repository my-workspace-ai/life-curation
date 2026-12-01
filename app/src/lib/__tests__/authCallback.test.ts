import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_REDIRECT_URL, isAuthCallbackPath, parseAuthCallback } from '../authCallback.ts';

test('redirect URL 은 app.json scheme + auth-callback', () => {
  assert.equal(AUTH_REDIRECT_URL, 'lifecuration://auth-callback');
});

test('parseAuthCallback: query 의 code', () => {
  assert.deepEqual(parseAuthCallback('lifecuration://auth-callback?code=abc-123'), { kind: 'code', code: 'abc-123' });
});

test('parseAuthCallback: hash 의 code 도 읽는다', () => {
  assert.deepEqual(parseAuthCallback('lifecuration://auth-callback#code=xyz'), { kind: 'code', code: 'xyz' });
});

test('parseAuthCallback: error_description 우선, 디코딩', () => {
  const r = parseAuthCallback(
    'lifecuration://auth-callback?error=access_denied&error_description=User%20denied%20consent&code=ignored',
  );
  assert.deepEqual(r, { kind: 'error', message: 'User denied consent' });
});

test('parseAuthCallback: + 는 공백, error 만 있으면 error 값', () => {
  assert.deepEqual(parseAuthCallback('lifecuration://auth-callback?error_description=Email+not+provided'), {
    kind: 'error',
    message: 'Email not provided',
  });
  assert.deepEqual(parseAuthCallback('lifecuration://auth-callback#error=server_error'), {
    kind: 'error',
    message: 'server_error',
  });
});

test('parseAuthCallback: 아무것도 없으면 none (빈 code 포함)', () => {
  assert.deepEqual(parseAuthCallback('lifecuration://auth-callback'), { kind: 'none' });
  assert.deepEqual(parseAuthCallback('lifecuration://auth-callback?code='), { kind: 'none' });
  assert.deepEqual(parseAuthCallback(''), { kind: 'none' });
});

test('isAuthCallbackPath: 콜백 딥링크 형태들', () => {
  for (const p of [
    'lifecuration://auth-callback?code=1',
    'lifecuration://auth-callback',
    '/auth-callback?code=1',
    'auth-callback',
    'lifecuration:///auth-callback#error=x',
    'exp+life-curation://auth-callback?code=1',
  ]) {
    assert.equal(isAuthCallbackPath(p), true, p);
  }
});

test('isAuthCallbackPath: 다른 경로는 false', () => {
  for (const p of [
    'lifecuration://expo-sharing',
    '/handle-share?shareAt=1',
    '/',
    '/my',
    'lifecuration://auth-callbackx',
    '/foo/auth-callback',
  ]) {
    assert.equal(isAuthCallbackPath(p), false, p);
  }
});
