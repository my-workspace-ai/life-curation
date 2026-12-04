import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canOfferAlerts, parseAlertOffer } from '../alertOffer.ts';
import { inviteMessage } from '../friends.ts';
import { createPollsClient, defaultPlanDate, newRequestId, pollActions, toOwnerPoll, type OwnerPoll, type PollOption, type PollsFailure } from '../polls.ts';
import {
  afterDirectSend, canResendVote, canSendToApp, closesLabel, describeSendFailure, describeVoteFailure, homeReceived, onlyNew, openVotes, parseInbox, parsePublicPlan, preselected, receivedLine, seesAllNew, sentIds, sentLine, shownPicks, voteLine, voteOfPlace,
  votesOfPair, withSent, withVoted, joinTarget,
} from '../receivedPlans.ts';
import { createVoters, pickVoter } from '../voters.ts';
import { wasShared } from '../shareOutcome.ts';

const T = 'a'.repeat(32);
const U = 'b'.repeat(32);
const NOW = new Date('2026-12-04T03:00:00Z');
const UID = '11111111-1111-4111-8111-111111111111';
const fail = (code: PollsFailure['error']['code'], message = ''): PollsFailure => ({ ok: false, error: { code, message } });
const vote = (over: object = {}) => ({ share_id: 'v1', pair_id: 'p1', nickname: '민지', token: T, share_url: `https://x/p/${T}`, title: '성수 투표', date: '2026-12-05', option_names: ['연무장 곳간', '대림창고'], closes_at: '2026-12-05T15:00:00Z', closed: false, is_new: true, ...over });
const share = (over: object = {}) => ({ share_id: 's1', token: U, title: '성수 약속', date: '2026-12-05', place_name: '연무장 곳간', stop_count: 1, changed: false, pair_id: 'p1', nickname: '민지', course_id: null, is_new: true, ...over });
const box = (votes: unknown, shares: object[] = [], count = 0) => parseInbox({ plans: [], shares, votes, summary: { new_count: count, next: shares[0] ?? null } })!;

test('받은 투표: 값이 없는 서버와 이상한 값', () => {
  assert.equal(parseInbox({ plans: [] })?.votes, null);
  assert.deepEqual(box([]).votes, []);
  assert.equal(box([vote({ token: '../a' }), vote({ share_id: null }), 1]).votes?.length, 0);
  const v = box([vote()]).votes![0];
  assert.deepEqual([v.shareId, v.pairId, v.nickname, v.token, v.optionNames, v.closed, v.isNew, v.voted], ['v1', 'p1', '민지', T, ['연무장 곳간', '대림창고'], false, true, false]);
});

test('홈: 새 약속, 새 투표, 투표하지 않은 열린 투표 순서이고 이름이 없다', () => {
  const route = `/poll/received?token=${T}`;
  assert.equal(homeReceived(box([vote()], [share()], 1), NOW)[0]?.label, '받은 약속');
  assert.equal(homeReceived(box([vote()], [share()], 1), NOW)[0]?.value, '친구가 약속을 보냈어요.');
  assert.deepEqual(homeReceived(box([vote()]), NOW)[0], { label: '받은 투표', hint: '받은 투표를 열어요', value: '친구가 투표를 보냈어요.', route });
  assert.deepEqual(homeReceived(box([vote(), vote({ share_id: 'v2', token: U })]), NOW)[0], { label: '받은 투표', hint: '받은 투표를 열어요', value: '친구가 보낸 새 투표가 2개 있어요.', route: '/poll/received' });
  assert.deepEqual(homeReceived(box([vote({ is_new: false })]), NOW)[0], { label: '받은 투표', hint: '받은 투표를 열어요', value: '친구가 보낸 투표가 1개 있어요.', route });
  assert.equal(homeReceived(box([vote({ is_new: false }), vote({ share_id: 'v2', token: U, is_new: false })]), NOW)[0]?.route, '/poll/received');
  assert.equal(homeReceived(box([vote({ closed: true })]), NOW)[0], undefined);
  assert.equal(homeReceived(box([vote()]), new Date('2026-12-05T15:00:01Z'))[0], undefined, '마감 시각이 지났다');
  assert.equal(homeReceived(withVoted(box([vote()]), new Set([T])), NOW)[0], undefined, '이미 투표했다');
  assert.equal(homeReceived(withVoted(box([vote()], [share({ is_new: false })]), new Set([T])), NOW)[0]?.value, '아직 담지 않은 약속이 1개 있어요.');
  assert.ok(!/민지|연무장|대림/.test(homeReceived(box([vote()]), NOW)[0]?.value ?? ''));
});

