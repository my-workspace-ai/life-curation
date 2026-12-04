import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkReview,
  classifyCourseError,
  courseDateOptions,
  courseRegions,
  noneLeft,
  sourceLabel,
  defaultCourseTitle,
  formatCourseDate,
  localDateString,
  parseCourseBody,
  ratingStars,
  reviewProgress,
  saveCourseArgs,
  splitCourses,
  toSavedCourse,
  toSavedCourses,
  type CoursePlan,
  type SavedCourse,
} from '../course.ts';
import { createPlacesClient } from '../placesClient.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';

const stop = (o: Record<string, unknown> = {}) => ({
  slot: 'lunch', source: 'saved', place_id: 'p1', place_name: '성수 국밥', address: '서울 성동구 1', category: '한식',
  lat: 37.5, lng: 127.0, naver_map_url: 'https://map.naver.com/p/search/a', kakao_map_url: 'https://map.kakao.com/link/map/a',
  leg_distance_m: null, ...o,
});

test('parseCourseBody: 정상 본문, 어긋난 칸은 빼고, 모양이 다르면 null', () => {
  const plan = parseCourseBody({
    ok: true,
    course: {
      transport: 'transit',
      stops: [stop(), stop({ slot: 'cafe', source: 'suggested', place_id: null, leg_distance_m: 120.4 }), stop({ slot: 'brunch' }), stop({ naver_map_url: 'https://evil.com' })],
      missing: ['dinner', 'nope'],
      total_distance_m: 120,
    },
  });
  assert.ok(plan);
  assert.equal(plan.transport, 'transit');
  assert.deepEqual(plan.stops.map((s) => s.slot), ['lunch', 'cafe']);
  assert.equal(plan.stops[1].source, 'suggested');
  assert.equal(plan.stops[1].place_id, null);
  assert.equal(plan.stops[1].leg_distance_m, 120);
  assert.deepEqual(plan.missing, ['dinner']);
  assert.equal(plan.totalDistanceM, 120);
  assert.equal(parseCourseBody({ ok: true }), null);
  assert.equal(parseCourseBody({ ok: true, course: { stops: 'x' } }), null);
});

const place = (id: string | null, name: string, address: string | null, coords = true, category: string | null = '한식'): SavedPlace => ({
  id, origin: 'ai', updatedAt: null, place_name: name, address, category, recommended_menu: [], mood: null,
  naver_map_url: null, kakao_map_url: null, lat: coords ? 37.5 : null, lng: coords ? 127 : null,
});
const post = (id: string, places: SavedPlace[]): SavedPost => ({
  id, platform: 'youtube', sourceUrl: null, caption: '', thumbnailPath: null, thumbnailUrl: null, createdAt: null, places,
});

test('courseRegions: 동네별 좌표 있는 장소, 같은 이름은 한 번, 많은 순', () => {
  const regions = courseRegions([
    post('a', [place('1', '국밥', '서울 성동구 성수동 1'), place('2', '카페', '서울특별시 성동구 2', true, '카페'), place('3', '좌표없음', '서울 성동구 3', false)]),
    post('b', [place('4', '국 밥', '서울 성동구 4'), place('5', '해운대', '부산 해운대구 1'), place(null, 'id없음', '서울 성동구 5'), place('6', '주소없음', null)]),
  ]);
  assert.deepEqual(regions.map((r) => r.region), ['서울 성동구', '부산 해운대구']);
  assert.deepEqual(regions[0].places.map((p) => p.id), ['1', '2']);
  assert.equal(regions[0].places[1].category, '카페');
});

test('courseRegions: 지역당 30곳까지', () => {
  const many = Array.from({ length: 35 }, (_, i) => place(`id${i}`, `가게${i}`, '서울 마포구 1'));
  assert.equal(courseRegions([post('a', many)])[0].places.length, 30);
});

