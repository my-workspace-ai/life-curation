import { test } from 'node:test';
import assert from 'node:assert/strict';
import { friendRowLabel, homeFriendLine, newlyConnected, overlapGain, putJustConnected, takeJustConnected, watchGain, type FriendState } from '../friends.ts';
import { courseOfPoll, decisionMessage, homePollLine, pollInProgress, pollNextStep, pollOfPlace, upcomingDate, type OwnerPoll, type PollOption } from '../polls.ts';

const state = (o: Partial<FriendState> = {}): FriendState => ({ profile: { nickname: '나', paused: false, hiddenUntil: null }, nextBatchAt: null, friends: [], requests: [], waiting: [], invites: [], blocks: [], past: [], ...o });
const wait = { id: 'w1', nickname: '민지', checkCode: '1234' };
const friend = { id: 'p1', nickname: '민지', overlapCount: 0 };
const MAPS = { naver_map_url: 'https://map.naver.com/p/search/a', kakao_map_url: 'https://map.kakao.com/link/search/a' };
const opt = (position: number, o: Partial<PollOption> = {}): PollOption => ({ position, votes: 0, place_id: `id-${position}`, place_name: `집${position}`, address: null, category: null, lat: 37, lng: 127, ...MAPS, ...o });
const NOW = new Date('2026-12-03T03:00:00Z');
const poll = (o: Partial<OwnerPoll> = {}): OwnerPoll => ({ id: 'p', title: 't', shareUrl: 'https://p.example/p/a', region: '성수', date: null, kind: null, createdAt: '2026-12-02T00:00:00Z', closesAt: null, purgeAt: null, closed: false, decided: null, hidden: false, canReopen: false, removed: 0, voters: 0, options: [opt(0), opt(1)], ...o });

test('내가 수락한 초대가 확정된 때만 연결됐다고 알린다', () => {
  assert.deepEqual(newlyConnected(state({ waiting: [wait] }), state({ friends: [friend] })), { id: 'p1', nickname: '민지' });
  // 거절·취소·만료로 사라진 것은 알리지 않는다
  assert.equal(newlyConnected(state({ waiting: [wait] }), state()), null);
  assert.equal(newlyConnected(state({ waiting: [wait] }), state({ waiting: [wait], friends: [friend] })), null);
  // 이미 있던 친구가 이름만 같으면 알리지 않는다
  assert.equal(newlyConnected(state({ waiting: [wait], friends: [friend] }), state({ friends: [friend] })), null);
  // 이름이 다르면 거절된 초대와 내가 확정한 다른 친구일 수 있다
  assert.equal(newlyConnected(state({ waiting: [wait] }), state({ friends: [{ ...friend, nickname: '새이름' }] })), null);
  // 둘 중 누구인지 알 수 없으면 알리지 않는다
  assert.equal(newlyConnected(state({ waiting: [wait] }), state({ friends: [{ ...friend, nickname: 'ㄱ' }, { ...friend, id: 'p2', nickname: 'ㄴ' }] })), null);
});

test('기다리는 동안에는 늘어난 것만 화면에 반영한다', () => {
  assert.equal(watchGain(state({ waiting: [wait] }), state()), false, '거절한 순간이 드러나지 않는다');
  assert.equal(watchGain(state({ invites: [{ id: 'i', expiresAt: null }] }), state({ requests: [{ id: 'i', nickname: '민지' }] })), true);
  assert.equal(watchGain(state({ waiting: [wait] }), state({ friends: [friend] })), true);
  assert.equal(watchGain(state({ requests: [{ id: 'i', nickname: '민지' }] }), state()), false);
  assert.equal(watchGain(state({ friends: [friend] }), state()), false, '해제한 순간이 드러나지 않는다');
});

test('스스로 다시 확인한 겹친 곳은 늘어난 것만 반영한다', () => {
  const place = (placeId: string) => ({ placeId, postId: null, placeName: placeId, address: null, category: null, naverMapUrl: null, kakaoMapUrl: null, visited: false });
  const of = (pending: boolean, ...ids: string[]) => ({ nickname: '민지', alertOn: true, pending, nextBatchAt: null, places: ids.map(place) });
  assert.equal(overlapGain(of(true, 'a'), of(true, 'a', 'b')), true);
  assert.equal(overlapGain(of(true, 'a'), of(false, 'a')), true);
  assert.equal(overlapGain(of(true, 'a'), of(true, 'a')), false);
  assert.equal(overlapGain(of(true, 'a', 'b'), of(false, 'a', 'c')), false, '상대가 뺀 순간이 드러나지 않는다');
});

test('홈의 투표 줄에는 장소 이름이 없다', () => {
  for (const p of [poll(), poll({ voters: 2 }), poll({ closed: true }), poll({ closed: true, decided: 0 })]) assert.ok(!homePollLine(p).includes('집'));
});

test('방금 연결한 안내는 그 친구 화면에서 한 번만', () => {
  putJustConnected('p1');
  assert.equal(takeJustConnected('p1'), true);
  assert.equal(takeJustConnected('p1'), false);
  putJustConnected('p1');
  assert.equal(takeJustConnected('p2'), false);
  assert.equal(takeJustConnected('p1'), false, '다른 친구 화면을 열면 비운다');
});

