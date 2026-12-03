import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ackArgs, friendNotificationRouteOf, noticeCopy, OVERLAP_CONSENT, parseSavedOverlaps, type OverlapNotice } from '../friendAlerts.ts';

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
  assert.equal(noticeCopy([one(P1, '민지', '온량', '난포'), one(P2, '지우', '온량', '세운')], 'unseen')?.title, '민지 외 1명과 둘 다 찜한 곳이 모두 3곳이에요');
  assert.equal(noticeCopy([one(P1, '민지', '온량'), one(P2, '지우', '난포')], 'post')?.title, '이 게시물에서 민지 외 1명과 둘 다 찜한 곳이 모두 2곳이에요');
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

test('본 안내: 연결과 장소를 짝지어 100개까지', () => {
  assert.deepEqual(ackArgs([one(P1, '민지', 'a', 'b'), one(P2, '지우', 'a')]), { p_pair_ids: [P1, P1, P2], p_place_ids: ['a', 'b', 'a'] });
  assert.equal(ackArgs([one(P1, '민지', ...Array.from({ length: 120 }, (_, i) => `p${i}`))]).p_place_ids.length, 100);
});

test('동의 문구는 수락 화면과 초대 확인에 들어간다', () => {
  assert.match(OVERLAP_CONSENT, /서로 알게 돼요/);
  assert.match(OVERLAP_CONSENT, /그날 저녁에 알림/);
  for (const f of ['../../app/friends/join.tsx', '../../components/friends/InviteComposer.tsx']) {
    assert.match(readFileSync(new URL(f, import.meta.url), 'utf8'), /OVERLAP_CONSENT/);
  }
});

test('권한을 묻는 호출은 설정 스위치(setFriendPush)에만 있다', () => {
  const src = readFileSync(new URL('../friendPush.ts', import.meta.url), 'utf8');
  assert.equal(src.match(/enableShareNotifications\(\)/g)?.length, 1);
  assert.equal(/requestPermissionsAsync|ensureNotificationPermission/.test(src), false);
});

test('푸시 토큰 이벤트를 듣지 않고, 화면을 여는 것만으로 등록하지 않는다', () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.equal(/Notifications\.addPushTokenListener/.test(read('../friendPush.ts')), false);
  assert.match(read('../friendPush.ts'), /setAutoServerRegistrationEnabledAsync\(false\)/);
  assert.equal(/friendPush/.test(read('../../app/friends/join.tsx')), false);
  assert.match(read('../../components/friends/EveningAlertSetting.tsx'), /finally \{/);
});
