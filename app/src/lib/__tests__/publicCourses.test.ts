import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPlanRequired, lockMessage, parsePublicCoursePage, parsePublicRegions, REPORT_REASONS } from '../publicCourses.ts';

const pstop = (o: Record<string, unknown> = {}) => ({
  slot: 'lunch', place_name: '국밥', category: '한식', address: null, lat: 37.5, lng: 127,
  naver_map_url: 'https://map.naver.com/a', kakao_map_url: 'https://map.kakao.com/a', leg_distance_m: null, source: 'suggested',
  rating: 4, review_body: null, ...o,
});

test('parsePublicCoursePage: 플랜·잠금 수·익명 코스, 어긋난 칸·코스는 뺀다', () => {
  const page = parsePublicCoursePage({
    plan: 'free', total: 5, locked: 2,
    courses: [
      { id: 'c1', title: '성수 코스', region: '서울 성동구', transport: 'transit', total_distance_m: 900, published_at: '2026-12-02T00:00:00Z',
        nickname: '조용한 여행자 #0001', mine: false, stops: [pstop(), pstop({ slot: 'cafe', rating: 9, review_body: '좋아요' }), pstop({ naver_map_url: 'https://evil' })] },
      { id: 'c2' },
    ],
  });
  assert.ok(page);
  assert.equal(page.plan, 'free');
  assert.equal(page.locked, 2);
  assert.equal(page.courses.length, 1);
  const c = page.courses[0];
  assert.equal(c.nickname, '조용한 여행자 #0001');
  assert.equal(c.transport, 'transit');
  assert.deepEqual(c.stops.map((s) => [s.slot, s.rating, s.reviewBody]), [['lunch', 4, null], ['cafe', null, '좋아요']]);
  assert.equal(parsePublicCoursePage({ plan: 'premium' }), null);
  assert.equal(parsePublicCoursePage({ plan: 'weird', courses: [] })?.plan, 'free');
});

test('parsePublicRegions·lockMessage·isPlanRequired·신고 사유', () => {
  assert.deepEqual(parsePublicRegions([{ region: '서울 성동구', course_count: 4 }, { region: '', course_count: 1 }, { region: '부산', course_count: 0 }, 3]), [
    { region: '서울 성동구', count: 4 },
  ]);
  assert.deepEqual(parsePublicRegions(null), []);
  assert.match(lockMessage({ plan: 'free', locked: 2 })?.title ?? '', /2개/);
  assert.equal(lockMessage({ plan: 'free', locked: 0 }), null);
  assert.equal(lockMessage({ plan: 'premium', locked: 5 }), null);
  assert.equal(isPlanRequired({ code: '22023', message: 'PLAN_REQUIRED' }), true);
  assert.equal(isPlanRequired({ code: '22023', message: 'BAD_REQUEST' }), false);
  assert.deepEqual(REPORT_REASONS.map((r) => r.value), ['spam', 'inappropriate', 'privacy', 'other']);
});

// ---- 공개 코스 관리 (20261202170000_course_moderation.sql)
import { isTermsRequired, publishConfirm } from '../publicCourses.ts';

test('parsePublicCoursePage: blocked_authors 를 읽고, 없으면 0', () => {
  assert.equal(parsePublicCoursePage({ plan: 'free', total: 0, locked: 0, blocked_authors: 2, courses: [] })?.blockedAuthors, 2);
  assert.equal(parsePublicCoursePage({ plan: 'free', total: 0, locked: 0, courses: [] })?.blockedAuthors, 0);
  assert.equal(parsePublicCoursePage({ plan: 'free', blocked_authors: -3, courses: [] })?.blockedAuthors, 0);
});

test('isTermsRequired: TERMS_REQUIRED 오류만', () => {
  assert.equal(isTermsRequired({ code: '22023', message: 'TERMS_REQUIRED' }), true);
  assert.equal(isTermsRequired({ code: '22023', message: 'BAD_REQUEST' }), false);
  assert.equal(isTermsRequired(null), false);
});

test('publishConfirm: 노출 항목을 알리고, 직접 추가한 장소를 경고하고, 처음이면 이용 규칙을 붙인다', () => {
  const stops = [
    { place_name: '우리 집', place_id: 'p-user' },
    { place_name: '성수 국밥', place_id: 'p-ai' },
    { place_name: '추천 카페', place_id: null },
  ];
  const first = publishConfirm({ stops, userAddedPlaceIds: new Set(['p-user']), termsAccepted: false });
  for (const word of ['이름', '주소', '좌표', '공개한 시각', '익명 닉네임']) assert.ok(first.message.includes(word), word);
  assert.match(first.message, /직접 추가하거나 고친 장소가 있어요: 우리 집\./);
  assert.ok(!first.message.includes('성수 국밥'));
  assert.match(first.message, /이용 규칙/);
  assert.match(first.message, /가져간 사본은 공개를 해제해도 남아요/);
  assert.equal(first.confirmLabel, '규칙에 동의하고 공개');

  const again = publishConfirm({ stops, userAddedPlaceIds: new Set(), termsAccepted: true });
  assert.ok(!again.message.includes('직접 추가'));
  assert.ok(!again.message.includes('이용 규칙'));
  assert.equal(again.confirmLabel, '공개하기');
});
