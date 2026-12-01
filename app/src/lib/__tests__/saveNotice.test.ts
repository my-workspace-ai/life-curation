import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveNoticeOf } from '../saveNotice.ts';

test('새로 저장 → 저장했어요', () => {
  assert.deepEqual(saveNoticeOf({ postId: 'p', existing: false }, { authed: true }), { kind: 'saved', text: '저장했어요' });
});

test('이미 저장 → 이미 저장한 게시물이에요', () => {
  assert.deepEqual(saveNoticeOf({ postId: 'p', existing: true }, { authed: true }), {
    kind: 'existing',
    text: '이미 저장한 게시물이에요',
  });
});

test('로그인인데 saved=null → 저장하지 못했어요', () => {
  assert.deepEqual(saveNoticeOf(null, { authed: true }), { kind: 'failed', text: '저장하지 못했어요' });
});

test('비로그인 → 카카오 로그인 안내', () => {
  assert.deepEqual(saveNoticeOf(null, { authed: false }), { kind: 'login', text: '카카오로 로그인하면 자동으로 저장돼요' });
});

test('토큰 거부로 로그아웃됨 → 다시 로그인 안내', () => {
  const n = saveNoticeOf(null, { authed: false, signedOut: true });
  assert.equal(n?.kind, 'login');
  assert.match(n!.text, /다시 로그인/);
});

test('로그인 기능 꺼짐(설정 없음) + 비로그인 → 안내 없음', () => {
  assert.equal(saveNoticeOf(null, { authed: false, authAvailable: false }), null);
});
