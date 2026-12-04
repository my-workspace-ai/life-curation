// 담았어요 표시와 연결 요청 (connect.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { acceptedFriend, canOfferConnect, connectName, createConnectOffers, describeConnectFailure, homeConnectLine, noConnect, parseConnectRequests, showsSaved } from '../connect.ts';
import type { FriendState } from '../friends.ts';
import { createPollsClient, toOwnerPoll, type PollsFailure } from '../polls.ts';
import { parseInbox, sentLines } from '../receivedPlans.ts';

const T = 'a'.repeat(32);
const fail = (code: PollsFailure['error']['code'], message = ''): PollsFailure => ({ ok: false, error: { code, message } });
const friends = [['1', '이수아'], ['2', '하린'], ['3', '민지'], ['4', '도윤']].map(([id, nickname]) => ({ id, nickname, overlapCount: 0, isNew: false }));

test('만든 쪽: 담은 친구를 따로 적는다', () => {
  assert.deepEqual(sentLines(friends, ['1'], ['1']), ['이수아 님이 담았어요']);
  assert.deepEqual(sentLines(friends, ['1', '2'], ['1']), ['하린 님에게 보냈어요', '이수아 님이 담았어요']);
  assert.deepEqual(sentLines(friends, ['1', '2', '3', '4'], ['1', '2', '3', '4']), ['이수아 님 외 3명이 담았어요']);
  assert.deepEqual(sentLines([], ['1'], ['1']), ['친구가 담았어요']);
  assert.deepEqual(sentLines([], ['1', '2'], ['1', '2']), ['친구 2명이 담았어요']);
  // 보낸 친구가 아니면 보이지 않고, 모르는 서버면 지금 그대로다
  assert.deepEqual(sentLines(friends, ['1'], ['2']), ['이수아 님에게 보냈어요']);
  assert.deepEqual(sentLines(friends, ['1'], undefined), ['이수아 님에게 보냈어요']);
  assert.deepEqual(sentLines(friends, [], ['1']), []);
});

test('saved_pair_ids 가 없으면 undefined', () => {
  const raw = { id: 'p', title: 't', region: 'r', options: [], sent_pair_ids: ['1'] };
  assert.equal('savedPairIds' in toOwnerPoll(raw)!, false);
  assert.deepEqual(toOwnerPoll({ ...raw, saved_pair_ids: ['1', 3] })!.savedPairIds, ['1']);
});

const share = { share_id: 's', token: T, title: 't', pair_id: 'f', nickname: '민지', course_id: null, saved_notice: true };
const plan = { course_id: 'c', token: T, title: 't', link: 'open', pair_id: null, nickname: null };
const box = (over: object) => parseInbox({ plans: [], shares: [], votes: [], summary: {}, saved_notice: true, ...over });

test('담음 안내: 연결된 친구가 보냈고 서버가 지원할 때만', () => {
  assert.equal(showsSaved(box({ shares: [share] }), T), true);
  assert.equal(showsSaved(box({ shares: [share], saved_notice: undefined }), T), false);
  assert.equal(showsSaved(box({ shares: [{ ...share, pair_id: null }] }), T), false);
  assert.equal(showsSaved(box({ shares: [{ ...share, saved_notice: undefined }] }), T), false, '투표로만 받은 약속');
  assert.equal(showsSaved(box({ shares: [share] }), 'b'.repeat(32)), false);
  assert.equal(showsSaved(box({ plans: [plan] }), T), false);
  assert.equal(showsSaved(null, T), false);
});

test('연결 권유: 링크로만 담은 약속', () => {
  assert.equal(canOfferConnect(box({ plans: [plan] }), T), true);
  assert.equal(canOfferConnect(box({ plans: [plan], saved_notice: false }), T), false);
  assert.equal(canOfferConnect(box({ plans: [{ ...plan, pair_id: 'f' }] }), T), false);
  assert.equal(canOfferConnect(box({ plans: [plan], shares: [share] }), T), false);
  assert.equal(canOfferConnect(box({ plans: [{ ...plan, link: 'cancelled' }] }), T), false);
  assert.equal(canOfferConnect(box({}), T), false);
  assert.equal(canOfferConnect(null, T), false);
});

test('요청 목록과 홈 줄', () => {
  const list = parseConnectRequests([{ request_id: 'r', poll_id: 'p', nickname: '이수아', plan_title: '성수 약속' }, { request_id: 'x' }, null])!;
  assert.deepEqual(list, [{ requestId: 'r', nickname: '이수아', planTitle: '성수 약속' }]);
  assert.equal(parseConnectRequests(undefined), null);
  assert.deepEqual([homeConnectLine(list)?.value, homeConnectLine(list)?.route], ['이수아 님이 연결을 요청했어요', '/friends']);
  assert.equal(homeConnectLine([...list, ...list])?.value, '연결 요청이 2건 있어요');
  assert.equal(homeConnectLine([]), null);
  assert.equal(homeConnectLine(null), null);
});

