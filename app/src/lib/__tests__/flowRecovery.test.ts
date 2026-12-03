import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCourseSaver, SETTLE_MS, type CourseJob, type PollCourse } from '../courseSaver.ts';
import { confirmedFriend, friendRowLabel, hiddenState, homeFriendLine, type FriendState } from '../friends.ts';
import { homePoll, pollDone, pollOfPlace, visitsOf, type OwnerPoll, type PollOption } from '../polls.ts';

/** 서버: 저장은 성공했지만 응답이 오지 않는 경우를 만든다 */
const server = (o: { lose?: boolean } = {}) => {
  const rows: PollCourse[] = [];
  const s = {
    rows, lose: o.lose ?? false, readable: true, user: 'a', saves: 0,
    job: (date: string | null = null): CourseJob => ({
      find: async () => (s.readable ? (rows[0] ?? null) : undefined),
      save: async () => {
        s.saves += 1;
        rows.push({ id: `c${rows.length}`, date });
        return s.lose ? { error: 'retry' } : { id: rows[rows.length - 1].id };
      },
      same: async () => s.user === 'a',
      date,
    }),
  };
  return s;
};

test('저장한 뒤에는 만든 코스를 돌려주고 다시 눌러도 하나뿐이다', async () => {
  const s = server();
  const saver = createCourseSaver();
  assert.deepEqual(await saver.run('k', s.job('2026-12-05')), { kind: 'saved', course: { id: 'c0', date: '2026-12-05' } });
  assert.equal((await saver.run('k', s.job())).kind, 'saved');
  assert.equal(s.saves, 1);
});

test('저장 응답을 잃으면 서버에서 찾아 잇는다', async () => {
  const s = server({ lose: true });
  assert.deepEqual(await createCourseSaver().run('k', s.job()), { kind: 'saved', course: { id: 'c0', date: null } });
  assert.equal(s.saves, 1);
});

test('확인도 실패하면 다음에 눌러도 먼저 확인하고 저장하지 않는다', async () => {
  const s = server({ lose: true });
  const saver = createCourseSaver();
  const job = s.job();
  const lost = { ...job, save: async () => { const r = await job.save(); s.readable = false; return r; } };
  assert.equal((await saver.run('k', lost)).kind, 'unsure');
  assert.equal((await saver.run('k', job)).kind, 'unsure');
  assert.equal(s.saves, 1);
  s.readable = true;
  assert.equal((await saver.run('k', job)).kind, 'saved');
  assert.equal(s.saves, 1);
});

test('아직 처리 중일 수 있는 동안에는 없다고 나와도 다시 저장하지 않는다', async () => {
  let now = 0;
  let saves = 0;
  const saver = createCourseSaver(() => now);
  const job: CourseJob = { find: async () => null, save: async () => ((saves += 1), { error: 'retry' }), same: async () => true, date: null };
  assert.equal((await saver.run('k', job)).kind, 'unsure');
  assert.equal((await saver.run('k', job)).kind, 'unsure');
  assert.equal(saver.checked('k', null), undefined);
  assert.equal(saver.checked('other', null), null);
  assert.equal(saves, 1);
  now = SETTLE_MS;
  assert.equal(saver.checked('k', null), null);
  await saver.run('k', job);
  assert.equal(saves, 2);
});

test('서버가 거절한 것은 저장되지 않은 것으로 안다', async () => {
  const saver = createCourseSaver();
  const job: CourseJob = { find: async () => null, save: async () => ({ error: 'limit' }), same: async () => true, date: null };
  assert.deepEqual(await saver.run('k', job), { kind: 'failed', error: 'limit' });
  assert.equal(saver.checked('k', null), null);
});

test('예외도 저장 여부를 모르는 것으로 본다', async () => {
  const saver = createCourseSaver();
  const boom = async () => { throw new Error('x'); };
  assert.equal((await saver.run('k', { find: boom, save: boom, same: async () => true, date: null })).kind, 'unsure');
  assert.equal((await saver.run('j', { find: async () => null, save: boom, same: async () => true, date: null })).kind, 'unsure');
  assert.equal(saver.checked('j', null), undefined);
});

test('화면을 나갔다 와서 눌러도 진행 중인 저장을 함께 기다린다', async () => {
  let done: (v: { id: string }) => void = () => undefined;
  let saves = 0;
  const saver = createCourseSaver();
  const job: CourseJob = { find: async () => null, save: () => ((saves += 1), new Promise((r) => { done = r; })), same: async () => true, date: null };
  const first = saver.run('a:p', job);
  const second = saver.run('a:p', job);
  assert.ok(saver.pending('a:p'));
  assert.equal(saver.pending('b:p'), null, '다른 회원의 요청과 섞이지 않는다');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(saves, 1);
  done({ id: 'c' });
  assert.deepEqual(await first, await second);
  assert.equal(saves, 1);
  assert.equal(saver.pending('a:p'), null);
});

test('확인하는 동안 계정이 바뀌면 저장하지 않고, 저장 뒤에 바뀌면 알리지 않는다', async () => {
  const s = server();
  s.user = 'b';
  assert.equal((await createCourseSaver().run('k', s.job())).kind, 'stale');
  assert.equal(s.saves, 0);
  s.user = 'a';
  const job = s.job();
  const late = { ...job, save: async () => { const r = await job.save(); s.user = 'b'; return r; } };
  assert.equal((await createCourseSaver().run('k', late)).kind, 'stale');
});