test('courseRegions: 다녀온 곳, 같은 동네의 같은 이름, 코스 날짜 전에 끝나는 곳을 뺀다', () => {
  const now = new Date('2026-12-04T16:00:00Z'); // 한국 12월 5일
  const went = { ...place('v', '국 밥', '서울 성동구 1'), visitedAt: '2026-12-01T00:00:00Z' };
  const popup = { ...place('e', '팝업', '서울 성동구 2'), endsOn: '2026-12-06' };
  const over = { ...place('o', '끝난 팝업', '서울 성동구 3'), endsOn: '2026-12-04' };
  const posts = [post('a', [place('n', '국밥', '서울 성동구 9'), went, popup, over, place('m', '국밥', '서울 마포구 1')])];
  const ids = (date: string | null) => courseRegions(posts, date, now).flatMap((r) => r.places.map((p) => p.id)).sort();
  assert.deepEqual(ids(null), ['e', 'm']);
  assert.deepEqual(ids('2026-12-06'), ['e', 'm']);
  assert.deepEqual(ids('2026-12-07'), ['m']);
  assert.equal(noneLeft(posts, now), false);
  assert.equal(noneLeft([post('a', [went, over])], now), true);
  assert.equal(noneLeft([], now), false);
});

test('sourceLabel: 담은 코스의 칸은 근처 추천이라고 하지 않는다', () => {
  assert.deepEqual([sourceLabel('saved'), sourceLabel('suggested'), sourceLabel('suggested', true), sourceLabel('saved', true)], ['저장한 곳', '근처 추천', '같이 갈 곳', '저장한 곳']);
});

test('날짜: 선택지·표시·기본 제목', () => {
  const wed = new Date(2026, 11, 2, 10); // 2026-12-02 수
  const opts = courseDateOptions(wed);
  assert.deepEqual(opts.map((o) => o.label), ['정하지 않음', '오늘', '내일', '이번 토요일', '이번 일요일']);
  assert.deepEqual(opts.map((o) => o.value), [null, '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-06']);
  // 토요일이면 "이번 토요일" = 오늘이라 빼고, 일요일 = 내일이라 뺀다
  const sat = courseDateOptions(new Date(2026, 11, 5, 10));
  assert.deepEqual(sat.map((o) => o.label), ['정하지 않음', '오늘', '내일']);
  assert.equal(localDateString(new Date(2026, 0, 9)), '2026-01-09');
  assert.equal(formatCourseDate('2026-12-05', wed), '12월 5일 (토)');
  assert.equal(formatCourseDate('2027-01-01', wed), '2027년 1월 1일 (금)');
  assert.equal(formatCourseDate('2026-02-30', wed), null);
  assert.equal(formatCourseDate(null, wed), null);
  assert.equal(defaultCourseTitle(' 서울 성동구 '), '서울 성동구 코스');
  assert.equal([...defaultCourseTitle('가'.repeat(80))].length, 60);
});

test('saveCourseArgs: 제목 비면 기본 제목, 인원 범위 밖이면 null, stops 그대로', () => {
  const plan: CoursePlan = { transport: 'walk', stops: [parseCourseBody({ course: { stops: [stop()] } })!.stops[0]], missing: [], totalDistanceM: 0, taste: { applied: false, reason: 'none', summary: null } };
  const args = saveCourseArgs(plan, { title: '  ', region: '서울 성동구', date: '2026-12-05', partySize: 25 });
  assert.equal(args.p_title, '서울 성동구 코스');
  assert.equal(args.p_region_label, '서울 성동구');
  assert.equal(args.p_course_date, '2026-12-05');
  assert.equal(args.p_transport, 'walk');
  assert.equal(args.p_party_size, null);
  assert.equal(args.p_stops, plan.stops);
  assert.equal(saveCourseArgs(plan, { title: '데이트', region: '', date: null, partySize: 2 }).p_party_size, 2);
  assert.equal(saveCourseArgs(plan, { title: '데이트', region: '', date: null, partySize: 2 }).p_region_label, null);
});

const row = (o: Record<string, unknown> = {}) => ({
  id: 'c1', title: '성수 코스', region_label: '서울 성동구', course_date: '2026-12-05', transport: 'walk', party_size: 2,
  status: 'planned', total_distance_m: 300, created_at: '2026-12-02T00:00:00Z',
  course_stops: [
    { ...stop({ slot: 'cafe', leg_distance_m: 300 }), id: 's2', position: 1, reviews: [] },
    { ...stop(), id: 's1', position: 0, reviews: [{ id: 'r1', rating: 5, body: '좋아요', visited_at: '2026-12-05T03:00:00Z' }] },
  ],
  ...o,
});