test('알림으로 열 때: 새 약속과 새 투표를 함께 센다', () => {
  assert.equal(onlyNew(box([vote()]), NOW), T);
  assert.equal(onlyNew(box([vote()], [share()]), NOW), null);
  assert.equal(onlyNew(withVoted(box([vote()], [share()]), new Set([T])), NOW), U);
  assert.equal(seesAllNew(box([vote()]), T, NOW), true);
  assert.equal(seesAllNew(box([vote()], [share()]), T, NOW), false);
  assert.equal(seesAllNew(box([vote({ is_new: false })]), T, NOW), false);
});

test('친구 화면: 이 친구가 보낸 열린 투표와 후보에 든 곳', () => {
  const b = box([vote(), vote({ share_id: 'v2', token: U, closed: true }), vote({ share_id: 'v3', token: 'c'.repeat(32), pair_id: 'p2' })]);
  assert.deepEqual(votesOfPair(b, 'p1', NOW).map((v) => v.shareId), ['v1']);
  assert.equal(voteOfPlace(b, 'p1', ' 연무장곳간 ', NOW)?.shareId, 'v1');
  assert.equal(voteOfPlace(b, 'p1', '다른 곳', NOW), null);
  assert.equal(votesOfPair(null, 'p1').length, 0);
  assert.equal(openVotes(b, NOW).length, 2);
  assert.match(receivedLine(box([vote()]), NOW), /투표하지 않은 투표 1개/);
  assert.equal(receivedLine(box([vote()], [share()]), NOW), '담지 않은 약속 1개 · 투표하지 않은 투표 1개');
  assert.equal(voteLine(b.votes![0], NOW), '후보 2곳 · 12월 6일 (일) 00:00에 마감');
  assert.match(voteLine(b.votes![1], NOW), /투표가 끝났어요/);
  assert.match(voteLine({ ...b.votes![0], voted: true }, NOW), /^투표했어요/);
  assert.equal(closesLabel('x'), null);
});

const option = (position: number, over: object = {}) => ({ position, place_name: `집${position}`, address: '서울', category: '카페', naver_map_url: 'https://map.naver.com/a', kakao_map_url: 'https://map.kakao.com/a', votes: null, ...over });
test('공개 투표: 후보와 내 선택, 투표 전에는 득표를 모른다', () => {
  const p = parsePublicPlan({ title: 't', closed: false, decided: null, closes_at: '2026-12-05T15:00:00Z', my_votes: [1], removed: 1, voters: null, options: [option(1), option(0), option(2, { kakao_map_url: 'javascript:1' })] })!;
  assert.deepEqual([p.options.map((o) => [o.position, o.votes]), p.myVotes, p.removed, p.voters], [[[0, null], [1, null]], [1], 1, null]);
  assert.equal(p.closesAt, '2026-12-05T15:00:00Z');
  assert.equal(p.decided, false);
  assert.deepEqual(parsePublicPlan({ title: 't' })!.options, []);
  // 다시 읽어도 고르던 것을 남기고 빠진 후보만 뺀다
  assert.deepEqual([...shownPicks(new Set([0, 2]), p.options)], [0]);
});

test('투표: 로그인 토큰 없이 같은 voterId 로 부른다', async () => {
  const seen: Array<{ body: Record<string, unknown>; auth: boolean }> = [];
  const client = createPollsClient({
    supabaseUrl: 'https://x', anonKey: 'k',
    fetch: async (_u, init) => {
      seen.push({ body: JSON.parse(String(init.body)) as Record<string, unknown>, auth: 'Authorization' in (init.headers as object) });
      return new Response(JSON.stringify({ ok: true, poll: { title: 't', closed: false, my_votes: [0], voters: 1, options: [option(0, { votes: 1 })] } }));
    },
  });
  const r = await client.vote(T, UID, [2, 0]);
  assert.equal(r.ok && r.plan.options[0].votes, 1);
  await client.view(T, UID);
  assert.deepEqual(seen, [
    { body: { action: 'vote', token: T, voterId: UID, positions: [0, 2] }, auth: false },
    { body: { action: 'view', token: T, voterId: UID }, auth: false },
  ]);
});

