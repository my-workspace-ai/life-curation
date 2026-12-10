import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canPlanCourse,
  filterNarrows,
  friendsInProgress,
  HOME_INTRO,
  inboxHasItems,
  ONBOARDING_INTRO,
  ONBOARDING_INVITE,
  TOGETHER_LOGIN_BODY,
  TOGETHER_STARTER,
  togetherView,
  type TogetherInput,
} from '../firstDay.ts';
import type { FriendState } from '../friends.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';
import type { Inbox } from '../receivedPlans.ts';

const NOW = new Date('2026-12-09T03:00:00Z');
const place = (id: string, name: string, address: string | null, extra: Partial<SavedPlace> = {}): SavedPlace => ({
  id, origin: 'ai', updatedAt: null, place_name: name, address, category: '한식', recommended_menu: [], mood: null,
  naver_map_url: null, kakao_map_url: null, lat: 37.5, lng: 127, ...extra,
});
const post = (id: string, places: SavedPlace[]): SavedPost => ({
  id, platform: 'youtube', sourceUrl: null, caption: '', thumbnailPath: null, thumbnailUrl: null, createdAt: null, places,
});

test('canPlanCourse: 좌표·동네가 있는 안 간 곳이 한 곳이라도 있으면 코스를 짤 수 있다 (/course/new 와 같은 기준)', () => {
  assert.equal(canPlanCourse([], NOW), false);
  assert.equal(canPlanCourse([post('a', [])], NOW), false);
  assert.equal(canPlanCourse([post('a', [place('1', '국밥', '서울 성동구 성수동 1')])], NOW), true);
});

test('canPlanCourse: 좌표 없는 곳, 동네를 모르는 곳, 다녀온 곳, 끝난 곳만 있으면 짤 수 없다', () => {
  const posts = [
    post('a', [
      place('1', '좌표없음', '서울 성동구 1', { lat: null, lng: null }),
      place('2', '주소없음', null),
      place('3', '다녀옴', '서울 성동구 3', { visitedAt: '2026-12-01T00:00:00Z' }),
      place('4', '끝난 팝업', '서울 성동구 4', { endsOn: '2026-12-01' }),
    ]),
  ];
  assert.equal(canPlanCourse(posts, NOW), false);
});

const friendState = (patch: Partial<FriendState> = {}): FriendState => ({
  profile: null, nextBatchAt: null, friends: [], requests: [], waiting: [], invites: [], blocks: [], past: [], ...patch,
});

test('friendsInProgress: 친구·확인 대기·수락 대기·보낸 초대 중 하나라도 있으면 진행 중', () => {
  assert.equal(friendsInProgress(null), false);
  assert.equal(friendsInProgress(friendState()), false);
  assert.equal(friendsInProgress(friendState({ blocks: [{ id: 'b', nickname: '차단' }], past: [{ id: 'p', nickname: '지난' }] })), false);
  assert.equal(friendsInProgress(friendState({ friends: [{ id: 'f', nickname: '민지', overlapCount: 0, isNew: false }] })), true);
  assert.equal(friendsInProgress(friendState({ requests: [{ id: 'r', nickname: '민지' }] })), true);
  assert.equal(friendsInProgress(friendState({ waiting: [{ id: 'w', nickname: '민지', checkCode: '12' }] })), true);
  assert.equal(friendsInProgress(friendState({ invites: [{ id: 'i', expiresAt: null, direct: true }] })), true);
});

const inbox = (patch: Partial<Inbox> = {}): Inbox => ({ plans: [], shares: [], votes: [], newCount: 0, next: null, cancelled: [], ...patch });

test('inboxHasItems: 받은 약속·담기 기다리는 약속·투표 요청이 있을 때만', () => {
  assert.equal(inboxHasItems(null), false);
  assert.equal(inboxHasItems(inbox()), false);
  assert.equal(inboxHasItems(inbox({ shares: null, votes: null })), false);
  assert.equal(inboxHasItems(inbox({ plans: [{} as Inbox['plans'][number]] })), true);
  assert.equal(inboxHasItems(inbox({ shares: [{} as NonNullable<Inbox['shares']>[number]] })), true);
  assert.equal(inboxHasItems(inbox({ votes: [{} as NonNullable<Inbox['votes']>[number]] })), true);
});

