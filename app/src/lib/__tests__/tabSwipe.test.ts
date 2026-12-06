import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cancelsPress, enterShift, releaseVelocity, shiftFor, swipeDecision, swipeTarget, tabIndexOf, TAB_ORDER, type SwipeMove } from '../tabSwipe.ts';
import { tabSwipe } from '../../theme/tokens.ts';

const W = 390;
const LAST = TAB_ORDER.length - 1;
const move = (m: Partial<SwipeMove>): SwipeMove => ({
  dx: -40, dy: 2, startX: 200, width: W, elapsedMs: 60, touches: 1, blocked: false, ...m,
});

test('TAB_ORDER: 홈 → 내 장소 → 같이 가기 → 설정', () => {
  assert.deepEqual(TAB_ORDER.map((t) => t.label), ['홈', '내 장소', '같이 가기', '설정']);
  assert.deepEqual(TAB_ORDER.map((t) => t.name), ['(home)', 'my', 'course', 'settings']);
  assert.deepEqual(TAB_ORDER.map((t) => t.href), ['/', '/my', '/course', '/settings']);
  assert.equal(tabIndexOf('course'), 2);
});

test('swipeDecision: 가로로 충분히 움직이면 밀기', () => {
  assert.equal(swipeDecision(move({})), 'claim');
  assert.equal(swipeDecision(move({ dx: 40 })), 'claim');
});

test('swipeDecision: 조금 움직인 동안은 기다린다', () => {
  assert.equal(swipeDecision(move({ dx: -tabSwipe.slop + 1, dy: 0 })), 'wait');
});

test('swipeDecision: 세로 스크롤·대각선은 밀기가 아니다', () => {
  assert.equal(swipeDecision(move({ dx: 3, dy: 30 })), 'reject');
  assert.equal(swipeDecision(move({ dx: 30, dy: 25 })), 'reject');
});

test('swipeDecision: 막힌 곳(가로 목록·키보드)·두 손가락·양쪽 끝·오래 누른 뒤는 밀기가 아니다', () => {
  assert.equal(swipeDecision(move({ blocked: true })), 'reject');
  assert.equal(swipeDecision(move({ touches: 2 })), 'reject');
  assert.equal(swipeDecision(move({ startX: tabSwipe.edgeGuard - 1 })), 'reject');
  assert.equal(swipeDecision(move({ startX: W - tabSwipe.edgeGuard + 1 })), 'reject');
  assert.equal(swipeDecision(move({ elapsedMs: tabSwipe.maxHoldMs + 1 })), 'reject');
});

test('swipeTarget: 왼쪽으로 밀면 오른쪽 탭, 오른쪽으로 밀면 왼쪽 탭', () => {
  const dx = W * tabSwipe.distance + 1;
  assert.equal(swipeTarget({ index: 1, dx: -dx, vx: 0, width: W }), 2);
  assert.equal(swipeTarget({ index: 1, dx, vx: 0, width: W }), 0);
});

test('swipeTarget: 짧고 느리면 제자리, 짧아도 빠르면 이동', () => {
  assert.equal(swipeTarget({ index: 1, dx: -50, vx: -0.1, width: W }), null);
  assert.equal(swipeTarget({ index: 1, dx: -50, vx: -tabSwipe.velocity, width: W }), 2);
  assert.equal(swipeTarget({ index: 1, dx: -(tabSwipe.minFlick - 1), vx: -2, width: W }), null);
});

test('swipeTarget: 되돌리며 놓으면 취소', () => {
  assert.equal(swipeTarget({ index: 1, dx: -200, vx: tabSwipe.velocity, width: W }), null);
});

test('releaseVelocity: 멈췄다 떼면 0, 움직이다 바로 떼면 그대로', () => {
  assert.equal(releaseVelocity(-0.6, tabSwipe.restMs + 1), 0);
  assert.equal(releaseVelocity(-0.6, 16), -0.6);
  const far = { index: 1, dx: -80, width: W };
  assert.equal(swipeTarget({ ...far, vx: releaseVelocity(-0.6, 300) }), null);
  assert.equal(swipeTarget({ ...far, vx: releaseVelocity(-0.6, 16) }), 2);
});

test('cancelsPress: 한 손가락으로 옆으로 더 움직였을 때만 누름을 취소한다', () => {
  assert.equal(cancelsPress({ dx: -40, dy: 2, touches: 1 }), true);
  assert.equal(cancelsPress({ dx: 40, dy: 30, touches: 1 }), true);
  assert.equal(cancelsPress({ dx: tabSwipe.slop - 1, dy: 0, touches: 1 }), false);
  assert.equal(cancelsPress({ dx: 30, dy: 60, touches: 1 }), false);
  assert.equal(cancelsPress({ dx: -40, dy: 2, touches: 2 }), false);
});

test('swipeTarget: 첫·마지막 탭 바깥으로는 가지 않는다', () => {
  assert.equal(swipeTarget({ index: 0, dx: 300, vx: 2, width: W }), null);
  assert.equal(swipeTarget({ index: LAST, dx: -300, vx: -2, width: W }), null);
});

test('shiftFor: 인식 거리만큼 빼고 따라가며 최대 거리를 넘지 않는다', () => {
  assert.equal(shiftFor({ index: 1, dx: tabSwipe.slop, width: W, reduceMotion: false }), 0);
  assert.equal(shiftFor({ index: 1, dx: -(tabSwipe.slop + 100), width: W, reduceMotion: false }), -100 * tabSwipe.follow);
  assert.equal(shiftFor({ index: 1, dx: 5000, width: W, reduceMotion: false }), W * tabSwipe.maxShift);
});

test('shiftFor: 끝에서는 저항만', () => {
  assert.equal(shiftFor({ index: 0, dx: tabSwipe.slop + 100, width: W, reduceMotion: false }), 100 * tabSwipe.resist);
  assert.equal(shiftFor({ index: LAST, dx: -(tabSwipe.slop + 100), width: W, reduceMotion: false }), -100 * tabSwipe.resist);
});

test('동작 줄이기: 따라가지도, 들어오며 움직이지도 않는다', () => {
  assert.equal(shiftFor({ index: 1, dx: 200, width: W, reduceMotion: true }), 0);
  assert.equal(enterShift(0, 1, true), 0);
});

test('enterShift: 오른쪽 탭은 오른쪽에서, 왼쪽 탭은 왼쪽에서 들어온다', () => {
  assert.equal(enterShift(0, 1, false), tabSwipe.enterOffset);
  assert.equal(enterShift(2, 1, false), -tabSwipe.enterOffset);
});
