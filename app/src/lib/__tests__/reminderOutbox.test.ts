// 공유 완료 알림 노출 기록 재전송 대기열
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueOutbox,
  parseOutbox,
  pendingOutbox,
  removeOutbox,
  REMINDER_OUTBOX_MAX,
  REMINDER_OUTBOX_TTL_MS,
  shouldRetryReminder,
} from '../reminderOutbox.ts';

const NOW = Date.parse('2026-12-02T00:00:00Z');
const item = (placeId: string, at = NOW - 1000, userId = 'u1') => ({ userId, placeId, at });

test('실패한 기록은 남고 다음에 다시 보낼 대상이 되며, 성공한 기록만 지운다', () => {
  let q = enqueueOutbox([], [item('a'), item('b')], NOW);
  q = removeOutbox(q, [item('a')]);
  assert.deepEqual(pendingOutbox(q, 'u1', NOW + 60_000).map((i) => i.placeId), ['b']);
  // 보내는 동안 새로 들어온 기록은 지우지 않는다
  q = removeOutbox(enqueueOutbox(q, [item('c')], NOW), [item('b')]);
  assert.deepEqual(q.map((i) => i.placeId), ['c']);
});

test('같은 소비 기록을 다시 읽어도 한 번만, 7일이 지나면 버리고, 상한을 넘으면 오래된 것부터 버린다', () => {
  const q = enqueueOutbox([item('a')], [item('a'), item('old', NOW - REMINDER_OUTBOX_TTL_MS)], NOW);
  assert.deepEqual(q, [item('a')]);
  assert.deepEqual(pendingOutbox([item('a')], 'u1', NOW + REMINDER_OUTBOX_TTL_MS), []);
  const many = Array.from({ length: REMINDER_OUTBOX_MAX + 5 }, (_, i) => item(`p${i}`, NOW - 1000 + i));
  const capped = enqueueOutbox([], many, NOW);
  assert.equal(capped.length, REMINDER_OUTBOX_MAX);
  assert.equal(capped[0].placeId, 'p5');
});

test('다른 회원의 기록은 보내지 않고 남겨 둔다', () => {
  const q = [item('a'), item('b', NOW - 500, 'u2')];
  assert.deepEqual(pendingOutbox(q, 'u2', NOW).map((i) => i.placeId), ['b']);
  assert.equal(q.length, 2);
});

test('parseOutbox: 깨진 값은 빈 목록, 이상한 항목만 버린다', () => {
  for (const raw of [null, undefined, '', '{', '{}', '"x"']) assert.deepEqual(parseOutbox(raw), []);
  assert.deepEqual(parseOutbox(JSON.stringify([null, { userId: 'u1', placeId: 'a', at: 'x' }, { userId: '', placeId: 'a', at: 1 }, item('a')])), [item('a')]);
});

test('shouldRetryReminder: 잘못된 요청만 포기하고 네트워크·토큰·서버 오류는 다시 보낸다', () => {
  assert.equal(shouldRetryReminder('22023'), false);
  assert.equal(shouldRetryReminder('22P02'), false);
  for (const c of ['', undefined, null, '42501', 'PGRST202', 'PGRST301', '57014']) assert.equal(shouldRetryReminder(c), true);
});
