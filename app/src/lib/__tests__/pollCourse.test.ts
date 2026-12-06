import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrangeSaved, kindOfCategory as serverKind, TRANSPORT_RULES } from '../../../../supabase/functions/_shared/course.ts';
import type { CourseSlot, CourseStop } from '../course.ts';
import { classify } from '../placeKind.ts';
import type { OwnerPoll, PollOption, PollsFailure } from '../polls.ts';
import {
  addStop, anchorRequest, mergePool, openSlots,
  canLinkCourse, canSwap, clearCourseDraft, planDraft, draftPlanning, COURSE_DRAFT_TTL_MS, decidedCategory, DRAFT_ALONE, DRAFT_PLACE_COLUMNS, DRAFT_RADIUS_M, draftBounds, draftPool, draftRequest, dropStop, keepCourseDraft, kindOfCategory, linkCourse, manualStops, mergeDraft,
  nextAction, pollCourseArgs, readCourseDraft, sendCourse, swapStop, unconfirmedPlaces, worthPlanning,
} from '../pollCourse.ts';

const MAPS = { naver_map_url: 'https://map.naver.com/p/search/a', kakao_map_url: 'https://map.kakao.com/link/search/a' };
const opt = (o: Partial<PollOption> = {}): PollOption => ({ position: 0, votes: 1, place_id: 'd', place_name: '온실커피', address: null, category: '카페', lat: 37.5, lng: 127, ...MAPS, ...o });
const poll = (o: Partial<OwnerPoll> = {}): OwnerPoll => ({ id: 'p', title: 't', shareUrl: 'https://p.example/p/a', region: '성수', date: null, kind: null, createdAt: null, closesAt: null, purgeAt: null, closed: true, decided: 0, hidden: false, canReopen: false, removed: 0, voters: 1, options: [opt()], courseId: null, ...o });
const row = (id: string, category: string | null, o: Record<string, unknown> = {}) => ({ id, place_name: `곳 ${id}`, address: null, category, lat: 37.501, lng: 127, ...MAPS, origin: 'ai', visited_at: null, ...o });
const stop = (slot: CourseSlot, n: string, o: Partial<CourseStop> = {}): CourseStop => ({ slot, source: 'suggested', place_id: null, place_name: n, address: null, category: null, lat: 37.5, lng: 127.001, leg_distance_m: null, ...MAPS, ...o });
const bad = (code: PollsFailure['error']['code']): PollsFailure => ({ ok: false, error: { code, message: '' } });

test('종류와 거리 기준이 서버와 같다', () => {
  for (const c of ['카페', '커피,디저트', '한식', '이자카야', '와인바', '칵테일 바', '바베큐', '공원', '서울숲', '호텔 레스토랑', '', '  ', null, '양식 > 바', '소품샵', '전통시장', '이자카야', '펍', '맥주', '포장마차', '와인', '스타벅스', '소금빵', '베이글', '아이스크림', '수목원', '사찰', '영화관', '캠핑장', '미용실', '네일', '의류', '헬스장', '병원', '먹거리 식당', '시장통닭', '먹자골목 거리', '스테이크', '스파게티', '생태탕', '산', '글램핑', '대형마트', '이자카야/일식', '일식/이자카야', '양식/와인바', '카페, 와인바', '치킨/맥주', '와인 레스토랑', '스파이시 치킨', '패션후르츠', '카페/스테이', '한식/스테이', '찐빵', '전통시장·먹거리', '시장(먹거리)', '카페거리', '극장', '정원', '한옥마을', '휴양림', '축제']) assert.equal(kindOfCategory(c), serverKind(c), String(c));
  // 판정에 쓰는 정규식이 두 파일에서 글자까지 같다
  const regexes = (path: string) => [...readFileSync(new URL(path, import.meta.url), 'utf8').matchAll(/^(?:export )?const (BAR_STRONG|BAR_WEAK|MEAL_WORDS|KIND_SEPARATOR|LODGING_WORDS|CAFE_BRANDS|CAFE_WORDS|SIGHT_WORDS|SIGHT_WORD_END|ERRAND_WORDS) = (.+)$/gm)].map((m) => [m[1], m[2]]);
  const own = regexes('../placeKind.ts');
  assert.equal(own.length, 10);
  assert.deepEqual(own, regexes('../../../../supabase/functions/_shared/course.ts'));
  assert.equal(DRAFT_RADIUS_M, TRANSPORT_RULES.walk.legMaxM);
});

