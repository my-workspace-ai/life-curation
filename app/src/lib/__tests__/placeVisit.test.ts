import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkVisitNote,
  classifyVisitError,
  codePointLength,
  describeVisitError,
  formatVisitedLabel,
  isVisited,
  optimisticVisit,
  setPlaceVisit,
  SET_PLACE_VISIT_RPC,
  visitFromRow,
  visitOf,
  VISIT_NOTE_MAX,
  withVisit,
} from '../placeVisit.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';

const place = (id: string | null, over: Partial<SavedPlace> = {}): SavedPlace => ({
  id,
  origin: 'ai',
  updatedAt: null,
  place_name: `장소 ${id}`,
  address: null,
  category: null,
  recommended_menu: [],
  mood: null,
  naver_map_url: null,
  kakao_map_url: null,
  lat: null,
  lng: null,
  visitedAt: null,
  visitNote: null,
  ...over,
});

const post = (places: SavedPlace[]): SavedPost => ({
  id: 'post-1',
  platform: 'youtube',
  sourceUrl: null,
  caption: '',
  thumbnailPath: null,
  thumbnailUrl: null,
  createdAt: null,
  places,
});

test('isVisited: visitedAt 이 있을 때만', () => {
  assert.equal(isVisited({ visitedAt: '2026-12-02T01:00:00Z' }), true);
  assert.equal(isVisited({ visitedAt: null }), false);
  assert.equal(isVisited({ visitedAt: '' }), false);
  assert.equal(isVisited({}), false);
});

test('codePointLength: 이모지·서로게이트 쌍은 한 글자', () => {
  assert.equal(codePointLength('맛있어요'), 4);
  assert.equal(codePointLength('😀😀'), 2);
  assert.equal('😀😀'.length, 4);
});

test('checkVisitNote: 공백만이면 null, 200자까지 허용, 넘으면 안내', () => {
  assert.deepEqual(checkVisitNote('   '), { ok: true, note: null });
  assert.deepEqual(checkVisitNote('  라떼가 진했어요 '), { ok: true, note: '라떼가 진했어요' });
  const max = '가'.repeat(VISIT_NOTE_MAX);
  assert.deepEqual(checkVisitNote(max), { ok: true, note: max });
  assert.equal(checkVisitNote(max + '가').ok, false);
  // 코드 포인트 기준: 이모지 200개는 UTF-16 길이 400 이어도 통과
  const emoji = '😀'.repeat(VISIT_NOTE_MAX);
  assert.equal(checkVisitNote(emoji).ok, true);
  assert.equal(checkVisitNote(emoji + '😀').ok, false);
  // 앞뒤 공백은 세지 않는다
  assert.equal(checkVisitNote(`  ${max}  `).ok, true);
});

test('formatVisitedLabel: 올해면 "12월 2일 다녀옴", 다른 해면 연도 포함, 읽을 수 없으면 "다녀옴"', () => {
  const now = new Date(2026, 11, 2, 12);
  assert.equal(formatVisitedLabel(new Date(2026, 11, 2, 9).toISOString(), now), '12월 2일 다녀옴');
  assert.equal(formatVisitedLabel(new Date(2025, 0, 15, 9).toISOString(), now), '2025년 1월 15일 다녀옴');
  assert.equal(formatVisitedLabel(null, now), '다녀옴');
  assert.equal(formatVisitedLabel('nope', now), '다녀옴');
});

test('withVisit: 해당 장소만 바꾸고, 없는 id 면 그대로', () => {
  const p = post([place('a'), place('b')]);
  const next = withVisit(p, 'b', { visitedAt: '2026-12-02T00:00:00Z', visitNote: '좋았어요' });
  assert.notEqual(next, p);
  assert.equal(next.places[0], p.places[0]);
  assert.equal(next.places[1].visitedAt, '2026-12-02T00:00:00Z');
  assert.equal(next.places[1].visitNote, '좋았어요');
  // 원본은 그대로 (되돌리기용)
  assert.equal(p.places[1].visitedAt, null);
  assert.equal(withVisit(p, 'zzz', { visitedAt: 'x', visitNote: null }), p);
  // 스냅샷으로 되돌리기
  const back = withVisit(next, 'b', visitOf(p.places[1]));
  assert.deepEqual(back.places[1], p.places[1]);
});

test('visitOf: 필드가 없으면 null', () => {
  assert.deepEqual(visitOf({}), { visitedAt: null, visitNote: null });
});

test('visitFromRow: 행·배열·빈 기록', () => {
  assert.deepEqual(visitFromRow({ id: 'a', visited_at: '2026-12-02T00:00:00Z', visit_note: '맛있어요' }), {
    visitedAt: '2026-12-02T00:00:00Z',
    visitNote: '맛있어요',
  });
  assert.deepEqual(visitFromRow([{ visited_at: null, visit_note: null }]), { visitedAt: null, visitNote: null });
  assert.deepEqual(visitFromRow({ visited_at: '2026-12-02T00:00:00Z', visit_note: '  ' }), {
    visitedAt: '2026-12-02T00:00:00Z',
    visitNote: null,
  });
  assert.equal(visitFromRow(null), null);
  assert.equal(visitFromRow({ id: 'a' }), null);
});

test('classifyVisitError: 코드·메시지로 분류', () => {
  assert.equal(classifyVisitError({ code: 'P0002', message: 'NOT_FOUND' }), 'not_found');
  assert.equal(classifyVisitError({ message: 'NOT_FOUND' }), 'not_found');
  assert.equal(classifyVisitError({ code: '22023', message: 'BAD_REQUEST' }), 'bad_request');
  assert.equal(
    classifyVisitError({ code: 'PGRST202', message: 'Could not find the function public.set_place_visit' }),
    'unavailable',
  );
  assert.equal(classifyVisitError({ code: '42883', message: 'function does not exist' }), 'unavailable');
  assert.equal(classifyVisitError({ message: 'Failed to fetch' }), 'retry');
  assert.equal(classifyVisitError(null), 'retry');
});

