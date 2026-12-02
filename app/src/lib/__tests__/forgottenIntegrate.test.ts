// 잊은 곳 되살리기 2차 통합: 후보 조회 보강·여러 후보·공유 알림 후보 저장·시기 필터·묶음·게시물 책갈피 단계
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { timingCollectionCards } from '../collections.ts';
import { postFadeStage } from '../fading.ts';
import {
  mergeReminderRows,
  pickForgottenPlace,
  rankForgottenPlaces,
  REMINDER_SELECT,
  REMINDER_SELECT_NO_DEADLINE,
  selectReminderCandidateRows,
  urgentDeadlineWindow,
  type ReminderCandidate,
  type ReminderQueryScope,
} from '../forgotten.ts';
import { dayNumberToDate, dateDayNumber } from '../localDay.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';
import { readPlaceDeadlineOf } from '../placeDeadline.ts';
import { filterPosts, isFiltering, matchedPlaceIndices, matchesTiming, timingOptions } from '../postFilter.ts';
import { buildReminderCopy } from '../reminderCopy.ts';
import {
  buildShareReminderStore,
  consumedReminders,
  parseShareReminderStore,
  serializeShareReminderStore,
  SHARE_REMINDER_TTL_DAYS,
  shareReminderExpiry,
  utf8Length,
} from '../shareReminder.ts';

const KST = 540;
// 2026-12-02 12:00 KST
const NOW = new Date('2026-12-02T03:00:00Z');
const NOW_S = NOW.getTime() / 1000;
const daysAgo = (d: number, hourKst = 12) => new Date(Date.UTC(2026, 11, 2 - d, hourKst - 9)).toISOString();

function cand(over: Partial<ReminderCandidate> & { placeId: string }): ReminderCandidate {
  return {
    postId: `post-${over.placeId}`,
    placeName: `장소 ${over.placeId}`,
    address: null,
    category: null,
    savedAt: daysAgo(20),
    visitedAt: null,
    endsOn: null,
    endsReason: null,
    platform: 'instagram',
    sourceUrl: 'https://www.instagram.com/reel/ABC/',
    thumbnailUrl: 'https://x.supabase.co/storage/v1/object/public/thumbnails/u/a.jpg',
    siblingNames: [],
    ...over,
  };
}

function place(name: string, over: Partial<SavedPlace> = {}): SavedPlace {
  return {
    id: name,
    place_name: name,
    address: '서울 성동구 성수동 1',
    category: '카페',
    recommended_menu: [],
    mood: null,
    lat: null,
    lng: null,
    naver_map_url: null,
    kakao_map_url: null,
    origin: 'ai',
    updatedAt: null,
    visitedAt: null,
    visitNote: null,
    endsOn: null,
    endsReason: null,
    ...over,
  };
}

function post(id: string, ago: number, places: SavedPlace[]): SavedPost {
  return { id, platform: 'instagram', sourceUrl: null, caption: '', thumbnailPath: null, thumbnailUrl: null, createdAt: daysAgo(ago), places };
}

// ---------- 후보 조회 보강 (QA P2: 500개 상한) ----------

test('localDay: 일 번호 ↔ 날짜 왕복', () => {
  assert.equal(dayNumberToDate(dateDayNumber('2026-12-31') as number), '2026-12-31');
  assert.equal(dayNumberToDate(dateDayNumber('2028-02-29') as number), '2028-02-29');
});

test('urgentDeadlineWindow: 오늘(한국 날짜)부터 7일 뒤까지', () => {
  assert.deepEqual(urgentDeadlineWindow(NOW), { from: '2026-12-02', to: '2026-12-09' });
  // UTC 로는 12월 1일 16시지만 한국은 12월 2일 01시
  assert.deepEqual(urgentDeadlineWindow(new Date('2026-12-01T16:00:00Z')), { from: '2026-12-02', to: '2026-12-09' });
});

test('mergeReminderRows: 같은 id 는 한 번만, 앞 결과 순서 유지', () => {
  const merged = mergeReminderRows([{ id: 'a' }, { id: 'b' }], [{ id: 'b', x: 1 }, { id: 'c' }, 'junk']);
  assert.deepEqual(merged, [{ id: 'a' }, { id: 'b' }, { id: 'c' }, 'junk']);
  assert.deepEqual(mergeReminderRows(null, [{ id: 'z' }]), [{ id: 'z' }]);
});