test('친구 목록과 홈의 문구', () => {
  assert.match(friendRowLabel(0, false), /확인해요/);
  assert.equal(friendRowLabel(3, false), '둘 다 찜한 곳 3곳');
  assert.match(friendRowLabel(3, true), /숨기는 중/);
  const req = { id: 'i', nickname: '민지' };
  assert.match(homeFriendLine(state({ requests: [req], waiting: [wait], friends: [friend] })), /숫자를 입력/);
  assert.match(homeFriendLine(state({ waiting: [wait] })), /숫자를 알려/);
  assert.equal(homeFriendLine(state({ friends: [friend] })), homeFriendLine(state({ friends: [friend, { ...friend, id: 'p2' }] })), '친구 수가 드러나지 않는다');
  assert.match(homeFriendLine(state({ invites: [{ id: 'i', expiresAt: null }] })), /수락하면/);
  for (const s of [null, state(), state({ requests: [req] }), state({ waiting: [wait] }), state({ friends: [friend] }), state({ past: [req] })]) assert.ok(!homeFriendLine(s).includes('민지'), '홈에는 이름이 없다');
  assert.equal(homeFriendLine(state({ past: [req] })), homeFriendLine(null), '끊긴 연결은 홈에 드러나지 않는다');
});

test('투표 상태마다 다음 할 일이 있다', () => {
  assert.match(pollNextStep(poll()) ?? '', /홈에서/);
  assert.match(pollNextStep(poll({ voters: 2 })) ?? '', /여기로 정하기/);
  assert.match(pollNextStep(poll({ closed: true })) ?? '', /갈 곳을 정하면/);
  assert.match(pollNextStep(poll({ closed: true, decided: 0 })) ?? '', /알리고/);
  assert.ok(!pollNextStep(poll({ closed: true, decided: 0, options: [opt(0, { lat: null })] }))?.includes('날'));
  assert.equal(pollNextStep(poll({ hidden: true, closed: true, decided: 0 })), null);
});

test('정한 곳을 알리는 글: 링크를 볼 수 없으면 지도 링크', () => {
  assert.equal(decisionMessage(poll(), opt(0), '2026-12-05', NOW), '시들기 전에, 같이 가요 🌷\n\n우리 여기로 가요.\n집0\n12월 5일 (토)\n\nhttps://p.example/p/a');
  assert.ok(!decisionMessage(poll(), opt(0), null, NOW).includes('월'));
  for (const p of [poll({ hidden: true }), poll({ shareUrl: null })]) assert.ok(decisionMessage(p, opt(0), null, NOW).endsWith(MAPS.kakao_map_url));
});

test('약속 날짜는 한국 날짜로 오늘부터', () => {
  assert.equal(upcomingDate('2026-12-03', NOW), '2026-12-03');
  assert.equal(upcomingDate('2026-12-02', NOW), null);
  assert.equal(upcomingDate('2026-12-03', new Date('2026-12-03T15:30:00Z')), null, '한국은 12월 4일');
  assert.equal(upcomingDate(null, NOW), null);
});

test('이어서 할 일이 있는 투표', () => {
  assert.equal(pollInProgress(poll(), NOW), true);
  assert.equal(pollInProgress(poll({ hidden: true }), NOW), false);
  assert.equal(pollInProgress(poll({ closed: true, date: '2026-12-02' }), NOW), false);
  assert.equal(pollInProgress(poll({ closed: true, decided: 0, date: '2026-12-05' }), NOW), true);
  assert.equal(pollInProgress(poll({ closed: true, decided: 0, createdAt: '2026-11-20T00:00:00Z' }), NOW), false);
  assert.equal(pollInProgress(poll({ closed: true, createdAt: null }), NOW), false);
});

test('장소가 든 투표: 최근 것, 다른 곳으로 정했으면 아니다', () => {
  assert.equal(pollOfPlace([poll({ id: 'x' }), poll({ id: 'y' })], 'id-0', NOW)?.id, 'x');
  assert.equal(pollOfPlace([poll({ closed: true, decided: 1 })], 'id-0', NOW), null);
  assert.equal(pollOfPlace([poll({ closed: true, decided: 0 })], 'id-0', NOW)?.id, 'p');
  assert.equal(pollOfPlace([poll()], 'id-9', NOW), null);
});

test('이 투표에서 만든 코스를 다시 찾는다', () => {
  const row = { id: 'c', title: '성수 약속', course_date: '2026-12-05', created_at: '2026-12-02T01:00:00Z', course_stops: [{ place_name: '집0', address: null }] };
  assert.deepEqual(courseOfPoll([row], poll(), opt(0)), { id: 'c', date: '2026-12-05' });
  for (const bad of [
    { ...row, title: '성수 코스' }, { ...row, created_at: '2026-12-01T00:00:00Z' }, { ...row, course_stops: [] },
    { ...row, course_stops: [{ place_name: '집0', address: '다른 주소' }] }, { ...row, course_stops: [...row.course_stops, { place_name: '집1', address: null }] },
  ]) assert.equal(courseOfPoll([bad], poll(), opt(0)), null);
  assert.equal(courseOfPoll([row], poll({ createdAt: null }), opt(0)), null);
  assert.equal(courseOfPoll(null, poll(), opt(0)), null);
});
