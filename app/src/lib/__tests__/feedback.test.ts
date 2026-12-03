import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  FEEDBACK_MAX, NO_SCREEN, appInfo, cleanFeedback, createFeedbackScreen, createRequestIds, describeFeedbackError, feedbackArgs,
  feedbackErrorOf, feedbackMeta, mergeFeedback, parseFeedbackList, screenOf, toggleFeedback,
} from '../feedback.ts';

const migration = readFileSync(new URL('../../../../supabase/migrations/20261203150000_feedback.sql', import.meta.url), 'utf8');

test('screenOf: 그룹은 빼고 동적 경로는 [id] 그대로', () => {
  assert.equal(screenOf(['(tabs)', '(home)']), '/');
  assert.equal(screenOf(['(tabs)', 'my']), '/my');
  assert.equal(screenOf(['(tabs)', 'my', 'index']), '/my');
  assert.equal(screenOf(['post', '[id]']), '/post/[id]');
  assert.equal(screenOf(['poll', 'new']), '/poll/new');
  assert.equal(screenOf(['course', '[id]?from=x']), '/course/[id]');
  assert.equal(screenOf([]), '/');
});

test('screenOf: 값이 들어온 칸은 [id]로 바꾼다', () => {
  assert.equal(screenOf(['post', '9b2d1c1e-aaaa-4bbb-8ccc-0123456789ab']), '/post/[id]');
  assert.equal(screenOf(['post', '123']), '/post/[id]');
  assert.equal(screenOf(['post', 'lc_secret']), '/post/[id]');
  assert.equal(screenOf(['post', '한글']), '/post/[id]');
  assert.equal(screenOf(['post', 'a'.repeat(30)]), '/post/[id]');
  assert.equal(screenOf(['a', 'b', 'c', 'd']), '/a/b/c');
});

test('screenOf 결과는 서버 형식을 통과한다', () => {
  const pattern = /feedback_meta\(p_screen, '(.+)'\)/.exec(migration)?.[1];
  assert.ok(pattern);
  const re = new RegExp(pattern);
  for (const s of [[], ['(tabs)', 'my'], ['post', '[id]'], ['handle-share'], ['+not-found'], ['course', 'explore'], ['x', '한글']]) {
    assert.match(screenOf(s), re);
  }
  assert.doesNotMatch('/post/123', re);
  assert.doesNotMatch('/my?x=1', re);
});

test('보던 화면: 설정과 의견 화면을 거쳐도 그 전 화면을 기억한다', () => {
  const s = createFeedbackScreen();
  assert.equal(s.get(), NO_SCREEN);
  s.note(['(tabs)', 'settings']);
  assert.equal(s.get(), '/settings');
  s.note(['course', '[id]']);
  s.note(['(tabs)', 'settings']);
  s.note(['feedback']);
  assert.equal(s.get(), '/course/[id]');
});

test('cleanFeedback: 공백 정리, 제어 문자 제거, 길이는 글자 수', () => {
  assert.equal(cleanFeedback('  안녕\r\n하세요\u0007‮ '), '안녕\n하세요');
  assert.equal(cleanFeedback('a\rb\tc'), 'a\nb\tc');
  assert.equal(cleanFeedback('👨‍👩‍👧'), '👨‍👩‍👧');
  assert.equal(cleanFeedback(' \n\t '), null);
  assert.equal(cleanFeedback('\u0000'), null);
  assert.equal(cleanFeedback('​​'), null);
  assert.equal([...cleanFeedback('😀'.repeat(FEEDBACK_MAX))!].length, FEEDBACK_MAX);
  assert.equal(cleanFeedback('가'.repeat(FEEDBACK_MAX + 1)), null);
  assert.equal(cleanFeedback('\ud83d'), null);
});

test('요청 id: 같은 글은 다시 보내도 같고 글을 고치거나 보내고 나면 바뀐다', () => {
  let n = 0;
  const ids = createRequestIds(() => `id${++n}`);
  assert.equal(ids.of('a'), 'id1');
  assert.equal(ids.of('a'), 'id1');
  assert.equal(ids.of('b'), 'id2');
  ids.done();
  assert.equal(ids.of('b'), 'id3');
});