test('classifyVisitError: 세션 만료·권한 오류는 다시 로그인 안내 (retry 아님)', () => {
  assert.equal(classifyVisitError({ code: 'PGRST301', message: 'JWT expired' }), 'auth');
  assert.equal(classifyVisitError({ code: 'PGRST302', message: 'Anonymous access is disabled' }), 'auth');
  assert.equal(classifyVisitError({ code: '42501', message: 'set_place_visit: 로그인 필요' }), 'auth');
  assert.equal(classifyVisitError({ code: '42501', message: 'permission denied for function set_place_visit' }), 'auth');
  assert.equal(classifyVisitError({ message: 'invalid JWT: unable to parse or verify signature' }), 'auth');
  assert.equal(classifyVisitError({ message: 'set_place_visit: 로그인 필요' }), 'auth');
  // 함수가 없거나 장소가 없는 쪽이 먼저
  assert.equal(classifyVisitError({ code: 'P0002', message: 'NOT_FOUND' }), 'not_found');
});

test('setPlaceVisit: 세션 만료 응답은 auth', async () => {
  assert.deepEqual(
    await setPlaceVisit(async () => ({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } }), 'a', true, null),
    { ok: false, kind: 'auth' },
  );
});

test('describeVisitError: 오류 코드·서버 원문 없이 해요체 안내', () => {
  for (const kind of ['not_found', 'bad_request', 'unavailable', 'auth', 'retry'] as const) {
    const d = describeVisitError(kind);
    assert.ok(d.title.endsWith('요'), d.title);
    assert.doesNotMatch(d.title + d.message, /P0002|22023|PGRST|NOT_FOUND/);
  }
  assert.match(describeVisitError('unavailable').title, /곧/);
  assert.match(describeVisitError('auth').title, /로그인/);
});

test('setPlaceVisit: 인자 형태와 응답 행', async () => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const r = await setPlaceVisit(async (fn, args) => {
    calls.push({ fn, args });
    return { data: { id: 'a', visited_at: '2026-12-02T00:00:00Z', visit_note: null }, error: null };
  }, 'a', true, null);
  assert.deepEqual(calls, [{ fn: SET_PLACE_VISIT_RPC, args: { p_place_id: 'a', p_visited: true, p_note: null } }]);
  assert.deepEqual(r, { ok: true, visit: { visitedAt: '2026-12-02T00:00:00Z', visitNote: null } });
});

test('setPlaceVisit: 취소는 p_note 를 null 로 보낸다', async () => {
  let args: Record<string, unknown> = {};
  const r = await setPlaceVisit(async (_fn, a) => ((args = a), { data: { visited_at: null, visit_note: null }, error: null }), 'a', false, '남은 기록');
  assert.equal(args.p_note, null);
  assert.equal(args.p_visited, false);
  assert.deepEqual(r, { ok: true, visit: { visitedAt: null, visitNote: null } });
});

test('setPlaceVisit: 오류 분류, 예외는 retry, 행이 없으면 요청 상태로 갈음', async () => {
  assert.deepEqual(
    await setPlaceVisit(async () => ({ data: null, error: { code: 'P0002', message: 'NOT_FOUND' } }), 'a', true, null),
    { ok: false, kind: 'not_found' },
  );
  assert.deepEqual(
    await setPlaceVisit(async () => {
      throw new Error('network');
    }, 'a', true, null),
    { ok: false, kind: 'retry' },
  );
  const fixed = new Date('2026-12-02T03:00:00Z');
  assert.deepEqual(await setPlaceVisit(async () => ({ data: null, error: null }), 'a', true, '좋아요', () => fixed), {
    ok: true,
    visit: { visitedAt: fixed.toISOString(), visitNote: '좋아요' },
  });
});

test('가 봤어요를 지우면 예정일은 비우고 시듦의 기준은 그대로 둔다', async () => {
  const p = post([{ ...place('a'), visitedAt: '2026-11-01T00:00:00Z', visitNote: null, drawerOn: '2026-11-20', fadeFrom: '2026-10-01T00:00:00Z' }]);
  const before = visitOf(p.places[0]);
  const now = new Date('2026-12-02T00:00:00Z');
  const shown = withVisit(p, 'a', optimisticVisit(before, false, null, now)).places[0];
  assert.deepEqual([shown.visitedAt, shown.drawerOn, shown.fadeFrom], [null, null, '2026-10-01T00:00:00Z']);
  const r = await setPlaceVisit(async () => ({ data: { visited_at: null, visit_note: null, drawer_on: '2026-11-20', fade_from: '2026-10-01T00:00:00Z' }, error: null }), 'a', false, null);
  assert.ok(r.ok);
  const done = withVisit(p, 'a', { ...before, ...r.visit }).places[0];
  assert.deepEqual([done.drawerOn, done.fadeFrom], ['2026-11-20', '2026-10-01T00:00:00Z']);
  // 실패하면 바꾸기 전 값으로
  assert.deepEqual(withVisit(withVisit(p, 'a', optimisticVisit(before, false, null, now)), 'a', before).places[0], p.places[0]);
  // 서랍 열이 없는 서버의 응답에는 값이 없다
  const old = await setPlaceVisit(async () => ({ data: { visited_at: null, visit_note: null }, error: null }), 'a', false, null);
  assert.ok(old.ok && !('drawerOn' in old.visit));
  // 가 봤어요를 남기면 예정일을 비운다
  assert.equal(optimisticVisit(before, true, null, now).drawerOn, null);
});
