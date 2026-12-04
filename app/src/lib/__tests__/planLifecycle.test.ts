import assert from 'node:assert/strict';
import test from 'node:test';

import { makePlan, planRoute, planUnsupported, pollRoute, uuidParam } from '../directPlan.ts';
import { endedCourses, parseLinks, planLinks } from '../planLinks.ts';
import { buildPlanReminders, planTimes } from '../planReminder.ts';
import { changeLine, hourChoices, isPlanTime, minuteChoices, pickHour, pickMinute, slotAt, slotFits, timedStops, whenLabel } from '../planTime.ts';
import {
  canCancel, cancelledOption, loosePlans, planName, withoutPlanned, type Candidate, changedMessage, createPollsClient, dateChoices, decisionMessage, knowsPlans, planEndsNote, planOfCourse, pollActions, pollInProgress, pollNextStep, pollStatus, toOwnerPoll,
  type OwnerPoll, type PollsFailure,
} from '../polls.ts';
import { toPostPhotos } from '../postPhotos.ts';
import { cancelledBy, cancelledCourseIds, cancelledLine, homeCancelled, parseInbox, parsePublicPlan, planChangeLine, planLine, planWhen, preselected, receivedLine, receivedTimes } from '../receivedPlans.ts';

const NOW = new Date('2026-12-04T03:00:00Z');
const ID = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'a'.repeat(32);
const MAPS = { naver_map_url: 'https://map.naver.com/a', kakao_map_url: 'https://map.kakao.com/a' };
const raw = (over: object = {}) => ({
  id: ID, title: '성동구 약속', share_url: `https://x.dev/p/${TOKEN}`, region: '성동구', date: null, kind: null, created_at: '2026-12-01T00:00:00Z', closes_at: null, purge_at: null, closed: true, decided: 0, hidden: false, can_reopen: false, removed: 0, voters: 0,
  options: [{ position: 0, place_id: 'p', place_name: '로우키 성수', address: '서울 성동구', category: '카페', lat: 1, lng: 2, votes: 0, ...MAPS }],
  decided_title: '성동구 약속', plan_date: '2026-12-05', plan_date_max: '2027-03-01', course_id: null, sent_pair_ids: [], vote_pair_ids: [], plan_time: '18:30', direct: true, cancelled_at: null, cancelled_position: null, ...over,
});
const poll = (over: object = {}): OwnerPoll => toOwnerPoll(raw(over)) as OwnerPoll;
const without = (key: string) => {
  const r: Record<string, unknown> = raw();
  delete r[key];
  return toOwnerPoll(r) as OwnerPoll;
};

test('시간은 5분 단위만 받고 시와 분을 따로 고른다', () => {
  assert.equal(isPlanTime('23:55'), true);
  for (const v of ['24:00', '18:32', '9:00', null]) assert.equal(isPlanTime(v), false);
  assert.equal(pickHour(null, '18'), '18:00');
  assert.equal(pickHour('18:30', '19'), '19:30');
  assert.equal(pickMinute('18:00', '30'), '18:30');
  assert.deepEqual(minuteChoices('18:30').map((m) => m.label), ['정각', '30분']);
  assert.deepEqual(minuteChoices('18:15').map((m) => m.value), ['00', '15', '30']);
  assert.equal(hourChoices('07:00')[0].value, '07');
});

test('날짜가 없으면 시간을 적지 않고, 앞의 값을 알 때만 바뀐 날짜를 적는다', () => {
  assert.equal(whenLabel('2026-12-05', '18:30', NOW), '12월 5일 (토) 18:30');
  assert.equal(whenLabel(null, '18:30', NOW), null);
  assert.equal(changeLine({ date: '2026-12-05' }, { date: '2026-12-12' }, NOW), '12월 5일 (토) → 12월 12일 (토)');
  assert.equal(changeLine({ date: '2026-12-05', time: null }, { date: '2026-12-05', time: '18:30' }, NOW), '12월 5일 (토) → 12월 5일 (토) 18:30');
  assert.equal(changeLine({ date: '2026-12-05' }, { date: null }, NOW), '12월 5일 (토) → 날짜 미정');
  assert.equal(changeLine({}, { date: '2026-12-12' }, NOW), null);
  assert.equal(changeLine({ date: '2026-12-05' }, { date: '2026-12-05' }, NOW), null);
});