test('toSavedCourse: 칸은 position 순, 후기 붙이기, 이상한 행은 null', () => {
  const c = toSavedCourse(row());
  assert.ok(c);
  assert.deepEqual(c.stops.map((s) => s.id), ['s1', 's2']);
  assert.deepEqual(c.stops[0].review, { rating: 5, body: '좋아요', visitedAt: '2026-12-05T03:00:00Z', bodyPublic: false });
  assert.equal(c.stops[1].review, null);
  assert.deepEqual(reviewProgress(c), { done: 1, total: 2 });
  assert.equal(toSavedCourse({ id: 'x' }), null);
  assert.equal(toSavedCourse(row({ status: 'weird' }))?.status, 'planned');
  // reviews 가 객체 하나로 와도 (unique 관계) 읽는다
  const single = toSavedCourse(row({ course_stops: [{ ...stop(), id: 's1', position: 0, reviews: { rating: 3, body: null } }] }));
  assert.equal(single?.stops[0].review?.rating, 3);
  assert.equal(toSavedCourses('nope').length, 0);
});

test('splitCourses: 다녀왔거나 날짜가 지나면 지난 코스, 다가오는 코스는 날짜 빠른 순', () => {
  const mk = (id: string, date: string | null, status: SavedCourse['status'] = 'planned', createdAt = '2026-12-01T00:00:00Z') =>
    toSavedCourse(row({ id, course_date: date, status, created_at: createdAt }))!;
  const now = new Date(2026, 11, 2, 10);
  const { upcoming, past } = splitCourses(
    [mk('later', '2026-12-10'), mk('none-old', null), mk('none-new', null, 'planned', '2026-12-02T00:00:00Z'), mk('soon', '2026-12-02'), mk('old', '2026-11-30'), mk('done', '2026-12-09', 'done')],
    now,
  );
  assert.deepEqual(upcoming.map((c) => c.id), ['soon', 'later', 'none-new', 'none-old']);
  assert.deepEqual(past.map((c) => c.id), ['done', 'old']);
});

test('checkReview·ratingStars', () => {
  assert.deepEqual(checkReview(null, '좋아요'), { ok: false, message: '별점을 골라 주세요.' });
  assert.deepEqual(checkReview(6, ''), { ok: false, message: '별점을 골라 주세요.' });
  assert.deepEqual(checkReview(4, '  '), { ok: true, rating: 4, body: null });
  assert.deepEqual(checkReview(5, ' 맛있어요 '), { ok: true, rating: 5, body: '맛있어요' });
  assert.equal(checkReview(5, '😀'.repeat(500)).ok, true);
  assert.equal(checkReview(5, 'a'.repeat(501)).ok, false);
  assert.equal(ratingStars(4), '★★★★☆');
  assert.equal(ratingStars(9), '★★★★★');
});

test('classifyCourseError', () => {
  assert.equal(classifyCourseError({ code: 'PGRST202', message: 'Could not find the function' }), 'unavailable');
  assert.equal(classifyCourseError({ code: '42P01', message: 'relation does not exist' }), 'unavailable');
  assert.equal(classifyCourseError({ code: '22023', message: 'LIMIT_EXCEEDED' }), 'limit');
  assert.equal(classifyCourseError({ code: 'P0002', message: 'NOT_FOUND' }), 'not_found');
  assert.equal(classifyCourseError({ code: '23514', message: 'violates check constraint' }), 'bad_request');
  assert.equal(classifyCourseError({ code: '22023', message: 'BAD_REQUEST' }), 'bad_request');
  assert.equal(classifyCourseError({ code: '42501', message: 'save_course: 로그인 필요' }), 'auth');
  assert.equal(classifyCourseError(new Error('network')), 'retry');
  assert.equal(classifyCourseError(null), 'retry');
});