test('오류와 이름', () => {
  for (const c of ['NOT_READY', 'BAD_REQUEST', 'NOT_DEPLOYED', 'CONFIG_MISSING'] as const) assert.equal(noConnect(fail(c)), true);
  assert.equal(noConnect(fail('NETWORK_ERROR')), false);
  assert.match(describeConnectFailure(fail('TIMEOUT'), 'request').message, /두 번 요청되지 않아요/);
  assert.equal(describeConnectFailure(fail('LIMIT_EXCEEDED', '오늘은 끝'), 'request').message, '오늘은 끝');
  assert.equal(describeConnectFailure(fail('NOT_FOUND'), 'accept').title, '이미 사라진 요청이에요');
  assert.equal(connectName({ nickname: '현우', paused: false, hiddenUntil: null }, ''), '현우');
  assert.equal(connectName(null, ' 수아 '), '수아');
  assert.equal(connectName(undefined, '!'), null);
});

test('수락의 응답을 잃은 뒤 연결된 친구', () => {
  const state = (list: typeof friends) => ({ friends: list }) as unknown as FriendState;
  assert.equal(acceptedFriend(state(friends.slice(1)), state(friends), '이수아'), '1');
  assert.equal(acceptedFriend(state(friends.slice(1)), state(friends), '다른 이름'), null);
  assert.equal(acceptedFriend(state(friends), state(friends), '이수아'), null);
});

function memory() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: async (k: string) => m.get(k) ?? null,
    setItem: async (k: string, v: string) => void m.set(k, v),
    removeItem: async (k: string) => void m.delete(k),
    getAllKeys: async () => [...m.keys()],
  };
}

test('한 번만 묻기: 답하기 전에는 남고, 다시 담거나 앱을 다시 열어도 묻지 않는다', async () => {
  const store = memory();
  const a = createConnectOffers(store);
  assert.equal(await a.has('u', T), false);
  void a.put('u', T);
  assert.equal(await a.has('u', T), true);
  assert.equal(await a.has('v', T), false);
  await a.shown('u', T);
  assert.equal(await a.has('u', T), true);
  a.done('u', T);
  await a.put('u', T);
  assert.equal(await a.has('u', T), false);
  const b = createConnectOffers(store);
  await b.put('u', T);
  assert.equal(await b.has('u', T), false);
});

test('회원이 바뀌면 앞 회원의 기록을 지우고 늦은 저장은 버린다', async () => {
  const store = memory();
  const a = createConnectOffers(store);
  await a.put('u', T);
  await a.shown('u', T);
  await a.keepOnly('u');
  assert.equal(store.m.size, 1);
  store.m.set('other', '1');
  await a.put('u', 'b'.repeat(32));
  const late = a.shown('u', 'b'.repeat(32));
  await a.keepOnly(null);
  await late;
  assert.deepEqual([...store.m.keys()], ['other']);
  assert.equal(await a.has('u', 'b'.repeat(32)), false);
});

test('요청 본문', async () => {
  const sent: unknown[] = [];
  let reply: unknown = { ok: true, courseId: 'c', requests: [], pair_id: 'f' };
  const c = createPollsClient({ supabaseUrl: 'https://x', anonKey: 'k', fetch: async (_u, init) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(reply), { status: 200 });
  } });
  await c.receive(T, false, 't');
  await c.receive(T, true, 't', true);
  await c.connectRequest(T, '수아', 't');
  assert.deepEqual(await c.connectRequests('t'), { ok: true, requests: [] });
  assert.deepEqual(await c.connectAnswer('r', true, '현우', 't'), { ok: true, pairId: 'f' });
  await c.connectAnswer('r', false, null, 't');
  assert.deepEqual(sent, [
    { action: 'receive', token: T },
    { action: 'receive', token: T, replace: true, notify: true },
    { action: 'connect_request', token: T, nickname: '수아' },
    { action: 'connect_requests' },
    { action: 'connect_answer', requestId: 'r', accept: true, nickname: '현우' },
    { action: 'connect_answer', requestId: 'r', accept: false },
  ]);
  reply = { ok: false, error: { code: 'NOT_READY', message: '' } };
  const r = await c.connectRequests('t');
  assert.equal(!r.ok && noConnect(r), true);
});