test('새 기능은 plan_time 이 응답에 있을 때만 보여 준다', () => {
  assert.equal(knowsPlans([]), null);
  assert.equal(knowsPlans([without('plan_time')]), false);
  assert.equal(knowsPlans([poll({ plan_time: null })]), true);
  assert.equal(canCancel(without('plan_time'), NOW), false);
  assert.equal(canCancel(poll(), NOW), true);
  assert.equal(canCancel(poll({ plan_date: null }), NOW), true);
  assert.equal(canCancel(poll({ plan_date: '2026-12-03' }), NOW), false);
  assert.equal(canCancel(poll({ decided: null }), NOW), false);
});

test('취소한 약속은 다시 정하거나 이어서 할 일이 없다', () => {
  const p = poll({ decided: null, cancelled_at: '2026-12-04T00:00:00Z', cancelled_position: 0, voters: 1, options: [{ ...raw().options[0], votes: 1 }] });
  assert.equal(pollStatus(p), '취소한 약속이에요');
  assert.deepEqual(pollActions(p), { send: null, decide: null, top: null, tied: [] });
  assert.equal(pollNextStep(p), null);
  assert.equal(pollInProgress(p, NOW), false);
  assert.equal(cancelledOption(p)?.place_name, '로우키 성수');
  assert.deepEqual(buildPlanReminders([], [p], new Map(), NOW), []);
});

test('알리는 글에 시간을 적고 바뀐 약속은 바뀌었다고 적는다', () => {
  const p = poll();
  assert.match(decisionMessage(p, p.options[0], '2026-12-05', NOW), /12월 5일 \(토\) 18:30/);
  // 저장한 날짜와 다른 날에는 시간을 붙이지 않는다
  assert.doesNotMatch(decisionMessage(p, p.options[0], '2026-12-06', NOW), /18:30/);
  assert.equal(changedMessage(p, p.options[0], { date: '2026-12-05', time: null }, { date: '2026-12-12', time: null }, NOW), `성동구 약속이 바뀌었어요.\n\n로우키 성수\n12월 5일 (토) → 12월 12일 (토)\n\n${p.shareUrl}`);
  assert.match(changedMessage(p, p.options[0], { date: '2026-12-05' }, { date: '2026-12-05' }, NOW), /로우키 성수\n12월 5일 \(토\)\n/);
});

test('날짜는 미리 고르지 않고 토요일을 제안만 한다', () => {
  assert.equal(dateChoices(null, NOW).some((c) => c.value === '2026-12-05'), true);
  const late = new Date('2026-12-05T10:00:00Z');
  assert.equal(dateChoices(null, late).some((c) => c.value === '2026-12-12'), false);
  assert.equal(dateChoices(null, late, null, true).some((c) => c.value === '2026-12-12'), true);
});

test('약속 알림에 시간을 적고 이른 약속은 한 시간 전에 알린다', () => {
  const at = (t: string | null) => buildPlanReminders([], [poll({ plan_time: t })], new Map(), NOW, new Set(), planTimes([], [poll({ plan_time: t })])).map((r) => [r.at.toISOString(), r.body]);
  assert.deepEqual(at('18:30').slice(0, 2), [['2026-12-04T09:30:00.000Z', '내일 18:30에 약속이 있어요. 시들기 전에, 같이 가요.'], ['2026-12-05T01:00:00.000Z', '오늘 18:30에 약속이 있어요.']]);
  assert.equal(at('10:00')[1][0], '2026-12-05T00:00:00.000Z');
  assert.equal(at('06:00')[1][1], '어제 약속, 다녀왔나요?');
  assert.equal(at(null)[1][1], '오늘 약속이 있어요.');
});

test('코스의 날짜를 따로 바꿨으면 투표의 시간을 쓰지 않는다', () => {
  const p = poll({ course_id: 'c' });
  const c = (date: string) => [{ id: 'c', date, status: 'planned' as const }];
  assert.equal(planTimes(c('2026-12-05'), [p]).get('c'), '18:30');
  assert.equal(planTimes(c('2026-12-06'), [p]).get('c'), undefined);
});

const inboxRaw = {
  plans: [
    { course_id: 'c1', token: TOKEN, title: '성동구 약속', date: '2026-12-05', time: '18:30', status: 'planned', place_name: '로우키 성수', stop_count: 1, link: 'open', changed: true, replaceable: true, saved_date: '2026-12-05', saved_time: null, link_date: '2026-12-12', link_time: null, pair_id: 'f', nickname: '하린' },
    { course_id: 'c2', token: 'b'.repeat(32), title: '중구 약속', date: '2026-12-06', time: null, status: 'planned', place_name: '국밥', stop_count: 1, link: 'cancelled', changed: false, replaceable: false, saved_date: '2026-12-06', saved_time: null, link_date: null, link_time: null, pair_id: null, nickname: null },
  ],
  shares: [], votes: [],
  cancelled: [{ cancel_id: 'x', pair_id: 'f', nickname: '하린', title: '중구 약속', place_name: '국밥', date: '2026-12-06', time: '12:00', course_id: 'c2', is_new: true }],
};

