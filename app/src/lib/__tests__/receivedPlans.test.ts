import assert from 'node:assert/strict';
import { test } from 'node:test';

import { courseDateMax, createPollsClient, dateChoices, homePollLine, linkPeriod, planDateOf, pollTitle, toOwnerPoll, type PollsFailure } from '../polls.ts';
import {
  againIfLost, changedPlan, changedPlans, deliverPlan, describePlanFailure, homeChanged, homeReceived, onlyNew, ownPollOf, parseInbox, parsePlanLink, parsePublicPlan, planLine, planToken, planWhen, preselected,
  receivedLine, receivedNotificationRouteOf, seesAllNew, sendOrder, sentLine, shareOfPlace, shareRoute, sharesOfPair, waitingShares,
} from '../receivedPlans.ts';

const T = 'a'.repeat(32);
const U = 'b'.repeat(32);
const NOW = new Date('2026-12-03T03:00:00Z');
const fail = (code: PollsFailure['error']['code'], message = ''): PollsFailure => ({ ok: false, error: { code, message } });

test('링크: token 모양만 받고 공유 글에서 찾는다', () => {
  assert.equal(planToken(T), T);
  assert.equal(planToken([T, U]), T);
  for (const bad of [undefined, '', 'A'.repeat(32), `${T}0`, '../my', 1]) assert.equal(planToken(bad), null);
  assert.equal(parsePlanLink(`같이 가요\nhttps://x.workers.dev/p/${T}\n`), T);
  assert.equal(parsePlanLink(`lifecuration://poll/received?token=${T}`), T);
  assert.equal(parsePlanLink(` ${T.toUpperCase()} `), T);
  assert.equal(parsePlanLink(`https://x.workers.dev/p/${T}0`), null);
  assert.equal(parsePlanLink('안녕'), null);
});

test('알림: 받은 약속 화면만 연다', () => {
  assert.equal(receivedNotificationRouteOf({ url: 'lifecuration://poll/received' }), '/poll/received?open=new');
  assert.equal(receivedNotificationRouteOf({ url: `lifecuration://poll/received?token=${T}` }), `/poll/received?token=${T}`);
  for (const url of ['lifecuration://poll/received/x', 'lifecuration://poll/received?token=1', `lifecuration://poll/received?token=${T}&x=1`, 'https://evil/poll/received', null]) {
    assert.equal(receivedNotificationRouteOf({ url }), null);
  }
  assert.equal(receivedNotificationRouteOf(null), null);
});

test('내 투표의 링크를 알아본다', () => {
  assert.equal(ownPollOf([{ shareUrl: null }, { shareUrl: `https://x/p/${T}` }], T)?.shareUrl, `https://x/p/${T}`);
  assert.equal(ownPollOf([{ shareUrl: `https://x/p/${U}` }], T), null);
});

const option = (position: number, place_name: string) => ({ position, place_name, naver_map_url: 'https://map.naver.com/a', kakao_map_url: 'https://map.kakao.com/a' });
test('공개 약속: 코스가 없으면 정한 곳 하나, 정하기 전에는 장소가 없다', () => {
  const raw = { title: '성수 투표', decided_title: '성수 약속', plan_date: '2026-12-05', closed: true, decided: 1, options: [option(0, '가'), option(1, '나')] };
  const one = parsePublicPlan(raw);
  assert.deepEqual([one?.title, one?.date, one?.decided, one?.stops.map((s) => s.name)], ['성수 약속', '2026-12-05', true, ['나']]);
  const course = parsePublicPlan({ ...raw, course: { transport: 'car', stops: [{ ...option(0, '다'), slot: 'lunch' }, { ...option(0, '라'), slot: 'x', naver_map_url: 'javascript:1' }] } });
  assert.deepEqual([course?.transport, course?.stops.map((s) => [s.name, s.slot])], ['car', [['다', 'lunch']]]);
  assert.equal(parsePublicPlan({ ...raw, closed: false })?.decided, false);
  const { plan_date: _d, ...old } = raw;
  assert.equal(parsePublicPlan(old)?.date, undefined);
  assert.equal(parsePublicPlan({}), null);
});

const share = (over: object = {}) => ({ share_id: 's1', token: T, title: '성수 약속', date: '2026-12-05', place_name: '연무장 곳간', stop_count: 3, changed: false, pair_id: 'p1', nickname: '민지', course_id: null, is_new: true, ...over });
const box = (over: object = {}) => parseInbox({ plans: [], shares: [share()], summary: { new_count: 1, next: share() }, ...over })!;