test('placesClient.course: action 본문과 응답 파싱', async () => {
  const sent: unknown[] = [];
  const client = createPlacesClient({
    supabaseUrl: 'https://proj.supabase.co',
    anonKey: 'anon',
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true, course: { transport: 'walk', stops: [stop()], missing: ['cafe'], total_distance_m: 0 } }), { status: 200 });
    },
  });
  const r = await client.course(['p1'], ['lunch', 'cafe'], 'walk', 'token');
  assert.deepEqual(sent[0], { action: 'course', placeIds: ['p1'], slots: ['lunch', 'cafe'], transport: 'walk' });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.plan.stops.length, 1);
    assert.deepEqual(r.plan.missing, ['cafe']);
  }
  const noToken = await client.course(['p1'], ['lunch'], 'walk', null);
  assert.equal(noToken.ok, false);
});

test('2차: 취향 결과 파싱·안내, activated_at 읽기, 컬럼 없음이면 예전 select', async () => {
  const { selectCoursesWithFallback, COURSES_SELECT, COURSES_SELECT_LEGACY, tasteNotice } = await import('../course.ts');
  const plan = parseCourseBody({ course: { stops: [stop()], taste: { applied: true, reason: null, summary: '조용한 하루' } } });
  assert.deepEqual(plan?.taste, { applied: true, reason: null, summary: '조용한 하루' });
  const limited = parseCourseBody({ course: { stops: [], taste: { applied: false, reason: 'limit' } } });
  assert.equal(limited?.taste.reason, 'limit');
  assert.match(tasteNotice(limited!.taste) ?? '', /한도|횟수/);
  assert.equal(parseCourseBody({ course: { stops: [] } })?.taste.reason, 'none');
  assert.equal(tasteNotice({ applied: true, reason: null, summary: null }), null);

  assert.equal(toSavedCourse(row({ status: 'active', activated_at: '2026-12-02T03:00:00Z' }))?.activatedAt, '2026-12-02T03:00:00Z');
  const seen: string[] = [];
  const r = await selectCoursesWithFallback(async (sel) => {
    seen.push(sel);
    return sel === COURSES_SELECT ? { data: null, error: { code: '42703', message: 'column courses.activated_at does not exist' } } : { data: [], error: null };
  });
  assert.deepEqual(seen, [COURSES_SELECT, COURSES_SELECT_LEGACY]);
  assert.equal(r.error, null);
});

test('placesClient.course: 취향 문장을 보내고 결과를 읽는다', async () => {
  const sent: unknown[] = [];
  const client = createPlacesClient({
    supabaseUrl: 'https://proj.supabase.co',
    anonKey: 'anon',
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true, course: { transport: 'walk', stops: [stop()], missing: [], total_distance_m: 0, taste: { applied: true, reason: null, summary: '요약' } } }), { status: 200 });
    },
  });
  const r = await client.course(['p1'], ['lunch'], 'walk', 'token', '조용한 곳');
  assert.deepEqual(sent[0], { action: 'course', placeIds: ['p1'], slots: ['lunch'], transport: 'walk', taste: '조용한 곳' });
  assert.equal(r.ok && r.plan.taste.summary, '요약');
  await client.course(['p1'], ['lunch'], 'walk', 'token');
  assert.equal('taste' in (sent[1] as object), false);
});

// ---- 카테고리 없는 후보 안내
import { uncategorizedNotice } from '../course.ts';

test('uncategorizedNotice: 고른 후보 중 카테고리 없는 곳만 센다, 이름은 3곳까지', () => {
  const places = [
    { id: 'a', name: '국밥', category: '한식' },
    { id: 'b', name: '이름만', category: null },
    { id: 'c', name: '빈칸', category: '  ' },
    { id: 'd', name: '뺀 곳', category: null },
  ];
  assert.equal(uncategorizedNotice(places, ['a', 'b', 'c']), '카테고리가 없는 장소 2곳(이름만, 빈칸)은 코스에 넣지 못했어요. 내 장소에서 카테고리를 넣으면 다음에 함께 짤 수 있어요.');
  assert.equal(uncategorizedNotice(places, ['a']), null);
  const many = ['1', '2', '3', '4'].map((id) => ({ id, name: `곳${id}`, category: null }));
  assert.match(uncategorizedNotice(many, ['1', '2', '3', '4']) ?? '', /4곳\(곳1, 곳2, 곳3 외\)/);
});