test('받은 약속의 시간, 보낸 친구, 취소, 바뀐 날짜를 읽는다', () => {
  const box = parseInbox(inboxRaw)!;
  assert.deepEqual([...cancelledCourseIds(box)], ['c2']);
  assert.equal(receivedTimes(box).get('c1'), '18:30');
  assert.equal(box.plans[0].nickname, '하린');
  assert.equal(planChangeLine(box.plans[0], NOW), '12월 5일 (토) → 12월 12일 (토)');
  assert.equal(planLine(box.plans[0], NOW), '12월 5일 (토) 18:30 · 로우키 성수');
  assert.equal(planWhen('2026-12-05', NOW, '18:30'), '내일 · 12월 5일 (토) 18:30');
  assert.equal(cancelledLine(box.cancelled[0], NOW), '12월 6일 (일) 12:00 · 국밥');
  assert.deepEqual([cancelledBy('하린'), cancelledBy(null)], ['하린 님이 취소했어요', '보낸 사람이 취소했어요']);
  assert.equal(receivedLine(box, NOW), '취소된 약속이 있어요');
  assert.equal(homeCancelled(box, NOW)?.value, '12월 6일 (일) 12:00 · 국밥 · 하린 님이 취소했어요');
  assert.equal(homeCancelled(parseInbox({ ...inboxRaw, cancelled: [{ ...inboxRaw.cancelled[0], is_new: false }] }), NOW), null);
});

test('구버전 서버의 받은 약속은 취소와 시간 없이 읽는다', () => {
  const box = parseInbox({ plans: [{ course_id: 'c1', token: TOKEN, title: 't', date: '2026-12-05', place_name: 'a', stop_count: 1, changed: true, replaceable: true, link: 'open' }] })!;
  assert.deepEqual(box.cancelled, []);
  assert.equal(planChangeLine(box.plans[0], NOW), null);
  assert.equal(box.plans[0].cancelled, false);
});

test('취소된 링크에는 장소와 날짜가 없다', () => {
  const p = parsePublicPlan({ title: '취소된 약속이에요', cancelled: true, closed: true, decided: null, options: [], course: null, date: null, plan_date: null, plan_time: null, my_votes: [], removed: 0, voters: null, closes_at: null, decided_title: null })!;
  assert.equal(p.cancelled, true);
  assert.equal(p.decided, false);
  assert.equal(parsePublicPlan({ title: 't', closed: true })?.cancelled, false);
});

test('시작한 친구를 먼저 고르고 투표를 받은 친구도 함께 고른다', () => {
  const f = (id: string) => ({ id, nickname: id, overlapCount: 0, isNew: false });
  assert.deepEqual(preselected([f('a'), f('b')], [], [], 'b'), ['b']);
  assert.deepEqual(preselected([f('a'), f('b'), f('c')], [], ['a', 'b'], 'b'), ['b', 'a']);
  assert.deepEqual(preselected([f('a'), f('b')], ['b'], [], 'b'), []);
  assert.deepEqual(preselected([f('a')], [], [], 'zz'), ['a']);
});

test('경로와 요청 본문', async () => {
  assert.equal(planRoute({ placeId: ID }, ID), `/poll/plan?place=${ID}&with=${ID}`);
  assert.equal(planRoute({ courseId: ID }), `/poll/plan?course=${ID}`);
  assert.equal(pollRoute(ID, ID), `/poll/${ID}?with=${ID}`);
  assert.equal(uuidParam('x'), null);
  const sent: unknown[] = [];
  const client = createPollsClient({ supabaseUrl: 'https://s', anonKey: 'k', fetch: async (_u, init) => (sent.push(JSON.parse(init.body as string)), new Response(JSON.stringify({ ok: true, poll: raw() }))) });
  await client.plan({ placeId: 'p' }, { date: null, time: '18:30' }, ['p'], 'r', 't');
  await client.date(ID, '2026-12-05', 't');
  await client.date(ID, '2026-12-05', 't', null);
  await client.cancel(ID, 't');
  assert.deepEqual(sent, [
    { action: 'plan', requestId: 'r', placeId: 'p', date: null, time: null, confirmedPlaceIds: ['p'] },
    { action: 'date', pollId: ID, date: '2026-12-05' },
    { action: 'date', pollId: ID, date: '2026-12-05', time: null },
    { action: 'cancel', pollId: ID },
  ]);
});