test('투표 실패는 투표하는 사람의 말로 알린다', () => {
  assert.match(describeVoteFailure(fail('CLOSED')).title, /끝났어요/);
  assert.equal(describeVoteFailure(fail('LIMIT_EXCEEDED', '가득 찼어요')).message, '가득 찼어요');
  assert.match(describeVoteFailure(fail('BAD_REQUEST')).title, /후보/);
  assert.match(describeVoteFailure(fail('TIMEOUT')).message, /두 번/);
  for (const c of ['CLOSED', 'LIMIT_EXCEEDED', 'BAD_REQUEST', 'NOT_FOUND', 'RATE_LIMITED', 'TIMEOUT'] as const) assert.ok(!/새 투표를 만들어|하루에 10개/.test(describeVoteFailure(fail(c)).message));
});

test('보낸 친구: 정하기 전에는 투표, 정한 뒤에는 약속', () => {
  const raw = { id: 'p', title: 't', region: '성수', share_url: 'https://x/p/a', options: [] };
  assert.equal(toOwnerPoll(raw)?.votePairIds, null);
  const open = toOwnerPoll({ ...raw, sent_pair_ids: [], vote_pair_ids: ['1', 2] })!;
  assert.deepEqual([open.votePairIds, sentIds(open), canSendToApp(open)], [['1'], ['1'], true]);
  assert.deepEqual(withSent(open, ['2']).votePairIds, ['1', '2']);
  const decided = { ...open, closed: true, decided: 0 };
  assert.deepEqual([sentIds(decided), canSendToApp(decided)], [[], true]);
  const sent = withSent(decided, ['1']);
  assert.deepEqual([sent.sentPairIds, sent.votePairIds], [['1'], []]);
  // 투표를 보낼 수 없는 서버, 마감하고 정하지 않은 투표, 숨긴 투표
  assert.equal(canSendToApp(toOwnerPoll({ ...raw, sent_pair_ids: [] })!), false);
  assert.equal(canSendToApp({ ...toOwnerPoll({ ...raw, sent_pair_ids: [] })!, decided: 0, closed: true }), true);
  assert.equal(canSendToApp({ ...open, closed: true }), false);
  assert.equal(canSendToApp({ ...decided, hidden: true }), false);
  const friends = ['1', '2'].map((id) => ({ id, nickname: id, overlapCount: 0, isNew: false }));
  assert.deepEqual(preselected(friends, [], ['2', 'gone']), ['2']);
  assert.deepEqual(preselected(friends, ['2'], ['2']), []);
  assert.equal(sentLine(friends, ['1'], '투표를'), '1 님에게 투표를 보냈어요');
});

test('초대 코드 입력칸: 약속 링크도 연다', () => {
  assert.deepEqual(joinTarget(`같이 가요\nhttps://x.workers.dev/p/${T}`), { plan: T });
  assert.deepEqual(joinTarget(inviteMessage('0A1B2C3D4E5F6G7H')), { code: '0A1B2C3D4E5F6G7H' });
  assert.deepEqual(joinTarget('0A1B-2C3D-4E5F-6G7H'), { code: '0A1B2C3D4E5F6G7H' });
  assert.equal(joinTarget('안녕'), null);
});

const memory = () => {
  const mem = new Map<string, string>();
  const state = { broken: false };
  const store = {
    getItem: async (k: string) => { if (state.broken) throw new Error('x'); return mem.get(k) ?? null; },
    setItem: async (k: string, v: string) => { if (state.broken) throw new Error('x'); mem.set(k, v); },
  };
  return { mem, state, store };
};
const found = (id: string | null) => ({ ok: true, id });