const NOW = new Date('2026-12-03T03:00:00Z');
const UNTIL = '2026-12-06T15:00:00Z';
const state = (o: Partial<FriendState> = {}): FriendState => ({ profile: { nickname: '나', paused: false, hiddenUntil: null }, nextBatchAt: null, friends: [], requests: [], waiting: [], invites: [], blocks: [], past: [], ...o });
const friend = { id: 'p1', nickname: '민지', overlapCount: 0, isNew: false };

test('숨기기를 끈 뒤에도 다시 보이는 날까지는 숨긴 상태로 안내한다', () => {
  const until = { nickname: '나', paused: false, hiddenUntil: UNTIL };
  assert.equal(hiddenState(null, NOW), null);
  assert.equal(hiddenState(state().profile, NOW), null);
  assert.deepEqual(hiddenState({ ...until, paused: true, hiddenUntil: null }, NOW), { until: null });
  assert.deepEqual(hiddenState(until, NOW), { until: '12월 7일 월요일' });
  assert.equal(hiddenState(until, new Date(UNTIL)), null, '그날부터는 보인다');
  assert.equal(hiddenState({ ...until, hiddenUntil: 'x' }, NOW), null);
  assert.equal(friendRowLabel(0, until, NOW), '12월 7일 월요일부터 다시 보여요');
  assert.match(homeFriendLine(state({ friends: [friend], profile: until }), NOW), /12월 7일 월요일부터 다시 보여요/);
  assert.match(homeFriendLine(state({ friends: [friend], profile: { ...until, paused: true } }), NOW), /숨기는 중/);
  // 상대가 숨긴 것은 내 값에 없으므로 0곳과 같은 문구다
  assert.match(friendRowLabel(0, state().profile, NOW), /확인해요/);
});

test('숫자 확인의 응답을 잃어도 실제로 연결됐으면 찾는다', () => {
  const req = { id: 'i', nickname: '민지' };
  const before = state({ requests: [req] });
  assert.deepEqual(confirmedFriend(before, state({ friends: [friend] }), 'i'), { id: 'p1', nickname: '민지' });
  assert.equal(confirmedFriend(before, state({ requests: [req], friends: [friend] }), 'i'), null, '아직 확인하지 않았다');
  assert.equal(confirmedFriend(before, state(), 'i'), null, '끝난 초대를 연결로 알리지 않는다');
  assert.equal(confirmedFriend({ ...before, friends: [friend] }, state({ friends: [friend] }), 'i'), null, '전부터 있던 친구');
  assert.equal(confirmedFriend(before, state({ friends: [{ ...friend, nickname: '하나' }] }), 'i'), null);
  assert.equal(confirmedFriend(before, state({ friends: [friend, { ...friend, id: 'p2' }] }), 'i'), null, '누구인지 알 수 없다');
  assert.equal(confirmedFriend({ ...before, waiting: [{ id: 'w', nickname: '민지', checkCode: '1' }] }, state({ friends: [friend] }), 'i'), null, '같은 이름의 다른 초대가 확정됐을 수 있다');
});

const MAPS = { naver_map_url: 'https://map.naver.com/p/search/a', kakao_map_url: 'https://map.kakao.com/link/search/a' };
const opt = (position: number, o: Partial<PollOption> = {}): PollOption => ({ position, votes: 0, place_id: `id-${position}`, place_name: `집${position}`, address: null, category: null, lat: 37, lng: 127, ...MAPS, ...o });
const poll = (o: Partial<OwnerPoll> = {}): OwnerPoll => ({ id: 'p', title: 't', shareUrl: null, region: '성수', date: null, kind: null, createdAt: '2026-12-02T00:00:00Z', closesAt: null, purgeAt: null, closed: true, decided: 0, hidden: false, canReopen: false, removed: 0, voters: 0, options: [opt(0), opt(1)], ...o });

test('투표를 만든 뒤에 다녀온 약속은 끝난 것으로 본다', () => {
  const seen = (at: string | null, id = 'id-0') => visitsOf([{ id, visited_at: at }]);
  assert.equal(pollDone(poll(), seen('2026-12-03T00:00:00Z')), true);
  assert.equal(pollDone(poll(), seen('2026-12-01T00:00:00Z')), false, '전에 다녀온 곳을 다시 가기로 했다');
  assert.equal(pollDone(poll(), seen(null)), false);
  assert.equal(pollDone(poll({ decided: null }), seen('2026-12-03T00:00:00Z')), false);
  assert.equal(pollDone(poll(), seen('2026-12-03T00:00:00Z', 'id-1')), false);
  assert.equal(pollDone(poll({ options: [opt(0, { place_id: null })] }), seen('2026-12-03T00:00:00Z')), false);
  assert.equal(pollDone(poll({ createdAt: null }), seen('2026-12-03T00:00:00Z')), false);
  assert.equal(visitsOf(null).size, 0);
});

test('다녀온 약속은 홈과 겹친 곳에 남지 않는다', () => {
  const seen = visitsOf([{ id: 'id-0', visited_at: '2026-12-03T00:00:00Z' }]);
  const open = poll({ id: 'q', closed: false, decided: null });
  assert.equal(homePoll([poll(), open], seen, NOW)?.id, 'q');
  assert.equal(homePoll([poll()], seen, NOW), null);
  assert.equal(homePoll([poll()], visitsOf([]), NOW)?.id, 'p');
  assert.equal(pollOfPlace([poll()], 'id-0', seen, NOW), null);
  assert.equal(pollOfPlace([poll(), open], 'id-0', seen, NOW)?.id, 'q');
});