test('후보: 걸어갈 수 있고 안 가 본 곳만 가까운 순으로', () => {
  const rows = [
    row('far', '한식', { lat: 37.52 }), row('b', '한식', { lat: 37.505 }), row('a', '한식'), row('seen', '한식', { visited_at: '2026-12-01T00:00:00Z' }),
    row('bar', '와인바'), row('none', null), row('x', '한식', { lat: null }), row('d', '카페'), row('same', '카페', { place_name: '온실 커피' }), row('dup', '한식', { place_name: '곳 a', lat: 37.506 }), null,
  ];
  assert.deepEqual(draftPool(rows, opt()).map((c) => c.stop.place_id), ['a', 'b']);
  assert.equal(draftPool([row('u', '한식', { origin: 'user' })], opt())[0].manual, true);
  assert.equal(draftPool([row('n', '음식점', { origin: 'naver' })], opt())[0].manual, false);
  assert.match(draftPool([row('u', '한식', { naver_map_url: null })], opt())[0].stop.naver_map_url, /^https:\/\/map\.naver\.com\//);
  assert.deepEqual(draftPool(rows, opt({ lat: null, lng: null })), []);
  assert.equal(decidedCategory([row('d', '와인바')], opt()), '와인바');
  assert.equal(decidedCategory([], opt()), '카페');
  assert.equal(decidedCategory([row('d', '한식')], opt({ place_id: null })), '카페');
  const b = draftBounds({ lat: 37.5, lng: 127 });
  assert.ok(b.south < 37.487 && b.north > 37.513 && b.west < 126.984 && b.east > 127.016);
});

test('후보: 약속 날짜 전에 끝나는 곳과 다녀온 같은 이름을 뺀다', () => {
  const now = new Date('2026-12-04T16:00:00Z'); // 한국 12월 5일
  const rows = [
    row('over', '한식', { ends_on: '2026-12-04' }), row('today', '한식', { ends_on: '2026-12-05' }), row('later', '한식', { ends_on: '2026-12-31' }),
    row('went', '한식', { place_name: '국 밥', address: '서울 성동구 1', visited_at: '2026-12-01T00:00:00Z' }),
    row('same', '한식', { place_name: '국밥', address: '서울 성동구 2' }), row('other', '한식', { place_name: '국밥', address: '서울 광진구 2' }),
  ];
  const ids = (date: string | null) => draftPool(rows, opt(), date, now).map((c) => c.stop.place_id).sort();
  assert.deepEqual(ids(null), ['later', 'other', 'today']);
  assert.deepEqual(ids('2026-12-06'), ['later', 'other']);
  assert.deepEqual(draftPool([rows[3], row('same', '한식', { place_name: '국밥' })], opt(), null, now), []);
  assert.ok(DRAFT_PLACE_COLUMNS.split(',').includes('ends_on'));
});

test('요청: 저장 장소이면 같은 종류를 빼고 정한 곳을 맨 앞에', () => {
  const pool = draftPool([row('c2', '카페'), row('m', '한식'), row('s', '공원'), row('home', '한식', { origin: 'user' })], opt());
  assert.deepEqual(draftRequest(poll(), opt(), '카페', pool), { placeIds: ['d', 'm', 's'], slots: ['lunch', 'sight', 'cafe', 'dinner'] });
  // 종류를 모르거나 술집이면 정한 곳의 칸을 빼고 짠다
  assert.deepEqual(draftRequest(poll(), opt({ category: '와인바' }), '와인바', pool), { placeIds: ['d', 'c2', 'm', 's'], slots: ['lunch', 'sight', 'cafe'] });
  // 추천에서 고른 곳은 나머지만 짠다
  assert.deepEqual(draftRequest(poll(), opt({ place_id: null }), '카페', pool), { placeIds: ['c2', 'm', 's'], slots: ['lunch', 'sight', 'dinner'] });
  assert.equal(draftRequest(poll(), opt({ place_id: null }), '카페', []), null);
  assert.deepEqual(draftRequest(poll(), opt(), '카페', [])?.placeIds, ['d']);
  assert.equal(draftRequest(poll(), opt({ lat: null, lng: null }), '카페', pool), null);
  const many = Array.from({ length: 50 }, (_, i) => row(`m${i}`, '한식', { lat: 37.5 + i / 10_000 }));
  assert.equal(draftRequest(poll(), opt(), '카페', draftPool(many, opt()))?.placeIds.length, 30);
});

test('서버는 이 요청에서 정한 곳을 빼지 않는다', () => {
  // 식사로 정했고 다른 곳이 서로 멀어도 (정한 곳에서는 모두 1.5km 안)
  const decided = opt({ category: '한식' });
  const rows = [row('m', '한식'), row('c', '카페', { lat: 37.5125 }), row('s', '공원', { lat: 37.4875 }), row('c2', '카페', { lng: 127.015 })];
  const pool = draftPool(rows, decided);
  const req = draftRequest(poll(), decided, '한식', pool);
  assert.ok(req && !req.placeIds.includes('m'));
  const cand = [{ id: 'd', place_name: 'd', address: null, category: '한식', lat: 37.5, lng: 127 }, ...pool.map((c) => ({ id: c.stop.place_id as string, place_name: c.stop.place_name, address: null, category: c.stop.category, lat: c.stop.lat, lng: c.stop.lng }))].filter((c) => req.placeIds.includes(c.id));
  assert.ok(arrangeSaved(cand, req.slots, TRANSPORT_RULES.walk.legMaxM).some((c) => c?.id === 'd'));
});

test('초안에는 정한 곳이 반드시 들어 있다', () => {
  const planned = mergeDraft(poll(), opt({ category: '한식' }), [stop('cafe', 'c'), stop('lunch', '온실커피', { place_id: 'd', source: 'saved' })], []);
  assert.deepEqual(planned?.stops.map((s) => [s.slot, s.place_name]), [['lunch', '온실커피'], ['cafe', 'c']]);
  assert.equal(planned?.pinned, 'lunch');
  assert.equal(planned?.stops[0].leg_distance_m, null);
  assert.ok((planned?.stops[1].leg_distance_m ?? 0) > 80);
  const merged = mergeDraft(poll(), opt({ place_id: null }), [stop('lunch', 'a'), stop('cafe', '다른 카페'), stop('dinner', '온실 커피')], []);
  assert.deepEqual(merged?.stops.map((s) => s.place_name), ['a', '온실커피'], '같은 칸과 같은 가게는 정한 곳으로 바꾼다');
  const alone = mergeDraft(poll(), opt(), null, []);
  assert.deepEqual([alone?.stops.length, alone?.notice], [1, DRAFT_ALONE]);
  assert.equal(alone?.retry, false);
  const failed = mergeDraft(poll(), opt(), null, [], '한도');
  assert.deepEqual([failed?.notice, failed?.retry, failed?.stops.length], ['한도', true, 1]);
  assert.equal(mergeDraft(poll(), opt({ lat: null, lng: null }), null, []), null);
});

test('칸을 빼고 바꾼다. 정한 곳은 그대로', () => {
  const pool = draftPool([row('m1', '한식'), row('m2', '한식', { lat: 37.502, origin: 'user' })], opt());
  const d = mergeDraft(poll(), opt(), [stop('lunch', '추천집')], pool);
  assert.ok(d);
  assert.equal(dropStop(d, 'cafe'), d);
  assert.deepEqual(dropStop(d, 'lunch').stops.map((s) => s.place_name), ['온실커피']);
  assert.equal(dropStop(d, 'lunch').stops[0].leg_distance_m, null);
  assert.equal(canSwap(d, 'cafe'), false);
  assert.equal(swapStop(d, 'cafe'), d);
  const names: string[] = [];
  let x = d;
  for (let i = 0; i < 4; i++) { x = swapStop(x, 'lunch'); names.push(x.stops[0].place_name); }
  assert.deepEqual(names, ['곳 m1', '곳 m2', '추천집', '곳 m1'], '돌아가며 바꾼다');
  assert.equal(x.pool.length, 3);
  assert.equal(x.pool.find((c) => c.stop.place_id === 'm2')?.manual, true);
  assert.deepEqual(manualStops(d), []);
  assert.deepEqual(manualStops(swapStop(swapStop(d, 'lunch'), 'lunch')), [{ id: 'm2', name: '곳 m2' }]);
  assert.deepEqual(pollCourseArgs(poll(), d.stops, '2026-12-05'), { p_title: '성수 약속', p_region_label: '성수', p_course_date: '2026-12-05', p_transport: 'walk', p_party_size: null, p_stops: d.stops });
});

test('초안을 회원과 투표별로 기억한다', () => {
  const d = mergeDraft(poll(), opt(), null, []);
  assert.ok(d);
  keepCourseDraft('u:p:0', d, 0);
  assert.equal(readCourseDraft('u:p:0', 1), d);
  assert.equal(readCourseDraft('u2:p:0', 1), null);
  assert.equal(readCourseDraft('u:p:0', COURSE_DRAFT_TTL_MS), null);
  clearCourseDraft('u:p:0');
  assert.equal(readCourseDraft('u:p:0', 1), null);
});

test('코스 짜기는 나갔다 와도 한 번만 부른다', async () => {
  const d = mergeDraft(poll(), opt(), null, []);
  let calls = 0;
  let done: (v: typeof d) => void = () => undefined;
  const run = () => ((calls += 1), new Promise<typeof d>((r) => { done = r; }));
  const first = planDraft('k', run);
  assert.equal(planDraft('k', run), first);
  assert.equal(calls, 1);
  done(d);
  assert.equal(await first, d);
  assert.equal(draftPlanning('k'), null);
  assert.equal(readCourseDraft('k'), d);
  clearCourseDraft('k');
});

test('붙이기: 서버가 요구할 때만 한 번 묻는다', async () => {
  const asked: string[][] = [];
  let asks = 0;
  const run = (replies: Array<{ ok: true; poll: OwnerPoll } | PollsFailure>, answer: string[] | null) =>
    linkCourse(async (ids) => { asked.push(ids); return replies[asked.length - 1]; }, async () => { asks += 1; return answer; });
  assert.equal((await run([{ ok: true, poll: poll() }], null)).kind, 'linked');
  assert.equal(asks, 0);
  asked.length = 0;
  assert.equal((await run([bad('CONFIRM_REQUIRED'), { ok: true, poll: poll() }], ['x'])).kind, 'linked');
  assert.deepEqual(asked, [[], ['x']]);
  asked.length = 0;
  assert.equal((await run([bad('CONFIRM_REQUIRED')], null)).kind, 'declined');
  asked.length = 0;
  assert.equal((await run([bad('CONFIRM_REQUIRED')], [])).kind, 'failed', '어떤 장소인지 모르면 묻지 않는다');
  asked.length = 0;
  assert.equal((await run([bad('CONFIRM_REQUIRED'), bad('CONFIRM_REQUIRED')], ['x'])).kind, 'failed');
  assert.equal(asked.length, 2);
  asked.length = 0;
  await linkCourse(async (ids) => { asked.push(ids); return { ok: true, poll: poll() }; }, async () => null, ['h']);
  assert.deepEqual(asked, [['h']], '저장하기 전에 확인받은 장소를 함께 보낸다');
});

test('보내기: 저장한 뒤 붙이고, 붙이지 못해도 저장은 남는다', async () => {
  const course = { id: 'c', date: null, places: ['a'] };
  let links = 0;
  const run = (o: Partial<Parameters<typeof sendCourse>[0]> = {}) => sendCourse({
    save: async () => ({ kind: 'saved', course }), canLink: true, link: async () => ((links += 1), { ok: true, poll: poll({ courseId: 'c' }) }), ask: async () => null, here: () => true, ...o,
  });
  assert.equal((await run()).kind, 'linked');
  links = 0;
  assert.deepEqual(await run({ canLink: false }), { kind: 'saved', course, why: 'unsupported' });
  assert.deepEqual(await run({ here: () => false }), { kind: 'saved', course, why: 'left' }, '화면을 떠났으면 공개하지 않는다');
  assert.equal((await run({ save: async () => ({ kind: 'unsure' }) })).kind, 'not_saved');
  assert.equal(links, 0);
  assert.equal((await run({ link: async () => bad('NETWORK_ERROR') })).kind, 'link_failed');
  assert.deepEqual(await run({ link: async () => bad('CONFIG_MISSING') }), { kind: 'saved', course, why: 'unsupported' });
  assert.deepEqual(await run({ link: async () => bad('CONFIRM_REQUIRED') }), { kind: 'saved', course, why: 'declined' });
});

test('확인할 장소: 이 투표에서 이미 공개한 곳은 묻지 않는다', () => {
  const stops = [{ place_id: 'h', place_name: '집', address: 'x' }, { place_id: 'a', place_name: 'a', address: null }, { place_id: null, place_name: 'n', address: null }];
  const origins = [{ id: 'h', origin: 'user' }, { id: 'a', origin: 'ai' }];
  assert.deepEqual(unconfirmedPlaces(stops, origins, []), [{ id: 'h', name: '집' }]);
  assert.deepEqual(unconfirmedPlaces(stops, origins, [opt({ place_id: 'h', place_name: '집', address: 'x' })]), []);
  assert.deepEqual(unconfirmedPlaces(stops, origins, [opt({ place_id: 'h', place_name: '집', address: '고친 주소' })]).length, 1);
  assert.deepEqual(unconfirmedPlaces(stops, null, []), []);
});

test('지금 할 일은 하나다', () => {
  const c = { id: 'c', date: null };
  assert.equal(nextAction(poll(), opt(), null), 'draft');
  assert.equal(nextAction(poll(), opt(), undefined), 'check');
  assert.equal(nextAction(poll(), opt(), c), 'send');
  assert.equal(nextAction(poll({ courseId: 'c' }), opt(), c), 'open');
  assert.equal(nextAction(poll({ courseId: undefined }), opt(), null), 'announce');
  assert.equal(nextAction(poll(), opt({ lat: null }), null), 'announce');
  assert.equal(nextAction(poll({ hidden: true }), opt(), c), 'announce');
  assert.equal(canLinkCourse(poll({ shareUrl: null })), false);
});

const MORNING = new Date('2026-12-03T00:00:00Z');
test('정한 곳 주변: 저장한 곳이 없어도 부르고 종류를 모르면 투표의 종류로 채운다', () => {
  const r = anchorRequest(poll({ kind: 'cafe' }), opt(), null, [], '2026-12-05', MORNING)!;
  assert.deepEqual([r.placeIds, r.slots, r.anchor.category, r.anchor.place_id], [[], ['lunch', 'sight', 'cafe', 'dinner'], '카페', 'd']);
  assert.equal(anchorRequest(poll(), opt(), '파스타', [], null, MORNING)!.anchor.category, '파스타');
  assert.equal(anchorRequest(poll(), opt({ lat: null }), null, []), null);
});

test('정한 곳 주변: 저녁 약속이면 점심 칸을 뺀다', () => {
  const slots = (p: OwnerPoll, c: string | null, date: string | null, now = MORNING) => anchorRequest(p, opt(), c, [], date, now)!.slots.includes('lunch');
  assert.equal(slots(poll({ kind: 'bar' }), null, null), false);
  assert.equal(slots(poll({ kind: 'meal' }), '이자카야', null), false);
  assert.equal(slots(poll({ kind: 'meal' }), '한식', '2026-12-03'), true);
  assert.equal(slots(poll({ kind: 'meal' }), '한식', '2026-12-03', new Date('2026-12-03T07:00:00Z')), false);
  assert.equal(slots(poll({ kind: 'meal' }), '한식', '2026-12-04', new Date('2026-12-03T07:00:00Z')), true);
});

test('정한 곳 주변: 직접 추가한 곳은 보내지 않는다', () => {
  const pool = draftPool([row('a', '카페'), row('m', '한식', { origin: 'user' })], opt());
  assert.deepEqual(anchorRequest(poll(), opt(), '카페', pool, null, MORNING)!.placeIds, ['a']);
});

test('정한 곳 주변: 서버가 정한 칸에 두고 바꿀 곳과 빈 칸을 이어 준다', () => {
  const plan = { anchorSlot: 'dinner' as const, missing: ['sight' as const], alternatives: { cafe: [stop('cafe', '둘째 카페')], sight: [stop('sight', '공원')] } };
  const d = mergeDraft(poll(), opt({ place_id: null }), [stop('cafe', '첫 카페'), stop('dinner', '온실커피')], [], null, plan)!;
  assert.equal(d.pinned, 'dinner');
  assert.deepEqual(d.stops.map((s) => s.place_name), ['첫 카페', '온실커피']);
  assert.deepEqual(openSlots(d), ['sight']);
  const added = addStop(d, 'sight');
  assert.deepEqual(added.stops.map((s) => s.place_name), ['공원', '첫 카페', '온실커피']);
  assert.deepEqual(openSlots(added), []);
  // 다른 칸의 후보는 넣지 않고, 다시 누르면 처음 곳으로 돌아온다
  const swapped = swapStop(d, 'cafe');
  assert.equal(swapped.stops[0].place_name, '둘째 카페');
  assert.equal(swapStop(swapped, 'cafe').stops[0].place_name, '첫 카페');
});

test('정한 곳 주변: 같은 이름의 내 장소는 한 번만 후보로 둔다', () => {
  const pool = draftPool([row('a', '카페')], opt());
  const merged = mergePool(pool, { cafe: [stop('cafe', '곳 a', { place_id: 'a', source: 'saved' }), stop('cafe', '새 카페')] });
  assert.deepEqual(merged.map((x) => x.stop.place_name), ['곳 a', '새 카페']);
});

test('뺀 칸은 추가로 되살린다', () => {
  const pool = draftPool([row('m1', '한식'), row('c1', '카페', { origin: 'user' })], opt());
  const plan = { anchorSlot: 'dinner' as const, missing: [], alternatives: { cafe: [stop('cafe', '둘째 카페')] } };
  const d = mergeDraft(poll(), opt({ place_id: null }), [stop('cafe', '첫 카페'), stop('lunch', 'm1', { place_id: 'm1', source: 'saved' }), stop('dinner', '온실커피')], pool, null, plan)!;
  const names = (x: typeof d) => x.stops.map((s) => s.place_name);
  for (const slot of ['cafe', 'lunch'] as const) {
    const gone = dropStop(d, slot);
    assert.deepEqual(openSlots(gone), [slot]);
    assert.deepEqual(addStop(gone, slot).stops, d.stops, '거리와 순서까지 같다');
    assert.deepEqual(openSlots(addStop(gone, slot)), []);
  }
  // 두 칸을 빼도 각각 되살리고, 정한 곳은 빠지지 않는다
  const both = dropStop(dropStop(d, 'cafe'), 'lunch');
  assert.deepEqual([names(both), openSlots(both)], [['온실커피'], ['lunch', 'cafe']]);
  assert.deepEqual(names(addStop(addStop(both, 'cafe'), 'lunch')), names(d));
  assert.equal(dropStop(d, 'dinner'), d);
  assert.equal(dropStop(both, 'cafe'), both);
  // 되돌리기는 빼기 전 초안을 그대로 쓴다
  assert.deepEqual(openSlots(d), []);
  // 직접 추가한 곳은 되살려도 공개 확인을 받는다
  const manual = swapStop(swapStop(d, 'cafe'), 'cafe');
  const back = addStop(dropStop(manual, 'cafe'), 'cafe');
  assert.deepEqual(manualStops(back), manualStops(manual));
  // 다른 칸에만 넣을 수 있던 곳도 뺀 칸으로 돌아온다
  const odd = { ...d, pool: [{ kind: 'sight' as const, manual: false, stop: { ...stop('lunch', 'm1'), place_id: 'm1' } }] };
  assert.equal(addStop(dropStop(odd, 'lunch'), 'lunch').stops[0].place_name, 'm1');
});

test('종류: 술 이름, 펍, 사찰과 생태 음식, 스테이 카페도 서버와 같다', () => {
  const CASES = {
    meal: ['양꼬치/맥주', '물회/소주', '파전/막걸리', '우동/하이볼', '타파스/와인', '양식/와인', '와인/파스타', '수제버거 펍', '브런치 펍', '사찰요리', '사찰정식', '생태전골', '생태 매운탕', '식당/정원', '극장식 식당', '콘도그'],
    cafe: ['스테이, 카페', '한옥스테이 카페', '카페/맥주'],
    sight: ['미술관', '박물관', '전시', '뮤지엄', '아트센터', '사찰', '생태공원', '소극장', '정원', '수산시장/횟집'],
  };
  const NONE = ['맥주', '맥주/소주', '안주/맥주', '사케/하이볼', '가스트로펍', '음식점 > 펍', '펍/버거', '스테이', '숙소/카페', '콘도'];
  for (const [kind, list] of Object.entries(CASES)) for (const c of list) assert.deepEqual([kindOfCategory(c), serverKind(c)], [kind, kind], c);
  for (const c of NONE) assert.deepEqual([kindOfCategory(c), serverKind(c)], [null, null], c);
});

test('늦은 약속: 지난 칸을 요청하지 않고 만날 곳을 저녁에 두며, 더 넣을 칸이 없으면 짜지 않는다', () => {
  const late = poll({ planTime: '19:30', planDate: '2026-12-05' });
  const slots = anchorRequest(late, opt({ category: '한식' }), '한식', [], '2026-12-05', MORNING)!.slots;
  assert.ok(!slots.includes('lunch') && !slots.includes('cafe') && !slots.includes('sight'));
  const d = mergeDraft(late, opt({ place_id: null, category: '한식' }), [], [], null)!;
  assert.deepEqual(d.stops.map((x) => x.slot), ['dinner']);
  assert.equal(worthPlanning(late, opt({ category: '한식' }), '2026-12-05'), false);
  assert.equal(worthPlanning(late, opt({ category: '카페' }), '2026-12-05'), true);
  assert.equal(worthPlanning(poll({ planTime: '12:00', planDate: '2026-12-05' }), opt({ category: '한식' }), '2026-12-05'), true);
  assert.equal(worthPlanning(poll(), opt({ category: '한식' }), '2026-12-05'), true);
});

test('종류: 네이버 지도 업종(mcidName) 이름', () => {
  const CASES: Record<string, Array<string>> = {
    bar: ['BAR', 'bar', ' BAR '],
    sight: ['여행', '여행,명소', '문화,예술', '스포츠,레저'],
    cafe: ['카페', '카페,디저트', '카페, 디저트'],
    meal: ['음식점'],
  };
  for (const [kind, list] of Object.entries(CASES)) for (const c of list) assert.equal(classify(c), kind, c);
  for (const c of ['숙박', '생활,편의', '교육,학문', '공공,사회기관', '금융,보험', '자동차', '병원,의료', '기타']) assert.equal(classify(c), null, c);
  // 코스 칸에는 술집을 넣지 않는다
  assert.equal(kindOfCategory('BAR'), null);
  assert.equal(kindOfCategory('여행'), 'sight');
  // 네이버 이름이 아닌 말은 낱말 판정 그대로
  assert.equal(classify('여행 카페'), 'cafe');
  assert.equal(classify('한식'), 'meal');
});

test('네이버 업종 표는 앱과 서버가 같게 분류한다', () => {
  const keys = (path: string) => {
    const src = readFileSync(new URL(path, import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('const NAVER_KIND'), src.indexOf('};', src.indexOf('const NAVER_KIND')));
    return [...body.matchAll(/^\s+['"]?([^'":]+)['"]?:/gm)].map((m) => m[1]);
  };
  const own = keys('../placeKind.ts');
  assert.deepEqual(own, keys('../../../../supabase/functions/_shared/course.ts'));
  assert.ok(own.length > 10);
  for (const c of [...own, 'bar', '카페 / 디저트', '생활 · 편의', '여행, 명소']) assert.equal(kindOfCategory(c), serverKind(c), c);
});