test('기기의 투표 식별자: 회원과 투표마다 다르고 실패해도 남의 값을 지우지 않는다', async () => {
  const { mem, state, store } = memory();
  let now = 1_000;
  const v = createVoters(store, () => now);
  const [a, b] = [newRequestId(), newRequestId()];
  assert.deepEqual(await v.find('u1', T), found(null));
  await Promise.all([v.claim('u1', T, a), v.mark('u1', T, a, true), v.claim('u1', U, b)]);
  assert.deepEqual([await v.find('u1', T), await v.find('u1', U), await v.find('guest', T), await v.find('u2', T)], [a, b, null, null].map(found));
  assert.deepEqual([...(await v.voted('u1'))], [T]);
  await v.claim('u1', T, a);
  assert.deepEqual([...(await v.voted('u1'))], [T], '다시 투표하기 전에도 투표한 것으로 남는다');
  await v.mark('u1', T, a, false);
  assert.equal((await v.voted('u1')).size, 0, '투표를 초기화했다');
  state.broken = true;
  assert.deepEqual(await v.claim('u1', T, newRequestId()), { ok: false, id: null });
  assert.deepEqual(await v.find('u1', T), { ok: false, id: null }, '읽지 못한 것과 값이 없는 것은 다르다');
  state.broken = false;
  assert.deepEqual(await v.find('u1', T), found(a));
  now += 200 * 86_400_000;
  await v.claim('u1', U, b);
  assert.deepEqual(await v.find('u1', T), found(null), '지워진 투표의 값은 남기지 않는다');
  mem.set('lc.voters.u3', '{bad');
  assert.deepEqual(await v.find('u3', T), found(null));
  assert.deepEqual(await v.claim('u3', T, a), found(a));
});

test('투표 식별자: 화면이 두 개이거나 처음에 읽지 못해도 저장된 값 하나를 사용한다', async () => {
  const { state, store } = memory();
  const v = createVoters(store);
  const [a, b] = [newRequestId(), newRequestId()];
  const [one, two] = await Promise.all([v.claim('u1', T, a), v.claim('u1', T, b)]);
  assert.deepEqual([one, two], [found(a), found(a)]);
  assert.equal(pickVoter({ id: b }, two, () => assert.fail()).id, a);
  // 읽지 못하는 동안 만든 값으로 저장된 값을 덮어쓰지 않는다
  state.broken = true;
  const unsure = pickVoter(null, await v.find('u1', T), () => b);
  assert.deepEqual(unsure, { id: b, stored: false });
  assert.equal((await v.claim('u1', T, unsure.id)).ok, false);
  state.broken = false;
  assert.deepEqual(pickVoter(unsure, await v.claim('u1', T, unsure.id), () => assert.fail()), { id: a, stored: true });
  assert.equal(await v.mark('u1', T, b, true), false);
  assert.equal((await v.voted('u1')).size, 0);
  assert.deepEqual(pickVoter({ id: b }, found(null), () => assert.fail()), { id: b, stored: false });
});

test('투표 식별자: 보던 투표의 guest 값만 회원으로 한 번 옮기고 회원 값은 바꾸지 않는다', async () => {
  const { state, store } = memory();
  const v = createVoters(store);
  const [a, b, c] = [newRequestId(), newRequestId(), newRequestId()];
  await v.claim('guest', T, a);
  await v.mark('guest', T, a, true);
  await v.claim('guest', U, b);
  state.broken = true;
  assert.equal(await v.move(T, 'u1'), false);
  state.broken = false;
  assert.equal(await v.move(T, 'u1'), true);
  assert.deepEqual([await v.find('u1', T), await v.find('guest', T), await v.find('guest', U), await v.find('u1', U)], [found(a), found(null), found(b), found(null)]);
  assert.deepEqual([...(await v.voted('u1'))], [T]);
  assert.equal(await v.move(T, 'u2'), false, '다음 회원에게 넘기지 않는다');
  // 옮긴 뒤에 끝난 앞 화면의 투표가 guest 값을 다시 만들지 않는다
  assert.equal(await v.mark('guest', T, a, true), false);
  await v.claim('u3', U, c);
  assert.equal(await v.move(U, 'u3'), false);
  assert.deepEqual([await v.find('u3', U), await v.find('guest', U)], [found(c), found(b)]);
});