const input = (patch: Partial<TogetherInput> = {}): TogetherInput => ({
  canPlan: false, pollsReady: true, friends: false, ownPolls: 0, received: false, pollDraft: false, ...patch,
});

test('togetherView: 코스를 짤 수 없고 진행 중인 일이 없으면 안내 한 장만', () => {
  assert.deepEqual(togetherView(input()), { starter: true, pollLink: false, friendRow: false, pollRow: false, emptyNote: false, explore: false });
});

test('togetherView: 코스를 짤 수 있거나 아직 모르면 전과 같다', () => {
  const full = { starter: false, pollLink: true, friendRow: true, pollRow: true, emptyNote: true, explore: true };
  assert.deepEqual(togetherView(input({ canPlan: true })), full);
  assert.deepEqual(togetherView(input({ canPlan: null })), full);
  assert.deepEqual(togetherView(input({ canPlan: true, pollsReady: false })), { ...full, pollLink: false, pollRow: false });
});

test('togetherView: 짤 수 없어도 진행 중인 일의 줄은 남긴다', () => {
  assert.equal(togetherView(input({ friends: true })).friendRow, true);
  assert.equal(togetherView(input({ ownPolls: 1 })).pollRow, true);
  assert.equal(togetherView(input({ received: true })).pollRow, true);
  assert.equal(togetherView(input({ pollDraft: true })).pollLink, true);
  const v = togetherView(input({ friends: true, ownPolls: 2, received: true, pollDraft: true }));
  assert.equal(v.starter, true);
  assert.equal(v.explore, false);
});

test('togetherView: 투표 서버가 준비되지 않았으면 투표 줄과 링크는 진행 중이어도 숨긴다', () => {
  const v = togetherView(input({ pollsReady: false, ownPolls: 1, received: true, pollDraft: true }));
  assert.equal(v.pollRow, false);
  assert.equal(v.pollLink, false);
});

test('filterNarrows: 칩을 골랐을 때 목록이 좁혀질 때만 필터 버튼', () => {
  // 장소 1곳: 안 간 곳 1, 가 본 곳 0, 카테고리 1, 동네 1
  assert.equal(filterNarrows([[], [{ count: 1 }, { count: 0 }], [{ count: 1 }], [{ count: 1 }]], 1, false), false);
  // 3곳이 모두 같은 카테고리·동네·안 간 곳
  assert.equal(filterNarrows([[], [{ count: 3 }, { count: 0 }], [{ count: 3 }], [{ count: 3 }]], 3, false), false);
  // 카테고리가 둘로 나뉜다
  assert.equal(filterNarrows([[], [{ count: 3 }, { count: 0 }], [{ count: 2 }, { count: 1 }], [{ count: 3 }]], 3, false), true);
  // 곧 잊힐 곳이 일부
  assert.equal(filterNarrows([[{ count: 1 }], [{ count: 3 }, { count: 0 }], [{ count: 3 }], [{ count: 3 }]], 3, false), true);
  // 이미 칩을 걸었으면 풀 수 있게 보인다
  assert.equal(filterNarrows([], 0, true), true);
  assert.equal(filterNarrows([], 0, false), false);
});

test('첫날 문구: 저장과 알림 말고 다른 개념 이름을 꺼내지 않는다', () => {
  const firstDay = [HOME_INTRO.title, HOME_INTRO.body, ONBOARDING_INTRO.title, ONBOARDING_INTRO.body];
  for (const text of firstDay) {
    for (const word of ['서랍', '시들', '코스', '투표', '약속', '친구', '찜', '다녀옴', '네이버', '주차']) {
      assert.ok(!text.includes(word), `"${text}"에 "${word}"`);
    }
  }
  assert.ok(ONBOARDING_INTRO.title.includes('잊기 전에'));
  assert.ok(HOME_INTRO.title.includes('잊기 전에'));
  // 친구 단계와 같이 가기 안내도 새 이름(둘 다 찜한 곳·서랍·시들기) 없이 하는 일만 적는다
  for (const text of [ONBOARDING_INVITE.body, TOGETHER_STARTER.title, TOGETHER_STARTER.body, TOGETHER_LOGIN_BODY]) {
    for (const word of ['찜', '서랍', '시들']) assert.ok(!text.includes(word), `"${text}"에 "${word}"`);
  }
});