test('appInfo: iOS 기기 종류와 버전', () => {
  assert.deepEqual(appInfo({ os: 'ios', osVersion: '26.3', idiom: 'phone', version: '0.1.0', build: '8' }), {
    app_version: '0.1.0', build: '8', os: 'iOS 26.3', device: 'iPhone',
  });
  assert.deepEqual(appInfo({ os: 'ios', osVersion: '26.3', idiom: 'pad', version: null, build: undefined }), {
    app_version: null, build: null, os: 'iOS 26.3', device: 'iPad',
  });
  assert.equal(appInfo({ os: 'android', osVersion: 36, idiom: undefined, version: '1', build: 12 }).os, 'Android 36');
});

test('feedbackArgs: 서버 함수의 인자 이름과 같다', () => {
  const args = feedbackArgs('r', '글', { app_version: '1', build: '2', os: 'iOS 1', device: 'iPhone' }, '/my');
  const names = [...(/create function public\.send_feedback\(([\s\S]+?)\)\nreturns/.exec(migration)?.[1] ?? '').matchAll(/(p_\w+)/g)].map((m) => m[1]);
  assert.deepEqual(Object.keys(args), names);
});

test('오류 구분과 문구', () => {
  assert.equal(feedbackErrorOf({ code: 'PGRST202', message: 'Could not find the function' }), 'unavailable');
  assert.equal(feedbackErrorOf({ code: '42883' }), 'unavailable');
  assert.equal(feedbackErrorOf({ code: '22023', message: 'LIMIT_EXCEEDED' }), 'limit');
  assert.equal(feedbackErrorOf({ code: '22023', message: 'BAD_REQUEST' }), 'bad');
  assert.equal(feedbackErrorOf({ code: '42501', message: 'AUTH_REQUIRED' }), 'auth');
  assert.equal(feedbackErrorOf({ code: '42501', message: 'permission denied for function send_feedback' }), 'auth');
  assert.equal(feedbackErrorOf({ code: 'PGRST301', message: 'JWT expired' }), 'auth');
  assert.equal(feedbackErrorOf({ code: '', message: 'TypeError: Network request failed' }), 'retry');
  assert.equal(feedbackErrorOf(null), 'retry');
  assert.match(describeFeedbackError('unavailable'), /지금은 보낼 수 없어요/);
  for (const k of ['unavailable', 'limit', 'bad', 'auth', 'retry'] as const) assert.ok(describeFeedbackError(k).length > 0);
});

const item = (id: number, status = 'open') => ({
  id, nickname: '조용한 여행자 #0001', body: `글 ${id}`, app_version: '0.1.0', build: '8', os: 'iOS 26.3', device: 'iPhone', screen: '/my', status, created_at: '2026-12-03T00:00:00Z',
});

test('관리자 목록: 해석과 이어 읽기, 처리함', () => {
  const p = parseFeedbackList({ open_count: 3, items: [item(3), { id: 'x' }, item(2, 'done'), null] });
  assert.equal(p.openCount, 3);
  assert.deepEqual(p.items.map((i) => [i.id, i.done]), [[3, false], [2, true]]);
  assert.deepEqual(parseFeedbackList(null), { openCount: 0, items: [] });

  const merged = mergeFeedback(p, parseFeedbackList({ open_count: 2, items: [item(2, 'done'), item(1)] }));
  assert.deepEqual(merged.items.map((i) => i.id), [3, 2, 1]);
  assert.equal(merged.openCount, 2);

  const done = toggleFeedback(p, 3, true);
  assert.equal(done.openCount, 2);
  assert.equal(done.items[0].done, true);
  assert.deepEqual(toggleFeedback(done, 3, true), done);
  assert.equal(toggleFeedback(done, 3, false).openCount, 3);
  assert.deepEqual(toggleFeedback(p, 99, true), p);
});

test('관리자 목록: 앱 정보 한 줄', () => {
  const [full] = parseFeedbackList({ items: [item(1)] }).items;
  assert.equal(feedbackMeta(full), '0.1.0 (8) · iOS 26.3 · iPhone · /my');
  assert.equal(feedbackMeta({ ...full, appVersion: null, build: null, os: null, device: null, screen: null }), '');
});