test('친구 화면에서 보낸 결과: 모르면 공유 창을 열지 않고, 열린 투표만 다시 보낸다', () => {
  assert.equal(afterDirectSend({ kind: 'sent', sent: ['1'], missed: false }), 'sent');
  assert.equal(afterDirectSend({ kind: 'unsure' }), 'unsure');
  assert.equal(afterDirectSend({ kind: 'failed', failure: fail('NOT_DECIDED') }), 'link');
  assert.equal(afterDirectSend({ kind: 'sent', sent: [], missed: true }), 'link');
  const p = { decided: null, closed: false, hidden: false, shareUrl: 'https://x/p/a' };
  assert.equal(canResendVote(p), true);
  for (const x of [{ decided: 0 }, { closed: true }, { hidden: true }, { shareUrl: null }]) assert.equal(canResendVote({ ...p, ...x }), false);
});

test('보내기 상한: 투표를 보낼 때는 투표의 말로 알린다', () => {
  const f = fail('LIMIT_EXCEEDED', '한 약속은 친구 10명까지');
  assert.ok(!/약속/.test(describeSendFailure(f, true).title + describeSendFailure(f, true).message));
  assert.match(describeSendFailure(f, true).message, /투표/);
  assert.equal(describeSendFailure(f, false).message, '한 약속은 친구 10명까지');
  assert.equal(describeSendFailure(fail('TIMEOUT'), true).title, '친구에게 보내지 못했어요');
});

test('공유 창을 닫은 것만 보내지 않은 것으로 본다', async () => {
  assert.equal(await wasShared(async () => ({ action: 'dismissedAction' })), false);
  assert.equal(await wasShared(async () => ({ action: 'sharedAction' })), true);
  assert.equal(await wasShared(async () => { throw new Error('x'); }), false);
});

test('약속 알림 권하기: 거절했거나 켰으면 보이지 않는다', () => {
  const ok = { ios: true, on: false, wanted: false, denied: false };
  const none = parseAlertOffer(null);
  assert.equal(canOfferAlerts(none, ok), true);
  for (const x of [{ ios: false }, { on: true }, { wanted: true }, { denied: true }]) assert.equal(canOfferAlerts(none, { ...ok, ...x }), false);
  assert.equal(canOfferAlerts({ no: true }, ok), false);
  // 앞서 보기만 한 기록은 닫은 것이 아니다
  assert.equal(canOfferAlerts(parseAlertOffer(JSON.stringify({ no: false, received: true })), ok), true);
  assert.deepEqual(parseAlertOffer('{'), none);
});

test('토요일 오후 6시가 지나면 다음 토요일, 상한을 넘으면 그대로', () => {
  assert.equal(defaultPlanDate(new Date('2026-12-05T08:59:00Z')), '2026-12-05');
  assert.equal(defaultPlanDate(new Date('2026-12-05T09:00:00Z')), '2026-12-12');
  assert.equal(defaultPlanDate(new Date('2026-12-05T09:00:00Z'), '2026-12-11'), '2026-12-05');
  assert.equal(defaultPlanDate(new Date('2026-12-05T09:00:00Z'), '2026-12-12'), '2026-12-12');
  assert.equal(defaultPlanDate(new Date('2026-12-06T09:00:00Z'), null), '2026-12-12');
});

const opt = (position: number, votes: number): PollOption => ({ position, votes, place_id: null, place_name: `집${position}`, address: null, category: null, lat: null, lng: null, naver_map_url: '', kakao_map_url: '' });
test('투표 화면의 주 버튼은 하나다', () => {
  const p = (voters: number, votes: number[], over: Partial<OwnerPoll> = {}) => ({ closed: false, decided: null, hidden: false, voters, options: votes.map((v, i) => opt(i, v)), ...over });
  assert.deepEqual(pollActions(p(0, [0, 0])), { send: 'primary', decide: null, top: null, tied: [] });
  assert.deepEqual(pollActions(p(3, [1, 3])), { send: 'secondary', decide: 1, top: 1, tied: [] });
  assert.deepEqual(pollActions(p(2, [2, 2, 0])), { send: 'secondary', decide: null, top: null, tied: [0, 1] });
  assert.deepEqual(pollActions(p(2, [2, 1], { closed: true })), { send: null, decide: 0, top: 0, tied: [] });
  assert.deepEqual(pollActions(p(2, [2, 1], { closed: true, decided: 1 })), { send: null, decide: null, top: null, tied: [] });
  assert.equal(pollActions(p(0, [0], { hidden: true })).send, null);
});