test('받은 약속: 홈 줄에 친구와 장소 이름이 없다', () => {
  const one = homeReceived(box())[0];
  assert.deepEqual(one, { label: '받은 약속', hint: '받은 약속을 열어요', value: '친구가 약속을 보냈어요.', route: `/poll/received?token=${T}` });
  assert.ok(!/민지|연무장/.test(one!.value));
  assert.equal(homeReceived(box({ summary: { new_count: 2, next: share() } }))[0]?.route, '/poll/received');
  assert.equal(homeReceived(box({ shares: [], summary: { new_count: 0, next: null } }))[0], undefined);
  assert.equal(homeReceived(null)[0], undefined);
});

test('받은 약속: 구버전 서버와 이상한 값', () => {
  assert.equal(parseInbox({}), null);
  assert.equal(parseInbox({ plans: [] })?.shares, null);
  assert.deepEqual(waitingShares(parseInbox({ plans: [] })), []);
  assert.equal(parseInbox({ plans: [{ token: 'x', course_id: 'c' }], shares: [share({ token: '../a' })] })?.plans.length, 0);
});

test('새 약속이 하나뿐이면 바로 열고, 다른 새 약속이 남으면 본 것으로 기록하지 않는다', () => {
  assert.equal(onlyNew(box()), T);
  const two = box({ shares: [share(), share({ share_id: 's2', token: U })] });
  assert.equal(onlyNew(two), null);
  assert.equal(seesAllNew(box(), T), true);
  assert.equal(seesAllNew(two, T), false);
  assert.equal(seesAllNew(box({ shares: [share({ is_new: false })] }), T), false);
});

test('목록 줄과 겹친 곳의 받은 약속', () => {
  assert.equal(receivedLine(box()), '담지 않은 약속 1개');
  const mine = { token: T, course_id: 'c1', title: '성수 약속', date: null, place_name: '가', stop_count: 1, changed: true, replaceable: true };
  assert.equal(receivedLine(box({ shares: [], plans: [mine] })), '바뀐 약속이 있어요');
  assert.equal(planLine({ date: null, placeName: '가', stopCount: 3 }, NOW), '날짜는 아직 정하지 않았어요 · 가 외 2곳');
  assert.equal(shareOfPlace(box(), 'p1', ' 연무장곳간 ', NOW)?.shareId, 's1');
  assert.equal(shareOfPlace(box(), 'p2', '연무장 곳간', NOW), null);
  assert.equal(sharesOfPair(box(), 'p1', new Date('2026-12-06T03:00:00Z')).length, 0);
  assert.equal(shareRoute({ courseId: 'c1', token: T }), '/course/c1');
  assert.equal(changedPlan(box({ plans: [mine] }), 'c1')?.token, T);
  assert.equal(changedPlan(box({ plans: [{ ...mine, replaceable: false }] }), 'c1'), null);
});

test('날짜 줄은 한국 날짜로 오늘, 내일, 지난 약속을 알려 준다', () => {
  assert.match(planWhen('2026-12-03', NOW), /^오늘 · /);
  assert.match(planWhen('2026-12-04', NOW), /^내일 · /);
  assert.match(planWhen('2026-12-02', NOW), /^지난 약속 · /);
  assert.equal(planWhen(null, NOW), '날짜는 아직 정하지 않았어요');
});

const friends = [
  { id: '1', nickname: '가', overlapCount: 0, isNew: false },
  { id: '2', nickname: '나', overlapCount: 2, isNew: false },
  { id: '3', nickname: '다', overlapCount: 0, isNew: false },
  { id: '4', nickname: '라', overlapCount: 0, isNew: true },
];
test('보낼 친구: 새 친구, 겹친 친구, 최근 연결 순서. 한 명이면 미리 고른다', () => {
  assert.deepEqual(sendOrder(friends).map((f) => f.id), ['4', '2', '3', '1']);
  assert.deepEqual(preselected([friends[0]], []), ['1']);
  assert.deepEqual(preselected([friends[0]], ['1']), []);
  assert.deepEqual(preselected(friends, []), []);
  assert.equal(sentLine(friends, ['2', '3']), '나 님, 다 님에게 보냈어요');
  assert.equal(sentLine(friends, ['1', '2', '3', '4']), '가 님 외 3명에게 보냈어요');
  assert.equal(sentLine([], ['2']), '친구에게 보냈어요');
  assert.equal(sentLine(friends, []), null);
});

