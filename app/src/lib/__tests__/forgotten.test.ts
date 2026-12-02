import { test } from 'node:test';
import assert from 'node:assert/strict';

import { daysSince, dateDayNumber, localParts } from '../localDay.ts';
import { deadlineBadge, daysUntil, isDeadlineUrgent, readPlaceDeadline } from '../placeDeadline.ts';
import { fadeStage, soonForgottenCount, soonForgottenPosts, stageForDays } from '../fading.ts';
import {
  isMissingDeadlineColumn,
  pickForgottenPlace,
  REMINDER_SELECT,
  REMINDER_SELECT_NO_DEADLINE,
  selectReminderRows,
  toReminderCandidate,
  type ReminderCandidate,
} from '../forgotten.ts';
import { agoLabel, buildReminderCopy, hourLabel, memoOptions, seasonOf, withJosa, JOSA } from '../reminderCopy.ts';
import { parseReminderLog, pruneReminderLog, recordReminderShown, REMINDER_LOG_RETENTION_DAYS } from '../reminderLog.ts';
import type { SavedPost } from '../myPosts.ts';

const KST = 540;
// 2026-12-02 12:00 KST
const NOW = new Date('2026-12-02T03:00:00Z');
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
    thumbnailUrl: null,
    siblingNames: [],
    ...over,
  };
}

const NOTHING_SAVED = { postId: 'new-post', places: [] };

// ---------- 날짜 ----------

test('localDay: 달력 일수는 시간대 기준 (KST 자정 넘김)', () => {
  // 12/1 23:30 KST 저장 → 12/2 00:30 KST 에 보면 1일
  assert.equal(daysSince('2026-12-01T14:30:00Z', new Date('2026-12-01T15:30:00Z'), KST), 1);
  assert.equal(daysSince('2026-12-02T01:00:00Z', NOW, KST), 0);
  assert.equal(daysSince('2026-12-05T00:00:00Z', NOW, KST), 0); // 미래는 0
  assert.equal(daysSince('nope', NOW, KST), null);
  assert.equal(dateDayNumber('2026-02-30'), null);
  assert.deepEqual(localParts(new Date('2026-11-14T16:05:00Z'), KST), { year: 2026, month: 11, day: 15, hour: 1 });
});

// ---------- 마감 ----------

test('readPlaceDeadline: 필드가 없거나 형식이 틀리면 null', () => {
  assert.deepEqual(readPlaceDeadline({ ends_on: '2026-12-31', ends_reason: 'popup' }), { endsOn: '2026-12-31', endsReason: 'popup' });
  assert.deepEqual(readPlaceDeadline({ ends_on: '2026-12-31', ends_reason: 'x' }), { endsOn: '2026-12-31', endsReason: null });
  assert.equal(readPlaceDeadline({ place_name: 'a' }), null);
  assert.equal(readPlaceDeadline({ ends_on: '2026-02-30' }), null);
  assert.equal(readPlaceDeadline(null), null);
});

test('deadlineBadge: 오늘·내일·날짜·끝남, 7일 이내는 urgent', () => {
  const b = (endsOn: string) => deadlineBadge({ endsOn, endsReason: 'popup' }, NOW, KST);
  assert.equal(b('2026-12-02')?.label, '오늘까지');
  assert.equal(b('2026-12-03')?.label, '내일까지');
  assert.equal(b('2026-12-09')?.label, '12월 9일까지');
  assert.equal(b('2026-12-09')?.tone, 'urgent');
  assert.equal(b('2026-12-10')?.tone, 'upcoming');
  assert.equal(b('2026-12-01')?.label, '끝났어요');
  assert.equal(b('2026-12-01')?.tone, 'ended');
  assert.equal(b('2026-12-31')?.a11yLabel, '팝업, 12월 31일까지, 29일 남음');
  assert.equal(deadlineBadge(null, NOW, KST), null);
  assert.equal(daysUntil('2026-12-02', new Date('2026-12-01T15:00:00Z'), KST), 0);
  assert.equal(isDeadlineUrgent('2026-12-09', NOW, KST), true);
  assert.equal(isDeadlineUrgent('2026-12-01', NOW, KST), false);
});

test('daysUntil: 기본값은 기기 시간대가 아니라 한국 날짜 기준', () => {
  // UTC 2026-12-01 15:00 = KST 12월 2일 0시 → 12월 2일 마감은 오늘(0)
  const at = new Date('2026-12-01T15:00:00Z');
  assert.equal(daysUntil('2026-12-02', at), 0);
  assert.equal(daysUntil('2026-12-02', at), daysUntil('2026-12-02', at, KST));
  // 기기 시간대(TZ)와 관계없이 같은 값
  assert.equal(isDeadlineUrgent('2026-12-02', at), true);
  assert.equal(deadlineBadge({ endsOn: '2026-12-01', endsReason: null }, at)?.tone, 'ended');
});

