import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveNoticeOf } from '../saveNotice.ts';

test('새로 저장 → 저장했어요', () => {
  assert.deepEqual(saveNoticeOf({ postId: 'p', existing: false }, { authed: true, placeCount: 2 }), { kind: 'saved', text: '장소 2곳을 저장했어요' });
});

test('장소를 못 찾은 게시물 → 게시물만 저장했다고 알린다', () => {
  assert.equal(saveNoticeOf({ postId: 'p', existing: false }, { authed: true, placeCount: 0 })?.text, '게시물만 저장했어요');
});

test('이미 저장 → 이미 저장한 게시물이에요', () => {
  assert.deepEqual(saveNoticeOf({ postId: 'p', existing: true }, { authed: true, placeCount: 2 }), {
    kind: 'existing',
    text: '이미 저장한 게시물이에요',
  });
});

test('로그인인데 saved=null → 저장하지 못했어요', () => {
  assert.deepEqual(saveNoticeOf(null, { authed: true, placeCount: 2 }), { kind: 'failed', text: '저장하지 못했어요' });
});

test('비로그인 → 카카오 로그인 안내', () => {
  assert.deepEqual(saveNoticeOf(null, { authed: false, placeCount: 2 }), { kind: 'login', text: '카카오로 로그인하면 자동으로 저장돼요' });
});

test('토큰 거부로 로그아웃됨 → 다시 로그인 안내', () => {
  const n = saveNoticeOf(null, { authed: false, placeCount: 2, signedOut: true });
  assert.equal(n?.kind, 'login');
  assert.match(n!.text, /다시 로그인/);
});

test('로그인 기능 꺼짐(설정 없음) + 비로그인 → 안내 없음', () => {
  assert.equal(saveNoticeOf(null, { authed: false, placeCount: 2, authAvailable: false }), null);
});