test('selectReminderCandidateRows: 오래된 순 + 마감 임박 조회를 합친다', async () => {
  const calls: Array<[string, ReminderQueryScope]> = [];
  const res = await selectReminderCandidateRows(async (select, scope) => {
    calls.push([select, scope]);
    return scope === 'oldest'
      ? { data: [{ id: 'old1' }, { id: 'u1' }], error: null }
      : { data: [{ id: 'u1' }, { id: 'recent-urgent' }], error: null };
  });
  assert.deepEqual(calls, [
    [REMINDER_SELECT, 'oldest'],
    [REMINDER_SELECT, 'urgent'],
  ]);
  assert.deepEqual(res.data, [{ id: 'old1' }, { id: 'u1' }, { id: 'recent-urgent' }]);
});

test('selectReminderCandidateRows: 마감 컬럼이 없는 서버면 마감 임박 조회를 건너뛴다, 마감 조회만 실패하면 오래된 순 결과', async () => {
  const calls: Array<[string, ReminderQueryScope]> = [];
  const res = await selectReminderCandidateRows(async (select, scope) => {
    calls.push([select, scope]);
    return select === REMINDER_SELECT
      ? { data: null, error: { code: '42703', message: 'column places.ends_on does not exist' } }
      : { data: [{ id: 'a' }], error: null };
  });
  assert.deepEqual(calls, [
    [REMINDER_SELECT, 'oldest'],
    [REMINDER_SELECT_NO_DEADLINE, 'oldest'],
  ]);
  assert.deepEqual(res.data, [{ id: 'a' }]);

  const res2 = await selectReminderCandidateRows(async (_select, scope) =>
    scope === 'urgent' ? { data: null, error: { message: 'timeout' } } : { data: [{ id: 'a' }], error: null },
  );
  assert.equal(res2.error, null);
  assert.deepEqual(res2.data, [{ id: 'a' }]);

  // 오래된 순 조회가 다른 이유로 실패하면 그대로
  const res3 = await selectReminderCandidateRows(async () => ({ data: null, error: { code: '42501', message: 'denied' } }));
  assert.equal(res3.error?.code, '42501');
});

test('rankForgottenPlaces: 우선순위대로 전부, 첫 장소 = pickForgottenPlace', () => {
  const candidates = [
    cand({ placeId: 'old', savedAt: daysAgo(90) }),
    cand({ placeId: 'urgent', savedAt: daysAgo(1), endsOn: '2026-12-05' }),
    cand({ placeId: 'mid', savedAt: daysAgo(30) }),
    cand({ placeId: 'young', savedAt: daysAgo(3) }), // 14일 미만 → 제외
  ];
  const ranked = rankForgottenPlaces(candidates, { postId: null, places: [] }, {}, NOW, KST);
  assert.deepEqual(ranked.map((p) => p.candidate.placeId), ['urgent', 'old', 'mid']);
  assert.equal(pickForgottenPlace(candidates, { postId: null, places: [] }, {}, NOW, KST)?.candidate.placeId, 'urgent');
});

// ---------- 공유 완료 알림 후보 ----------

function reminderOf(c: ReminderCandidate) {
  const pick = rankForgottenPlaces([c], { postId: null, places: [] }, {}, NOW, KST)[0];
  assert.ok(pick, c.placeId);
  return { pick, copy: buildReminderCopy(pick, NOW, KST) };
}

test('shareReminderExpiry: 기본 3일, 마감 임박은 마감일 끝, 오늘·내일 문구는 오늘 끝', () => {
  const endOfKst = (date: string) => Date.parse(`${date}T00:00:00+09:00`) / 1000 + 86_400;
  assert.equal(shareReminderExpiry(reminderOf(cand({ placeId: 'a', savedAt: daysAgo(40) })).pick, NOW), NOW_S + SHARE_REMINDER_TTL_DAYS * 86_400);
  // 12월 4일 마감 (남은 날 2일) → 3일 뒤(12월 5일 12시)보다 마감일 끝(12월 5일 0시)이 먼저
  assert.equal(shareReminderExpiry(reminderOf(cand({ placeId: 'b', endsOn: '2026-12-04' })).pick, NOW), endOfKst('2026-12-04'));
  // 내일 마감 → "내일 끝나는" 문구는 오늘이 끝나면 틀린 말
  assert.equal(shareReminderExpiry(reminderOf(cand({ placeId: 'c', endsOn: '2026-12-03' })).pick, NOW), endOfKst('2026-12-02'));
  // 마감이 멀면(14일 뒤) 일반 후보 → 3일
  assert.equal(
    shareReminderExpiry(reminderOf(cand({ placeId: 'd', savedAt: daysAgo(40), endsOn: '2026-12-16' })).pick, NOW),
    NOW_S + SHARE_REMINDER_TTL_DAYS * 86_400,
  );
});

