import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { backgroundShareCopy, backgroundShareStatusOf, notificationRouteOf, REMINDER_ACTION_ID } from '../backgroundShare.ts';
import { LINK_SOURCE } from '../analyzeDeepLink.ts';

const base = { isIOS: true, authAvailable: true, signedIn: true, permission: 'granted' as const };

test('상태: iOS·로그인·알림 허용이면 ready', () => {
  assert.equal(backgroundShareStatusOf(base), 'ready');
  assert.equal(backgroundShareStatusOf({ ...base, isIOS: false }), 'unsupported');
  assert.equal(backgroundShareStatusOf({ ...base, authAvailable: false }), 'unsupported');
  assert.equal(backgroundShareStatusOf({ ...base, signedIn: false }), 'needs-login');
  assert.equal(backgroundShareStatusOf({ ...base, permission: 'undetermined' }), 'needs-permission');
  assert.equal(backgroundShareStatusOf({ ...base, permission: 'denied' }), 'denied');
});

test('문구: 버튼은 권한을 물을 수 있을 때와 설정으로 보낼 때만', () => {
  assert.equal(backgroundShareCopy('unsupported'), null);
  assert.equal(backgroundShareCopy('ready')?.action, null);
  assert.equal(backgroundShareCopy('needs-permission')?.action, '알림 켜기');
  assert.equal(backgroundShareCopy('denied')?.action, '설정 열기');
});

const ID = '0b5c2a1e-1f2d-4c3b-9a8e-7d6c5b4a3f21';

test('알림 → 게시물 화면', () => {
  assert.equal(notificationRouteOf({ url: `lifecuration://post/${ID}` }), `/post/${ID}`);
});

test('알림 → 게시물 id 가 uuid 가 아니면 무시', () => {
  assert.equal(notificationRouteOf({ url: 'lifecuration://post/../admin' }), null);
  assert.equal(notificationRouteOf({ url: 'lifecuration://post/' }), null);
});

test('알림 → 다시 시도는 분석 확인 카드', () => {
  const yt = 'https://youtube.com/shorts/abc';
  assert.equal(
    notificationRouteOf({ url: `lifecuration://analyze?url=${encodeURIComponent(yt)}` }),
    `/handle-share?url=${encodeURIComponent(yt)}&source=${LINK_SOURCE}`,
  );
});

test('알림 → 내 장소', () => {
  assert.equal(notificationRouteOf({ url: 'lifecuration://my' }), '/my');
});

test('알림 → 모르는 값은 null', () => {
  for (const d of [null, undefined, 'x', {}, { url: 1 }, { url: 'https://evil.example/post/x' }, { url: 'otherapp://analyze?url=x' }]) {
    assert.equal(notificationRouteOf(d), null);
  }
});

test('알림 "잊은 곳 보기" 버튼: reminderUrl 게시물로, 본문을 누르면 저장한 게시물로', () => {
  const saved = '11111111-2222-4333-8444-555555555555';
  const reminder = 'aaaaaaaa-2222-4333-8444-555555555555';
  const data = { url: `lifecuration://post/${saved}`, reminderUrl: `lifecuration://post/${reminder}` };
  assert.equal(notificationRouteOf(data, REMINDER_ACTION_ID), `/post/${reminder}`);
  assert.equal(notificationRouteOf(data), `/post/${saved}`);
  assert.equal(notificationRouteOf(data, 'com.apple.UNNotificationDefaultActionIdentifier'), `/post/${saved}`);
  // reminderUrl 이 틀리면 본문 링크대로
  assert.equal(notificationRouteOf({ ...data, reminderUrl: 'lifecuration://post/../admin' }, REMINDER_ACTION_ID), `/post/${saved}`);
  assert.equal(notificationRouteOf({ url: `lifecuration://post/${saved}` }, REMINDER_ACTION_ID), `/post/${saved}`);
});

test('버튼 id 는 공유 확장 상수(constants.json)와 같다', () => {
  const constants = JSON.parse(readFileSync(new URL('../../../plugins/share-extension/constants.json', import.meta.url), 'utf8'));
  assert.equal(constants.reminderAction, REMINDER_ACTION_ID);
  assert.equal(typeof constants.reminderKey, 'string');
});
