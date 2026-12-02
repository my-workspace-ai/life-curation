import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { EMPTY_PUSH_RECORD, friendNotificationRouteOf, hasStalePush, noticeCopy, OVERLAP_CONSENT, parsePushRecord, parseSavedOverlaps, PUSH_REFRESH_MS, shouldRefreshPush, type OverlapNotice } from '../friendAlerts.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const one = (pairId: string, nickname: string, ...names: string[]): OverlapNotice => ({ pairId, nickname, postId: 'post', places: names.map((n) => ({ placeId: n, placeName: n })) });

test('응답 파싱: 모양이 다른 항목은 버리고 전체가 다르면 null', () => {
  assert.deepEqual(parseSavedOverlaps({ notices: [], pending: false }), { notices: [], pending: false });
  const good = { pair_id: P1, nickname: '민지', post_id: 'p', places: [{ place_id: 'a', place_name: '온량' }, { place_id: 'b' }] };
  assert.deepEqual(parseSavedOverlaps({ notices: [good, null, { ...good, places: [] }, { ...good, nickname: ' ' }], pending: true }), {
    notices: [{ pairId: P1, nickname: '민지', postId: 'p', places: [{ placeId: 'a', placeName: '온량' }] }],
    pending: true,
  });
  for (const raw of [null, [], {}, { notices: 'x' }, 'x']) assert.equal(parseSavedOverlaps(raw), null);
});

test('안내 문구: 한 명·여러 명, 한 곳·여러 곳', () => {
  assert.equal(noticeCopy([], 'post'), null);
  assert.deepEqual(noticeCopy([one(P1, '민지', '온량')], 'post'), { title: '민지도 저장했어요', body: '같이 가자고 이야기해볼까요?', route: `/friends/${P1}` });
  assert.equal(noticeCopy([one(P1, '민지', '온량', '난포')], 'post')?.title, '민지도 이 중 2곳을 저장했어요');
  assert.equal(noticeCopy([one(P1, '민지', '온량'), one(P2, '지우', '온량')], 'post')?.title, '민지 외 1명도 저장했어요');
  assert.equal(noticeCopy([one(P1, '민지', '온량'), one(P2, '지우', '온량')], 'post')?.route, '/friends');
  assert.equal(noticeCopy([one(P1, '민지', '온량')], 'unseen')?.title, '온량, 민지도 저장했어요');
  assert.equal(noticeCopy([one(P1, '민지', '온량'), one(P1, '민지', '난포')], 'unseen')?.title, '민지도 2곳을 저장했어요');
});

test('알림 링크: 친구 화면만 연다', () => {
  assert.equal(friendNotificationRouteOf({ url: 'lifecuration://friends' }), '/friends');
  assert.equal(friendNotificationRouteOf({ url: `lifecuration://friends/${P1}` }), `/friends/${P1}`);
  for (const url of ['lifecuration://friends/join?code=ABCD', `lifecuration://friends/${P1}/x`, 'lifecuration://friends/../admin', 'https://evil.test', 'lifecuration://friendsx', `lifecuration://friends/${P1}?x=1`, 3, null]) {
    assert.equal(friendNotificationRouteOf({ url }), null);
  }
  assert.equal(friendNotificationRouteOf(null), null);
});

test('토큰 새로 고침은 같은 계정으로 등록한 지 하루가 지났을 때만', () => {
  const r = { userId: 'u', token: 't', at: 1_000, off: false };
  assert.equal(shouldRefreshPush(r, 'u', 1_000 + PUSH_REFRESH_MS), true);
  assert.equal(shouldRefreshPush(r, 'u', 1_000 + PUSH_REFRESH_MS - 1), false);
  assert.equal(shouldRefreshPush(r, 'u', 0), true);
  assert.equal(shouldRefreshPush({ ...r, off: true }, 'u', 1e12), false);
  assert.equal(shouldRefreshPush(r, 'other', 1e12), false);
  assert.equal(shouldRefreshPush(r, null, 1e12), false);
  assert.equal(shouldRefreshPush(EMPTY_PUSH_RECORD, 'u', 1e12), false);
});

test('로그아웃·계정 전환이면 남은 등록을 해제한다', () => {
  const r = { userId: 'u', token: 't', at: 1, off: false };
  assert.equal(hasStalePush(r, null), true);
  assert.equal(hasStalePush(r, 'other'), true);
  assert.equal(hasStalePush(r, 'u'), false);
  assert.equal(hasStalePush(EMPTY_PUSH_RECORD, null), false);
});

test('기기 기록이 깨져도 기본값', () => {
  for (const raw of [null, '', '{', '[]', '"x"']) assert.deepEqual(parsePushRecord(raw), EMPTY_PUSH_RECORD);
  assert.deepEqual(parsePushRecord('{"userId":"u","token":"t","at":"x","off":true}'), { userId: 'u', token: 't', at: 0, off: true });
});

test('동의 문구는 수락 화면과 초대 확인에 들어간다', () => {
  assert.match(OVERLAP_CONSENT, /서로 알게 돼요/);
  assert.match(OVERLAP_CONSENT, /그날 저녁에 알림/);
  for (const f of ['../../app/friends/join.tsx', '../../app/friends/index.tsx']) {
    assert.match(readFileSync(new URL(f, import.meta.url), 'utf8'), /OVERLAP_CONSENT/);
  }
});

test('권한을 묻는 호출은 설정 스위치(setFriendPush)에만 있다', () => {
  const src = readFileSync(new URL('../friendPush.ts', import.meta.url), 'utf8');
  assert.equal(src.match(/enableShareNotifications\(\)/g)?.length, 1);
  assert.equal(/requestPermissionsAsync|ensureNotificationPermission/.test(src), false);
});