const fail = (code: PollsFailure['error']['code'], over: object = {}): PollsFailure => ({ ok: false, error: { code, message: '', ...over } });
const deps = (results: Array<{ ok: true; poll: OwnerPoll } | PollsFailure>, over: object = {}) => {
  const seen: Array<readonly string[]> = [];
  let dated = 0;
  return {
    seen, dated: () => dated,
    run: () => makePlan({ when: { date: '2026-12-05', time: '18:30' }, followsCourse: false, confirmed: [], plan: async (ids) => (seen.push(ids), results[Math.min(seen.length, results.length) - 1]), ask: async () => ['m'], setWhen: async () => (dated++, { ok: true as const, poll: poll() }), ...over }),
  };
};

test('바로 약속: 응답을 잃으면 한 번 더 보내고 날짜가 다르면 맞춘다', async () => {
  const a = deps([fail('TIMEOUT'), { ok: true, poll: poll() }]);
  assert.equal((await a.run()).kind, 'made');
  assert.deepEqual([a.seen.length, a.dated()], [2, 0]);
  const b = deps([{ ok: true, poll: poll({ plan_date: '2026-12-06' }) }]);
  assert.equal((await b.run()).kind, 'made');
  assert.equal(b.dated(), 1);
  const c = deps([{ ok: true, poll: poll() }], { when: { date: null, time: null }, followsCourse: true });
  await c.run();
  assert.equal(c.dated(), 0);
  assert.equal((await deps([fail('NETWORK_ERROR')]).run()).kind, 'lost');
});

test('바로 약속: 공개 확인, 이미 있는 약속, 구버전 서버', async () => {
  const a = deps([fail('CONFIRM_REQUIRED'), { ok: true, poll: poll() }]);
  assert.equal((await a.run()).kind, 'made');
  assert.deepEqual(a.seen, [[], ['m']]);
  assert.equal((await deps([fail('CONFIRM_REQUIRED')], { ask: async () => null }).run()).kind, 'declined');
  assert.deepEqual(await deps([fail('OWN_POLL', { pollId: ID })]).run(), { kind: 'own', pollId: ID });
  assert.equal((await deps([fail('CONFIG_MISSING')]).run()).kind, 'unsupported');
  assert.equal(planUnsupported(fail('BAD_REQUEST', { message: '알 수 없는 action입니다' })), true);
  assert.equal((await deps([fail('BAD_REQUEST', { message: '지난 날짜예요' })]).run()).kind, 'failed');
});

test('코스를 만든 약속을 찾고 취소한 약속은 찾지 않는다', () => {
  const c = { id: 'c', title: '성동구 약속', stops: [{ place_name: '로우키 성수', address: '서울 성동구' }] };
  assert.equal(planOfCourse([{ ...poll(), courseId: undefined }], c)?.id, ID);
  assert.equal(planOfCourse([{ ...poll(), courseId: null }], c), null, '서버가 붙인 코스가 없다고 알려 주면 짐작하지 않는다');
  assert.equal(planOfCourse([poll({ decided: null, cancelled_at: 'x' })], c), null);
  assert.equal(planOfCourse([poll({ course_id: 'c' })], { ...c, title: '다른 제목' })?.id, ID);
});

test('약속에 쓴 장소를 고치기 전에 알릴 말', () => {
  assert.match(planEndsNote([poll()], ['p'], NOW) ?? '', /약속도 끝나고/);
  assert.equal(planEndsNote([poll()], ['q'], NOW), null);
  assert.equal(planEndsNote([poll({ plan_date: '2026-12-01' })], ['p'], NOW), null);
});

test('게시물 사진', () => {
  assert.deepEqual([...toPostPhotos([{ id: 'a', thumbnail_path: 'u/a.jpg', thumbnail_source_url: null }, { id: 'b', thumbnail_path: null, thumbnail_source_url: 'http://x' }], 'https://s')], [['a', 'https://s/storage/v1/object/public/thumbnails/u/a.jpg']]);
});