// ---------- 시듦 ----------

test('fadeStage: 0~14 선명, 15~30 옅음, 31+ 곧 잊힐 곳, 다녀오면 해제', () => {
  assert.equal(stageForDays(0), 'fresh');
  assert.equal(stageForDays(14), 'fresh');
  assert.equal(stageForDays(15), 'fading');
  assert.equal(stageForDays(30), 'fading');
  assert.equal(stageForDays(31), 'forgotten');
  assert.equal(fadeStage({ savedAt: daysAgo(40) }, NOW, KST), 'forgotten');
  assert.equal(fadeStage({ savedAt: daysAgo(40), visitedAt: daysAgo(1) }, NOW, KST), 'visited');
  assert.equal(fadeStage({ savedAt: null }, NOW, KST), 'fresh');
});

test('soonForgottenPosts: 곧 잊힐 장소가 있는 게시물만, 수는 장소 기준', () => {
  const place = (name: string, visitedAt: string | null = null) => ({
    id: name, place_name: name, address: null, category: null, recommended_menu: [], mood: null, lat: null, lng: null,
    naver_map_url: null, kakao_map_url: null, origin: 'ai' as const, updatedAt: null, visitedAt, visitNote: null,
  });
  const post = (id: string, ago: number, places: ReturnType<typeof place>[]): SavedPost => ({
    id, platform: 'youtube', sourceUrl: null, caption: '', thumbnailPath: null, thumbnailUrl: null, createdAt: daysAgo(ago), places,
  });
  const posts = [
    post('new', 3, [place('a')]),
    post('old', 45, [place('b'), place('c', daysAgo(2))]),
    post('oldVisited', 60, [place('d', daysAgo(5))]),
  ];
  assert.deepEqual(soonForgottenPosts(posts, NOW, KST).map((p) => p.id), ['old']);
  assert.equal(soonForgottenCount(posts, NOW, KST), 1);
});

// ---------- 후보 행 ----------

test('toReminderCandidate: places 행 + posts 임베드 → 후보', () => {
  const c = toReminderCandidate(
    {
      id: 'p1', post_id: 'post1', place_name: '을지로 노가리집', address: '서울 중구 을지로 1', category: '술집',
      created_at: daysAgo(21), visited_at: null, ends_on: '2026-12-31', ends_reason: 'popup',
      posts: {
        id: 'post1', source_url: 'https://www.youtube.com/shorts/ABC', source_platform: 'youtube',
        thumbnail_path: 'u1/abc.jpg', thumbnail_source_url: null, created_at: daysAgo(21),
        places: [{ id: 'p1', place_name: '을지로 노가리집' }, { id: 'p2', place_name: '을지로 골뱅이' }, { id: 'p3', place_name: '을지로노가리집' }],
      },
    },
    'https://x.supabase.co',
  );
  assert.ok(c);
  assert.equal(c.thumbnailUrl, 'https://x.supabase.co/storage/v1/object/public/thumbnails/u1/abc.jpg');
  assert.equal(c.sourceUrl, 'https://www.youtube.com/shorts/ABC');
  assert.equal(c.platform, 'youtube');
  assert.equal(c.endsOn, '2026-12-31');
  // 자기 자신과 이름이 같은 항목은 빼고
  assert.deepEqual(c.siblingNames, ['을지로 골뱅이']);
  assert.equal(toReminderCandidate({ id: 'x', place_name: 'a' }, null), null); // 저장 시각 없음
});

test('selectReminderRows: 마감 컬럼이 없으면 빼고 다시 조회', async () => {
  const seen: string[] = [];
  const res = await selectReminderRows(async (select) => {
    seen.push(select);
    return seen.length === 1
      ? { data: null, error: { code: '42703', message: 'column places.ends_on does not exist' } }
      : { data: [], error: null };
  });
  assert.deepEqual(seen, [REMINDER_SELECT, REMINDER_SELECT_NO_DEADLINE]);
  assert.equal(res.error, null);
  assert.equal(isMissingDeadlineColumn({ code: 'PGRST301', message: 'jwt' }), false);
});

// ---------- 선정 ----------