test('buildShareReminderStore: 최대 3곳, 알림 문구·썸네일·원본 링크·유효 시각', () => {
  const reminders = ['a', 'b', 'c', 'd'].map((id, i) => reminderOf(cand({ placeId: id, savedAt: daysAgo(30 + i) })));
  const store = buildShareReminderStore('user-1', reminders, NOW);
  assert.equal(store.v, 1);
  assert.equal(store.userId, 'user-1');
  assert.equal(store.writtenAt, NOW_S);
  assert.deepEqual(store.consumed, {});
  assert.deepEqual(store.candidates.map((c) => c.placeId), ['a', 'b', 'c']);
  const first = store.candidates[0];
  assert.equal(first.postId, 'post-a');
  assert.equal(first.line, reminders[0].copy.notificationLine);
  assert.match(first.line, /^참, .*아직 안 가셨네요$/);
  assert.equal(first.thumbnailUrl, 'https://x.supabase.co/storage/v1/object/public/thumbnails/u/a.jpg');
  assert.equal(first.sourceUrl, 'https://www.instagram.com/reel/ABC/');
  assert.equal(first.notBefore, NOW_S);
  assert.ok(first.expiresAt > NOW_S);
});

test('serialize/parse: 왕복, 크기 상한이면 뒤 후보부터 버림, 깨진 값은 null', () => {
  const reminders = ['a', 'b', 'c'].map((id) => reminderOf(cand({ placeId: id, placeName: '아주 긴 이름의 성수동 브런치 카페 '.repeat(2) + id, savedAt: daysAgo(40) })));
  const store = buildShareReminderStore('user-1', reminders, NOW);
  const full = serializeShareReminderStore(store, 100_000);
  assert.deepEqual(parseShareReminderStore(full), store);

  const small = serializeShareReminderStore(store, utf8Length(full) - 1);
  const parsed = parseShareReminderStore(small);
  assert.equal(parsed?.candidates.length, 2);
  assert.ok(utf8Length(small) < utf8Length(full));

  assert.equal(parseShareReminderStore(null), null);
  assert.equal(parseShareReminderStore('{'), null);
  assert.equal(parseShareReminderStore(JSON.stringify({ ...store, v: 2 })), null);
  // 형식이 틀린 후보·소비 기록은 버린다
  const junk = parseShareReminderStore(
    JSON.stringify({ ...store, candidates: [{ placeId: 'x' }, store.candidates[0]], consumed: { a: 'later', b: NOW_S } }),
  );
  assert.deepEqual(junk?.candidates.map((c) => c.placeId), ['a']);
  assert.deepEqual(junk?.consumed, { b: NOW_S });
});

test('utf8Length: 한글 3바이트, 이모지 4바이트', () => {
  assert.equal(utf8Length('a가'), 4);
  assert.equal(utf8Length('😀'), 4);
  assert.equal(utf8Length('é'), 2);
});

test('consumedReminders: 확장이 쓴 후보 → 노출 기록 (같은 사용자일 때만)', () => {
  const store = { ...buildShareReminderStore('user-1', [], NOW), consumed: { 'place-1': NOW_S - 60 } };
  assert.deepEqual(consumedReminders(store, 'user-1'), [{ placeId: 'place-1', at: new Date((NOW_S - 60) * 1000) }]);
  assert.deepEqual(consumedReminders(store, 'user-2'), []);
  assert.deepEqual(consumedReminders(null, 'user-1'), []);
});

// ---------- 시기 필터·묶음 ----------

const POSTS: SavedPost[] = [
  post('fresh', 3, [place('새 카페'), place('팝업', { endsOn: '2026-12-06', endsReason: 'popup' })]),
  post('old', 45, [place('오래된 식당', { address: '부산 해운대구 1', category: '식당' }), place('다녀온 곳', { visitedAt: daysAgo(2) })]),
  post('endedPopup', 50, [place('끝난 팝업', { endsOn: '2026-11-30', visitedAt: null })]),
  post('visitedUrgent', 5, [place('다녀온 팝업', { endsOn: '2026-12-03', visitedAt: daysAgo(1) })]),
];