test('약속 시간에 갈 수 없는 칸은 짜지 않고 한 곳뿐인 약속의 식사 이름을 시간에 맞춘다', () => {
  assert.deepEqual((['lunch', 'cafe', 'sight', 'dinner'] as const).map((s) => slotFits(s, '19:30')), [false, false, false, true]);
  assert.deepEqual((['lunch', 'cafe', 'sight', 'dinner'] as const).map((s) => slotFits(s, '15:00')), [false, true, true, true]);
  assert.equal(slotFits('lunch', null), true);
  assert.equal(slotAt('lunch', '19:30'), 'dinner');
  assert.equal(slotAt('dinner', '12:00'), 'lunch');
  assert.equal(slotAt('cafe', '19:30'), 'cafe');
  const one = [{ slot: 'lunch' as const }];
  assert.equal(timedStops(one, '19:30')[0].slot, 'dinner');
  assert.equal(timedStops(one, null), one);
  const two = [{ slot: 'lunch' as const }, { slot: 'cafe' as const }];
  assert.equal(timedStops(two, '19:30'), two);
});

test('신고로 숨긴 약속은 취소할 수 없다', () => {
  assert.equal(canCancel(poll(), NOW), true);
  assert.equal(canCancel(poll({ hidden: true }), NOW), false);
});

test('정한 약속은 장소 이름으로 부르고, 코스가 없는 다가오는 약속만 코스 탭에 더한다', () => {
  assert.equal(planName(poll()), '로우키 성수');
  assert.equal(planName(poll({ course_id: ID })), '로우키 성수 코스');
  const none = new Map<string, string>();
  const later = poll({ id: '22222222-2222-4222-8222-222222222222', plan_date: '2026-12-09' });
  assert.deepEqual(loosePlans([later, poll()], none, [], NOW).map((p) => p.planDate), ['2026-12-05', '2026-12-09']);
  assert.deepEqual(loosePlans([poll({ decided: null }), poll({ course_id: ID }), poll({ cancelled_at: '2026-12-04T00:00:00Z' }), poll({ plan_date: '2026-12-01' })], none, [], NOW), []);
});

test('이미 약속한 곳은 추천하지 않고 남은 후보로 채운다', () => {
  const c = (place_name: string, place_id: string | null = null) => ({ place_id, place_name, address: null, category: null, lat: 1, lng: 2, ...MAPS, source: 'saved', manual: false, sig: null }) as unknown as Candidate;
  const picks = { picked: [c('로우키 성수', 'p'), c('나', 'n')], spares: [c('다', 'd')] };
  const r = withoutPlanned(picks, [poll()], [], NOW);
  assert.deepEqual([r.picked.map((x) => x.place_name), r.spares.length], [['나', '다'], 0]);
  assert.equal(withoutPlanned(picks, [poll()], [c('로우키 성수', 'p')], NOW).picked.length, 2);
  assert.equal(withoutPlanned(picks, [poll({ cancelled_at: '2026-12-04T00:00:00Z' })], [], NOW).picked[0].place_name, '로우키 성수');
});

test('사라진 약속의 코스 날짜만 비운다', () => {
  const linked = poll({ course_id: 'c' });
  const links = planLinks([linked, poll({ course_id: 'h', hidden: true }), poll()]);
  assert.deepEqual(links, [{ pollId: ID, courseId: 'c', date: '2026-12-05' }]);
  assert.deepEqual(parseLinks(JSON.stringify([...links, { pollId: 1 }])), links);
  assert.deepEqual(parseLinks('x'), []);
  const course = (o: object = {}) => [{ id: 'c', date: '2026-12-05', status: 'planned' as const, ...o }];
  assert.deepEqual(endedCourses(links, [], course(), NOW), ['c']);
  assert.deepEqual(endedCourses(links, [poll({ decided: null })], course(), NOW), ['c'], '정한 곳을 지워 다시 투표로 돌아간 약속');
  assert.deepEqual(endedCourses(links, [linked], course(), NOW), []);
  assert.deepEqual(endedCourses(links, [poll()], course(), NOW), [], '공유만 멈췄다');
  assert.deepEqual(endedCourses(links, [poll({ id: '22222222-2222-4222-8222-222222222222', course_id: 'c' })], course(), NOW), [], '다른 약속에 붙였다');
  assert.deepEqual(endedCourses(links, [], course({ date: '2026-12-06' }), NOW), [], '날짜를 바꿨다');
  assert.deepEqual(endedCourses(links, [], course({ status: 'done' }), NOW), []);
  assert.deepEqual(endedCourses(links, [], course(), new Date('2026-12-09T03:00:00Z')), [], '지난 약속');
});