test('pickForgottenPlace: 14일 안 된 곳·다녀온 곳·방금 저장한 게시물·같은 이름은 뺀다', () => {
  const pick = pickForgottenPlace(
    [
      cand({ placeId: 'young', savedAt: daysAgo(13) }),
      cand({ placeId: 'visited', savedAt: daysAgo(40), visitedAt: daysAgo(1) }),
      cand({ placeId: 'same-post', postId: 'new-post', savedAt: daysAgo(40) }),
      cand({ placeId: 'same-name', placeName: '성수 감자탕', savedAt: daysAgo(40) }),
    ],
    { postId: 'new-post', places: [{ place_name: '성수감자탕', address: null }] },
    {},
    NOW,
    KST,
  );
  assert.equal(pick, null);
});

test('pickForgottenPlace: 같은 동네 가산 > 오래 잊은 순', () => {
  const candidates = [
    cand({ placeId: 'oldest', savedAt: daysAgo(120), address: '부산 해운대구 1' }),
    cand({ placeId: 'same-region', savedAt: daysAgo(20), address: '서울 성동구 연무장길 1' }),
    cand({ placeId: 'mid', savedAt: daysAgo(60) }),
  ];
  const pick = pickForgottenPlace(candidates, { postId: 'new', places: [{ place_name: '새 곳', address: '서울 성동구 성수동 2' }] }, {}, NOW, KST);
  assert.equal(pick?.candidate.placeId, 'same-region');
  assert.equal(pick?.reason, 'region');
  assert.equal(pick?.sharedRegion, '서울 성동구');

  const noRegion = pickForgottenPlace(candidates, NOTHING_SAVED, {}, NOW, KST);
  assert.equal(noRegion?.candidate.placeId, 'oldest');
  assert.equal(noRegion?.reason, 'forgotten');
  assert.equal(noRegion?.daysSinceSaved, 120);
});

test('pickForgottenPlace: 마감 임박이 최우선 (경과일 무관), 지난 마감은 제외', () => {
  const pick = pickForgottenPlace(
    [
      cand({ placeId: 'region', savedAt: daysAgo(100), address: '서울 성동구 1' }),
      cand({ placeId: 'urgent-5', savedAt: daysAgo(2), endsOn: '2026-12-07' }),
      cand({ placeId: 'urgent-2', savedAt: daysAgo(3), endsOn: '2026-12-04', endsReason: 'popup' }),
      cand({ placeId: 'ended', savedAt: daysAgo(30), endsOn: '2026-12-01' }),
      cand({ placeId: 'later', savedAt: daysAgo(3), endsOn: '2026-12-20' }), // 임박 아님 + 14일 미만 → 제외
    ],
    { postId: 'new', places: [{ place_name: 'x', address: '서울 성동구 2' }] },
    {},
    NOW,
    KST,
  );
  assert.equal(pick?.candidate.placeId, 'urgent-2');
  assert.equal(pick?.reason, 'deadline');
  assert.equal(pick?.daysLeft, 2);
});

test('pickForgottenPlace: 재노출 간격 (일반 14일, 마감 임박 3일)', () => {
  const regular = cand({ placeId: 'r', savedAt: daysAgo(40) });
  const urgent = cand({ placeId: 'u', savedAt: daysAgo(40), endsOn: '2026-12-05' });
  assert.equal(pickForgottenPlace([regular], NOTHING_SAVED, { r: daysAgo(13) }, NOW, KST), null);
  assert.equal(pickForgottenPlace([regular], NOTHING_SAVED, { r: daysAgo(14) }, NOW, KST)?.candidate.placeId, 'r');
  assert.equal(pickForgottenPlace([urgent], NOTHING_SAVED, { u: daysAgo(2) }, NOW, KST), null);
  assert.equal(pickForgottenPlace([urgent], NOTHING_SAVED, { u: daysAgo(3) }, NOW, KST)?.candidate.placeId, 'u');
});

test('pickForgottenPlace: 동점이면 오래 저장한 순 → placeId 순 (결정적)', () => {
  const a = cand({ placeId: 'b', savedAt: daysAgo(200) });
  const b = cand({ placeId: 'a', savedAt: daysAgo(190) }); // 180일 상한이라 점수 같음
  assert.equal(pickForgottenPlace([b, a], NOTHING_SAVED, {}, NOW, KST)?.candidate.placeId, 'b');
});

// ---------- 문구 ----------