test('matchesTiming: 곧 끝나요 = 마감 0~7일 + 안 간 곳, 곧 잊힐 곳 = 31일 이상 + 안 간 곳', () => {
  const [fresh, old, ended, visitedUrgent] = POSTS;
  assert.equal(matchesTiming(fresh, fresh.places[1], 'endingSoon', NOW, KST), true);
  assert.equal(matchesTiming(fresh, fresh.places[0], 'endingSoon', NOW, KST), false);
  assert.equal(matchesTiming(visitedUrgent, visitedUrgent.places[0], 'endingSoon', NOW, KST), false);
  assert.equal(matchesTiming(old, old.places[0], 'soonForgotten', NOW, KST), true);
  assert.equal(matchesTiming(old, old.places[1], 'soonForgotten', NOW, KST), false);
  assert.equal(matchesTiming(ended, ended.places[0], 'endingSoon', NOW, KST), false); // 이미 끝남
  assert.equal(matchesTiming(ended, ended.places[0], 'soonForgotten', NOW, KST), false); // 끝난 곳은 잊힐 곳에서도 뺀다
  assert.equal(matchesTiming(fresh, fresh.places[0], null, NOW, KST), true);
});

test('timingOptions: 해당 장소가 있는 것만, 곧 끝나요 → 곧 잊힐 곳 순', () => {
  assert.deepEqual(timingOptions(POSTS, NOW, KST), [
    { value: 'endingSoon', label: '곧 끝나요', count: 1 },
    { value: 'soonForgotten', label: '곧 잊힐 곳', count: 1 },
  ]);
  assert.deepEqual(timingOptions([POSTS[0]].map((p) => ({ ...p, places: [p.places[0]] })), NOW, KST), []);
});

test('filterPosts·matchedPlaceIndices: 시기 조건은 다른 칩과 한 장소가 함께 만족', () => {
  assert.deepEqual(filterPosts(POSTS, { timing: 'endingSoon', now: NOW }).map((p) => p.id), ['fresh']);
  assert.deepEqual(filterPosts(POSTS, { timing: 'soonForgotten', now: NOW }).map((p) => p.id), ['old']);
  assert.deepEqual(filterPosts(POSTS, { timing: 'soonForgotten', region: '부산 해운대구', now: NOW }).map((p) => p.id), ['old']);
  assert.deepEqual(filterPosts(POSTS, { timing: 'endingSoon', category: '식당', now: NOW }), []);
  assert.deepEqual(matchedPlaceIndices(POSTS[0], { timing: 'endingSoon', now: NOW }), [1]);
  assert.equal(isFiltering({ timing: 'endingSoon' }), true);
  assert.equal(isFiltering({ timing: null }), false);
});

test('timingCollectionCards: 장소 수와 함께, 없으면 카드 없음', () => {
  const cards = timingCollectionCards(POSTS, NOW, KST);
  assert.deepEqual(
    cards.map((c) => [c.kind, c.key, c.title]),
    [
      ['timing', 'timing:endingSoon', '곧 끝나요 · 1곳'],
      ['timing', 'timing:soonForgotten', '곧 잊힐 곳 · 1곳'],
    ],
  );
  assert.match(cards[0].a11yLabel, /곧 끝나요 1곳/);
  assert.deepEqual(timingCollectionCards([], NOW, KST), []);
});

// ---------- 게시물 책갈피 ----------

test('postFadeStage: 안 간 장소가 있으면 저장 경과일 단계, 모두 다녀오면 visited, 장소 없으면 null', () => {
  assert.equal(postFadeStage(POSTS[0], NOW, KST), 'fresh');
  assert.equal(postFadeStage(post('mid', 20, [place('a')]), NOW, KST), 'fading');
  assert.equal(postFadeStage(POSTS[1], NOW, KST), 'forgotten');
  assert.equal(postFadeStage(POSTS[3], NOW, KST), 'visited');
  assert.equal(postFadeStage(post('empty', 50, []), NOW, KST), null);
});

test('readPlaceDeadlineOf: 화면 모델 → 마감 정보', () => {
  assert.deepEqual(readPlaceDeadlineOf({ endsOn: '2026-12-31', endsReason: 'popup' }), { endsOn: '2026-12-31', endsReason: 'popup' });
  assert.deepEqual(readPlaceDeadlineOf({ endsOn: '2026-12-31' }), { endsOn: '2026-12-31', endsReason: null });
  assert.equal(readPlaceDeadlineOf({ endsOn: null }), null);
  assert.equal(readPlaceDeadlineOf({ endsOn: '2026-13-01' }), null);
  assert.equal(readPlaceDeadlineOf({}), null);
});