test('보내기: 응답을 잃으면 한 번 더 보내고, 그래도 모르면 보낸 상태를 확인한다', async () => {
  let n = 0;
  const lostOnce = async () => (++n === 1 ? fail('NETWORK_ERROR') : { ok: true as const, sent: ['1'] });
  assert.deepEqual(await deliverPlan(['1'], lostOnce, async () => null), { kind: 'sent', sent: ['1'], missed: false });
  assert.equal(n, 2);
  const lost = async () => fail('TIMEOUT');
  assert.equal((await deliverPlan(['1'], lost, async () => ['1'])).kind, 'sent');
  assert.equal((await deliverPlan(['1'], lost, async () => [])).kind, 'unsure');
  assert.equal((await deliverPlan(['1'], lost, async () => { throw new Error('x'); })).kind, 'unsure');
  assert.deepEqual(await deliverPlan(['1', '2'], async () => ({ ok: true, sent: ['1'] }), async () => null), { kind: 'sent', sent: ['1'], missed: true });
  let calls = 0;
  const no = await deliverPlan(['1'], async () => { calls += 1; return fail('NOT_DECIDED'); }, async () => null);
  assert.equal(no.kind, 'failed');
  assert.equal(calls, 1);
});

test('담기: 응답을 잃으면 한 번 더 부르고 다른 오류는 그대로 둔다', async () => {
  let n = 0;
  assert.deepEqual(await againIfLost(async () => (++n === 1 ? fail('TIMEOUT') : { ok: true as const })), { ok: true });
  n = 0;
  await againIfLost(async () => { n += 1; return fail('NOT_FOUND'); });
  assert.equal(n, 1);
  assert.equal(describePlanFailure(fail('NOT_FOUND', '닫혔어요'), { title: 'a', message: 'b' }).message, '닫혔어요');
  assert.deepEqual(describePlanFailure(fail('TIMEOUT'), { title: 'a', message: 'b' }), { title: 'a', message: 'b' });
});

test('약속 날짜와 제목: 값이 없는 서버는 전과 같다', () => {
  const raw = { id: 'p', title: '12월 5일 성수', region: '성수', date: '2026-12-05', options: [] };
  const old = toOwnerPoll(raw)!;
  assert.deepEqual([old.planDate, old.sentPairIds, planDateOf(old), pollTitle(old)], [undefined, undefined, '2026-12-05', '12월 5일 성수']);
  const now = toOwnerPoll({ ...raw, decided: 0, closed: true, plan_date: null, plan_date_max: '2027-01-01', decided_title: '성수 약속', sent_pair_ids: ['1', 3] })!;
  assert.deepEqual([now.planDate, now.planDateMax, now.sentPairIds, planDateOf(now), pollTitle(now)], [null, '2027-01-01', ['1'], null, '성수 약속']);
  assert.ok(linkPeriod(old).includes('14일'));
  assert.ok(linkPeriod(now).includes('3일 뒤'));
  assert.match(homePollLine({ closed: true, decided: 0, voters: 1, planDate: '2026-12-05' }, NOW), /약속이에요/);
  assert.ok(dateChoices(null, NOW, '2026-12-04').every((c) => c.value <= '2026-12-04'));
  const linked = [{ ...now, courseId: 'c', planDateMax: '2026-12-20' }, { ...now, courseId: 'c' }, { ...now, courseId: 'x', planDateMax: '2026-12-01' }];
  assert.equal(courseDateMax(linked, 'c'), '2026-12-20', '붙인 투표 가운데 가장 이른 상한');
  assert.deepEqual([courseDateMax([old], 'c'), courseDateMax(linked, 'none')], [null, null]);
});