test('withJosa·agoLabel·hourLabel·seasonOf', () => {
  assert.equal(withJosa('노가리집', JOSA.topic), '노가리집은');
  assert.equal(withJosa('카페', JOSA.topic), '카페는');
  assert.equal(withJosa('Cafe Onion', JOSA.topic), 'Cafe Onion은(는)');
  assert.equal(withJosa('골뱅이', JOSA.with), '골뱅이와');
  assert.equal(agoLabel(5), '5일 전');
  assert.equal(agoLabel(21), '3주 전');
  assert.equal(agoLabel(65), '2달 전');
  assert.equal(agoLabel(400), '1년 전');
  assert.equal(hourLabel(1), '새벽 1시');
  assert.equal(hourLabel(0), '자정');
  assert.equal(hourLabel(13), '낮 1시');
  assert.equal(hourLabel(22), '밤 10시');
  assert.equal(seasonOf(11), '가을');
  assert.equal(seasonOf(1), '겨울');
});

test('buildReminderCopy: 동네·경과 문구와 저장 맥락 메모', () => {
  const c = cand({ placeId: 'p', placeName: '노가리집', address: '서울 중구 을지로 1', savedAt: '2026-11-10T16:20:00Z', siblingNames: ['골뱅이집', '호프'] });
  const pick = pickForgottenPlace([c], { postId: 'n', places: [{ place_name: 'x', address: '서울 중구 2' }] }, {}, NOW, KST);
  assert.ok(pick);
  const copy = buildReminderCopy(pick, NOW, KST);
  assert.equal(copy.headline, '참, 3주 전에 저장한 중구 노가리집은 아직 안 가셨네요');
  assert.equal(copy.notificationLine, copy.headline);
  const options = memoOptions(pick, KST);
  assert.deepEqual(options, [
    '11월 어느 새벽 1시의 당신이 저장한 곳이에요',
    '가을의 어느 새벽, 당신이 골라 둔 곳이에요',
    '골뱅이집 외 1곳과 같이 저장해 둔 곳이에요',
  ]);
  assert.ok(options.includes(copy.memo));
  // 같은 장소면 늘 같은 메모
  assert.equal(buildReminderCopy(pick, NOW, KST).memo, copy.memo);
  assert.equal(copy.a11yLabel, `${copy.headline}. ${copy.memo}`);
});

test('buildReminderCopy: 마감 임박 문구 (오늘·내일·날짜, 이유)', () => {
  const at = (endsOn: string, endsReason: ReminderCandidate['endsReason'] = null) =>
    buildReminderCopy(pickForgottenPlace([cand({ placeId: 'p', placeName: '성수 팝업', endsOn, endsReason, savedAt: daysAgo(1) })], NOTHING_SAVED, {}, NOW, KST)!, NOW, KST).headline;
  // 이름에 이유('팝업')가 이미 있으면 겹쳐 쓰지 않는다
  assert.equal(at('2026-12-02', 'popup'), '참, 오늘 끝나는 성수 팝업, 아직 안 가셨죠?');
  assert.equal(at('2026-12-05', 'limited'), '참, 12월 5일 끝나는 성수 팝업 기간 한정, 아직 안 가셨죠?');
  assert.equal(at('2026-12-03'), '참, 내일 끝나는 성수 팝업, 아직 안 가셨죠?');
  assert.equal(at('2026-12-08', 'seasonal'), '참, 12월 8일 끝나는 성수 팝업 시즌 메뉴, 아직 안 가셨죠?');
});

test('buildReminderCopy: 장소 이름에 동네가 들어 있으면 동네를 겹쳐 쓰지 않는다', () => {
  const c = cand({ placeId: 'p', placeName: '성동구 국밥', address: '서울 성동구 1', savedAt: daysAgo(28) });
  const pick = pickForgottenPlace([c], { postId: 'n', places: [{ place_name: 'x', address: '서울 성동구 2' }] }, {}, NOW, KST)!;
  assert.equal(buildReminderCopy(pick, NOW, KST).headline, '참, 4주 전에 저장한 성동구 국밥은 아직 안 가셨네요');
});

// ---------- 노출 기록 ----------

test('reminderLog: 깨진 값은 빈 기록, 기록·정리', () => {
  assert.deepEqual(parseReminderLog('not json'), {});
  assert.deepEqual(parseReminderLog('[1]'), {});
  assert.deepEqual(parseReminderLog('{"a":"2026-12-01T00:00:00Z","b":3}'), { a: '2026-12-01T00:00:00Z' });
  const log = recordReminderShown({ old: daysAgo(REMINDER_LOG_RETENTION_DAYS + 1), keep: daysAgo(10) }, 'new', NOW);
  assert.deepEqual(Object.keys(log).sort(), ['keep', 'new']);
  assert.equal(log.new, NOW.toISOString());
  assert.deepEqual(pruneReminderLog({}, NOW), {});
});