test('클라이언트: 본문과 응답, view 는 토큰을 보내지 않는다', async () => {
  const seen: Array<{ body: Record<string, unknown>; auth: boolean }> = [];
  const reply: Record<string, object> = {
    send: { ok: true, sent: ['1'] }, unsend: { ok: true }, received: { ok: true, plans: [], shares: [], summary: {} }, receive: { ok: true, courseId: 'c', created: true },
    dismiss: { ok: true }, view: { ok: true, poll: { title: 't', closed: false, decided: null, options: [] } },
  };
  const client = createPollsClient({
    supabaseUrl: 'https://x', anonKey: 'k',
    fetch: async (_u, init) => {
      const body = JSON.parse(String(init.body)) as { action: string };
      seen.push({ body, auth: 'Authorization' in (init.headers as object) });
      return new Response(JSON.stringify(reply[body.action]));
    },
  });
  assert.deepEqual(await client.send('p', ['1'], 'jwt'), { ok: true, sent: ['1'] });
  assert.equal((await client.received(true, 'jwt')).ok, true);
  assert.equal((await client.receive(T, true, 'jwt')).ok, true);
  assert.equal((await client.unsend('p', ['1'], 'jwt')).ok, true);
  assert.equal((await client.dismiss('s', 'jwt')).ok, true);
  assert.equal((await client.view(T)).ok, true);
  assert.deepEqual(seen.slice(0, 5).map((x) => x.body), [
    { action: 'send', pollId: 'p', pairIds: ['1'] }, { action: 'received', seen: true }, { action: 'receive', token: T, replace: true },
    { action: 'unsend', pollId: 'p', pairIds: ['1'] }, { action: 'dismiss', shareId: 's' },
  ]);
  assert.deepEqual([seen[5].auth, seen[4].auth], [false, true]);
  const own = createPollsClient({ supabaseUrl: 'https://x', anonKey: 'k', fetch: async () => new Response(JSON.stringify({ ok: false, error: { code: 'OWN_POLL', message: '', pollId: 'mine' } }), { status: 409 }) });
  const r = await own.receive(T, false, 'jwt');
  assert.equal(r.ok ? null : r.error.pollId, 'mine');
});

test('홈: 새 약속이 없어도 담지 않은 약속이 남아 있으면 알린다', () => {
  const raw = (token: string, over: object = {}) => ({ token, share_id: token, pair_id: '1', nickname: '민지', title: '성수 약속', date: '2026-12-03', place_name: '연무장', stop_count: 1, course_id: null, is_new: false, changed: false, ...over });
  const inbox = (shares: object[], plans: object[] = []) => parseInbox({ plans, shares, summary: { new_count: 0, next: null } })!;
  assert.deepEqual(homeReceived(inbox([raw(T)]), NOW)[0], { label: '받은 약속', hint: '받은 약속을 열어요', value: '아직 담지 않은 약속이 1개 있어요.', route: `/poll/received?token=${T}` });
  assert.deepEqual(homeReceived(inbox([raw(T), raw(U, { date: null })]), NOW)[0], { label: '받은 약속', hint: '받은 약속을 열어요', value: '아직 담지 않은 약속이 2개 있어요.', route: '/poll/received' });
  // 지났거나 담은 약속은 빼고, 한국 날짜로 판단한다
  assert.equal(homeReceived(inbox([raw(T, { date: '2026-12-02' }), raw(U, { course_id: 'c' })]), NOW)[0], undefined);
  assert.equal(homeReceived(inbox([raw(T)]), new Date('2026-12-03T15:30:00Z'))[0], undefined);

  const plan = (token: string, over: object = {}) => ({ token, course_id: `c-${token[0]}`, title: '성수 약속', date: '2026-12-05', place_name: '연무장', stop_count: 1, changed: true, replaceable: true, ...over });
  assert.deepEqual(changedPlans(inbox([], [plan(T), plan(U, { replaceable: false })])).map((p) => p.courseId), ['c-a']);
  assert.equal(homeChanged(inbox([], [plan(T)]), NOW)?.route, `/poll/received?token=${T}`);
  assert.equal(homeChanged(inbox([], [plan(T), plan(U)]), NOW)?.route, '/poll/received');
  assert.equal(homeChanged(inbox([], [plan(T, { changed: false })]), NOW), null);
  // 담은 날짜가 지났어도 보낸 약속의 지금 날짜가 남았으면 알린다
  const late = plan(T, { date: '2026-12-01' });
  assert.equal(homeChanged(inbox([], [late]), NOW), null);
  assert.ok(homeChanged(inbox([raw(T, { date: '2026-12-10', course_id: 'c-a' })], [late]), NOW));
  assert.ok(!/민지|연무장/.test(homeChanged(inbox([], [plan(T)]), NOW)!.value));
});
