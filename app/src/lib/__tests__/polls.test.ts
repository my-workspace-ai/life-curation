import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  addPick, areaNotice, courseStopOf, createReadyCache, newRequestId, clearPollDraft, keepPollDraft, pinnedCandidates, putHandoffPlaces, putHandoffPrompt, readPollDraft, takeHandoffPlaces, takeHandoffPrompt, withPinned, createPollsClient, dateChoices, describePollsFailure, EMPTY_CONDITIONS, leaders, manualNames, mergeConditions, optionsPayload, parseNotice,
  candidateLine, pollStatus, regionChoices, removePick, savedIds, syncSaved, shareMessage, swapPick, toCandidate, toOwnerPoll, withPollsAuth, type Candidate, type PollOption,
} from '../polls.ts';
import { palettes } from '../../theme/tokens.ts';

const MAPS = { naver_map_url: 'https://map.naver.com/p/search/a', kakao_map_url: 'https://map.kakao.com/link/search/a' };
const cand = (n: string, o: Partial<Candidate> = {}): Candidate => ({ source: 'saved', place_id: `id-${n}`, place_name: n, address: null, category: null, lat: null, lng: null, ...MAPS, reason: '', manual: false, sig: null, ...o });
const opt = (position: number, votes: number, o: Partial<PollOption> = {}): PollOption => ({ position, votes, place_id: null, place_name: `집${position}`, address: null, category: null, lat: 37, lng: 127, ...MAPS, ...o });

test('후보 응답: 지도 주소가 다르거나 보낼 수 없는 후보는 버린다', () => {
  assert.equal(toCandidate({ ...cand('a'), naver_map_url: 'https://evil.example' }), null);
  assert.equal(toCandidate({ ...cand('a'), place_id: null }), null);
  assert.equal(toCandidate({ ...cand('a'), source: 'suggested' }), null);
  assert.equal(toCandidate({ ...cand('a'), source: 'suggested', lat: 1, lng: 2, sig: '1.a' })?.place_id, null);
  assert.equal(toCandidate({ ...cand('a'), source: 'suggested', lat: 1, lng: 2 }), null, '서명 없는 검색 결과는 보낼 수 없다');
  assert.equal(toCandidate(cand('a', { manual: true }))?.manual, true);
  const far = toCandidate({ ...cand('a'), outside: true, reason: '조용해요' });
  assert.ok(far);
  assert.equal(candidateLine(far), '조금 떨어진 곳 · 조용해요');
  assert.equal(candidateLine({ ...far, reason: '' }), '조금 떨어진 곳');
  const near = toCandidate({ ...cand('a'), outside: 'true', reason: '조용해요' });
  assert.ok(near && !('outside' in near));
  assert.equal(candidateLine(near), '조용해요');
});

test('투표 만들기는 저장 장소의 id만 보낸다', () => {
  assert.deepEqual(optionsPayload([cand('a'), cand('b', { place_id: null, lat: 1, lng: 2, sig: '1.a' })]), [
    { place_id: 'id-a' }, { place_name: 'b', address: null, category: null, lat: 1, lng: 2, sig: '1.a' },
  ]);
  assert.deepEqual(manualNames([cand('a'), cand('집', { manual: true })]), ['집']);
});

test('후보 빼기·바꾸기·더하기', () => {
  const p = { picked: [cand('a'), cand('b')], spares: [cand('c')] };
  assert.deepEqual(swapPick(p, 0).picked.map((c) => c.place_name), ['c', 'b']);
  assert.deepEqual(swapPick(p, 0).spares.map((c) => c.place_name), ['a']);
  assert.deepEqual(removePick(p, 1).spares.map((c) => c.place_name), ['c', 'b']);
  assert.deepEqual(addPick(p).picked.map((c) => c.place_name), ['a', 'b', 'c']);
  assert.equal(swapPick({ ...p, spares: [] }, 0).picked[0].place_name, 'a');
  assert.equal(removePick(p, 9), p);
  const full = { picked: ['1', '2', '3', '4', '5'].map((n) => cand(n)), spares: [cand('x')] };
  assert.equal(addPick(full), full);
});

test('조건 칩', () => {
  assert.deepEqual(regionChoices(['서울 성동구 성수동', '서울 성동구 1', '경기 성남시 분당구 1', null, '어딘가']), ['성동구', '분당구']);
  const now = new Date('2026-12-02T01:00:00Z');
  assert.ok(dateChoices(null, new Date('2026-12-02T16:00:00Z')).some((o) => o.label === '오늘' && o.value === '2026-12-03'));
  assert.deepEqual(mergeConditions({ region: '성수', date: null, kind: 'cafe', keyword: null }, { region: null, date: '2026-12-05', kind: 'meal', keyword: null }), { region: '성수', date: '2026-12-05', kind: 'meal', keyword: null });
  assert.ok(dateChoices('2026-12-24', now).some((o) => o.value === '2026-12-24' && o.label === '12월 24일 (목)'));
  assert.equal(dateChoices('2026-12-05', now).filter((o) => o.value === '2026-12-05').length, 1);
  assert.equal(parseNotice(true, null, { ...EMPTY_CONDITIONS, region: '성수' }), null);
  assert.match(parseNotice(true, null, EMPTY_CONDITIONS) ?? '', /동네/);
  assert.match(parseNotice(false, 'limit', EMPTY_CONDITIONS) ?? '', /직접/);
  assert.match(parseNotice(false, 'unclear', EMPTY_CONDITIONS) ?? '', /직접/);
});

test('지역 칩: 여러 도시에 있는 이름은 시·도를 붙인다', () => {
  assert.deepEqual(regionChoices(['부산 중구 남포동', '대전광역시 동구 1', '경기도 광주시 1', '서울 성동구 1']), ['경기 광주시', '대전 동구', '부산 중구', '성동구'].sort((a, b) => a.localeCompare(b, 'ko')));
});

test('읽지 못한 날짜와 반영하지 않는 말, 어느 지역인지 알린다', () => {
  const c = { ...EMPTY_CONDITIONS, region: '성수' };
  assert.match(parseNotice(true, null, c, { dateMissed: true, dateRange: false, ignored: [] }) ?? '', /날짜/);
  assert.match(parseNotice(true, null, c, { dateMissed: false, dateRange: false, ignored: ['조용한', '4명'] }) ?? '', /조용한, 4명/);
  assert.match(parseNotice(true, null, EMPTY_CONDITIONS, { dateMissed: true, dateRange: false, ignored: ['4명'] }) ?? '', /동네.*날짜.*4명/);
  assert.equal(parseNotice(true, null, c, { dateMissed: false, dateRange: false, ignored: [] }), null);
  assert.match(parseNotice(true, null, { ...c, date: '2026-12-05' }, { dateMissed: false, dateRange: true, ignored: [] }) ?? '', /첫날\(12월 5일/);
  assert.match(areaNotice('서울 중구') ?? '', /서울 중구/);
  assert.equal(areaNotice(null), null);
});

test('문장은 홈에서 넘긴 것만 한 번 실행한다', () => {
  assert.equal(takeHandoffPrompt(0), null);
  putHandoffPrompt(' 성수 맛집 ', 1000);
  assert.equal(takeHandoffPrompt(2000), '성수 맛집');
  assert.equal(takeHandoffPrompt(2000), null);
  putHandoffPrompt('성수', 0);
  assert.equal(takeHandoffPrompt(10 * 60_000), null, '오래된 문장은 실행하지 않는다');
  // 외부 딥링크의 text 파라미터로 Claude를 호출하지 않는다
  const screen = readFileSync(new URL('../../app/poll/new.tsx', import.meta.url), 'utf8');
  assert.ok(!/useLocalSearchParams/.test(screen));
});

test('둘 다 찜한 곳은 앱 안에서 id만 넘기고 내용은 본인 장소에서 읽는다', () => {
  putHandoffPrompt('성수', 0);
  putHandoffPlaces(['1', '2', '3', '4', '5', '6'], 0);
  assert.equal(takeHandoffPrompt(1), null, '마지막에 넘긴 것만 남는다');
  assert.deepEqual(takeHandoffPlaces(1), ['1', '2', '3', '4', '5']);
  assert.deepEqual(takeHandoffPlaces(2), []);
  putHandoffPlaces(['1'], 0);
  assert.deepEqual(takeHandoffPlaces(10 * 60_000), []);
  const row = (id: string, o: object = {}) => ({ id, place_name: `집 ${id}`, address: '서울 성동구', category: null, lat: null, lng: null, ...MAPS, origin: 'ai', ...o });
  const list = pinnedCandidates([row('b', { origin: 'user' }), row('a', { kakao_map_url: null }), row('c', { place_name: '집a' })], ['a', 'x', 'b', 'c']);
  assert.deepEqual(list.map((c) => [c.place_id, c.manual, c.source]), [['a', false, 'saved'], ['b', true, 'saved']], '없는 장소와 같은 가게는 뺀다');
  assert.ok(list[0].kakao_map_url.startsWith('https://map.kakao.com/'));
  // 네이버 지도 리스트에서 가져온 곳은 AI 장소처럼 자동 채우기 대상이다 (직접 넣은 곳 = origin 'user' 만)
  assert.equal(pinnedCandidates([row('n', { origin: 'naver' })], ['n'])[0].manual, false);
  assert.equal(pinnedCandidates([row('o', { origin: null })], ['o'])[0].manual, false);
  assert.deepEqual(pinnedCandidates(null, ['a']), []);
});

test('넘겨받은 장소를 앞에 넣고 겹치는 추천은 뺀다', () => {
  const pins = [cand('a'), cand('b', { address: '서울' })];
  const p = withPinned(pins, { picked: [cand('a'), cand('c'), cand('d'), cand('e'), cand('f')], spares: [cand('B', { place_id: 'other', address: '서울' }), cand('g')] });
  assert.deepEqual(p.picked.map((c) => c.place_name), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(p.spares.map((c) => c.place_name), ['f', 'g']);
  assert.deepEqual(withPinned([], { picked: [cand('c')], spares: [] }).picked.length, 1);
});

test('고르던 후보는 같은 회원에게 30분만 남는다', () => {
  const d = { text: '성수', conditions: EMPTY_CONDITIONS, picks: { picked: [cand('a')], spares: [] }, area: null, region: { label: '성수', sig: 's' }, kakao: 'ok' as const, requestId: 'r' };
  keepPollDraft('u', d, 0);
  assert.equal(readPollDraft('u', 1), d);
  assert.equal(readPollDraft('other', 1), null);
  assert.equal(readPollDraft(null, 1), null);
  assert.equal(readPollDraft('u', 30 * 60_000), null);
  clearPollDraft();
  assert.equal(readPollDraft('u', 1), null);
});

test('요청 id는 uuid v4', () => {
  assert.match(newRequestId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(newRequestId(), newRequestId());
});

test('준비 상태는 로그인 없이 확인하고 요청 id를 함께 보낸다', async () => {
  const sent: Array<{ body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const c = createPollsClient({ supabaseUrl: 'https://x.supabase.co', anonKey: 'k', fetch: async (_u, init) => {
    sent.push({ body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return json({ ok: true, ready: true });
  } });
  const r = await c.status();
  assert.equal(r.ok && r.ready, true);
  assert.equal(sent[0].headers.Authorization, undefined);
  await c.create(EMPTY_CONDITIONS, { label: '성수', sig: '1.a' }, [], [], 'rid', 't');
  assert.deepEqual(sent[1].body.region, { label: '성수', sig: '1.a' });
  assert.equal(sent[1].body.requestId, 'rid');
  assert.equal(toOwnerPoll({ id: 'p', title: 't', region: '성수', can_reopen: true, removed: 2 })?.canReopen, true);
  assert.equal(toOwnerPoll({ id: 'p', title: 't', region: '성수', removed: 2 })?.removed, 2);
});

test('추천 응답에 서명한 지역이 없으면 투표를 만들 수 없으므로 실패로 본다', async () => {
  const client = (region: unknown) => createPollsClient({ supabaseUrl: 'https://x.supabase.co', anonKey: 'k', fetch: async () => json({ ok: true, candidates: [], spares: [], region }) });
  const ok = await client({ label: '성수', sig: '1.a' }).recommend(EMPTY_CONDITIONS, 't');
  assert.deepEqual(ok.ok && ok.region, { label: '성수', sig: '1.a' });
  for (const bad of [undefined, '성수', { label: '성수' }, { label: ' ', sig: '1.a' }]) assert.equal((await client(bad).recommend(EMPTY_CONDITIONS, 't')).ok, false);
});

test('준비 상태를 잠시 기억하고, 일시 장애에는 마지막 상태를 쓴다', async () => {
  let now = 0;
  let calls = 0;
  let next: { ok: true; ready: boolean } | { ok: false; error: { code: 'SERVICE_UNAVAILABLE' | 'NOT_DEPLOYED'; message: string } } = { ok: true, ready: true };
  const cache = createReadyCache(async () => { calls += 1; return next; }, () => now);
  assert.equal(cache.last(), false);
  assert.equal(await cache.check(), true);
  assert.equal(await cache.check(), true);
  assert.equal(calls, 1);
  now += 5 * 60_000;
  next = { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: '' } };
  assert.equal(await cache.check(), true);
  next = { ok: false, error: { code: 'NOT_DEPLOYED', message: '' } };
  assert.equal(await cache.check(), false);
  await cache.check();
  assert.equal(calls, 3);
  now += 30_000;
  next = { ok: true, ready: true };
  assert.equal(await cache.check(), true);
});

test('결과와 공유 문구', () => {
  assert.deepEqual(leaders([opt(0, 0), opt(1, 0)]), []);
  assert.deepEqual(leaders([opt(0, 2), opt(1, 2), opt(2, 1)]).map((o) => o.position), [0, 1]);
  const base = { closed: false, decided: null, hidden: false, voters: 0, options: [opt(0, 0)] };
  assert.match(pollStatus(base), /아직/);
  assert.match(pollStatus({ ...base, closed: true, decided: 0 }), /집0/);
  assert.match(pollStatus({ ...base, hidden: true }), /신고/);
  assert.equal(shareMessage({ title: 't', shareUrl: null }), null);
  const msg = shareMessage({ title: '성수 어디로 갈까요?', shareUrl: 'https://p.example/p/abc' }) ?? '';
  assert.equal(msg, '시들기 전에, 같이 가요 🌷\n\n성수 어디로 갈까요?\n가고 싶은 곳을 모두 골라 주세요. 앱이나 로그인 없이 투표할 수 있어요.\n\nhttps://p.example/p/abc');
});

test('정해진 곳을 코스 한 칸으로', () => {
  const p = { kind: null };
  const stop = courseStopOf(p, opt(0, 1, { category: '카페' }));
  assert.equal(stop?.slot, 'cafe');
  assert.equal(stop?.source, 'suggested');
  const slot = (kind: Parameters<typeof courseStopOf>[0]['kind'], category: string | null) => courseStopOf({ kind }, opt(0, 1, { category }))?.slot;
  for (const c of ['미술관', '박물관', '전시', '뮤지엄', '아트센터']) assert.deepEqual([slot(null, c), slot('meal', c), slot('cafe', c)], ['sight', 'sight', 'sight'], c);
  assert.deepEqual([slot('sight', null), slot('cafe', '한식'), slot('cafe', '이자카야'), slot(null, '한식'), slot(null, null)], ['sight', 'cafe', 'dinner', 'dinner', 'dinner']);
  assert.equal(courseStopOf(p, opt(0, 1, { lat: null, lng: null })), null);
});

test('투표 응답 해석: 링크는 https 또는 로컬만', () => {
  const raw = { id: 'p', title: 't', region: '성수', share_url: 'javascript:alert(1)', options: [{ ...opt(1, 3) }, { ...opt(0, 1) }, { bad: 1 }] };
  const p = toOwnerPoll(raw);
  assert.equal(p?.shareUrl, null);
  assert.deepEqual(p?.options.map((o) => o.position), [0, 1]);
  assert.equal(toOwnerPoll({ ...raw, share_url: 'https://a.b/p/x' })?.shareUrl, 'https://a.b/p/x');
  assert.equal(toOwnerPoll({ id: 1 }), null);
});

const client = (res: () => Response | Promise<Response>) => createPollsClient({ supabaseUrl: 'https://x.supabase.co', anonKey: 'k', fetch: async () => res() });
const json = (o: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers });

test('클라이언트 오류 분류', async () => {
  const code = async (r: () => Response | Promise<Response>) => { const x = await client(r).mine('t'); return x.ok ? 'ok' : x.error.code; };
  assert.equal(await code(() => json({ ok: false, error: { code: 'RATE_LIMITED', message: 'm' } }, 429)), 'RATE_LIMITED');
  assert.equal(await code(() => json({ message: 'not found' }, 404)), 'NOT_DEPLOYED');
  assert.equal(await code(() => new Response('<html>', { status: 200 })), 'INVALID_RESPONSE');
  assert.equal(await code(() => Promise.reject(new Error('net'))), 'NETWORK_ERROR');
  assert.equal(await code(() => json({ ok: true, polls: [] })), 'ok');
  const r = await client(() => json({ ok: true })).mine(null);
  assert.equal(r.ok ? '' : r.error.code, 'AUTH_REQUIRED');
  assert.equal(describePollsFailure({ ok: false, error: { code: 'RATE_LIMITED', message: '3분 뒤에' } }).message, '3분 뒤에');
});

test('세션이 만료됐으면 새로 고쳐 한 번만 다시 부른다', async () => {
  const seen: Array<string | null> = [];
  const r = await withPollsAuth(async (t) => {
    seen.push(t);
    return t === 'new' ? { ok: true as const } : { ok: false as const, error: { code: 'AUTH_REQUIRED' as const, message: '' } };
  }, { getAccessToken: async () => 'old', refreshAccessToken: async () => 'new' });
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ['old', 'new']);
});

// ---- 웹 투표 페이지 (web/poll/public) ----
const web = (f: string) => readFileSync(new URL(`../../../../web/poll/public/${f}`, import.meta.url), 'utf8');

test('웹 색은 앱 토큰과 같다', () => {
  const [light, dark] = web('style.css').split('@media (prefers-color-scheme: dark)');
  for (const [css, p] of [[light, palettes.light], [dark, palettes.dark]] as const) {
    const vars = [...css.matchAll(/--(\w+):\s*([^;]+);/g)];
    assert.ok(vars.length >= 13);
    for (const [, name, value] of vars) assert.equal(value.trim(), p[name as keyof typeof p], name);
  }
});

test('웹: 처리방침 링크와 사실대로 적은 고지', () => {
  const js = web('app.js');
  assert.match(js, /\/privacy/);
  assert.ok(!/되돌릴 수 없게/.test(js));
  assert.ok(!/지나면 투표와 함께 지워요/.test(js));
  const page = web('privacy.html');
  assert.match(page, /noindex/);
  assert.ok(!/<script/.test(page));
  const policy = 'https://github.com/my-workspace-ai/life-curation/blob/redesign/expo-supabase/docs/privacy.md';
  assert.ok(page.includes(`<a href="${policy}" target="_blank" rel="noopener noreferrer">`));
  assert.ok(js.includes(`href: '${policy}', target: '_blank', rel: 'noopener noreferrer'`));
  assert.match(js, /href: '\/privacy', target: '_blank', rel: 'noopener noreferrer'/);
  // 브라우저는 sandbox 지시어가 있을 때만 새 창을 막는다
  assert.ok(!/sandbox|navigate-to/.test(web('_headers')));
  assert.match(web('style.css'), /\.links \{[^}]*flex-wrap: wrap/);
});

test('웹: HTML 문자열 삽입·인라인 스크립트·색인을 쓰지 않는다', () => {
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(web('app.js')));
  const html = web('index.html');
  assert.ok(!/<script(?![^>]*src=)/.test(html));
  assert.match(html, /noindex/);
  const headers = web('_headers');
  assert.match(headers, /default-src 'none'/);
  assert.match(headers, /X-Robots-Tag: noindex/);
  assert.match(headers, /Referrer-Policy: no-referrer/);
  assert.ok(!/unsafe/.test(headers));
  const api = /'(https:\/\/[^/']+)/.exec(web('config.js'))?.[1];
  assert.ok(headers.includes(`connect-src ${api};`));
});

test('저장 장소 후보를 다시 읽은 내용으로 맞추고 지운 곳을 뺀다', () => {
  const p = { picked: [cand('a', { reason: '이유' }), cand('b'), cand('k', { source: 'suggested', place_id: null })], spares: [cand('c')] };
  assert.deepEqual(savedIds(p), ['id-a', 'id-b', 'id-c']);
  const { picks, gone } = syncSaved(p, [{ id: 'id-a', place_name: '새 이름', address: '서울', category: null, lat: null, lng: null, naver_map_url: null, kakao_map_url: null, origin: 'user' }]);
  assert.deepEqual(picks.picked.map((c) => [c.place_name, c.manual, c.reason]), [['새 이름', true, '이유'], ['k', false, '']]);
  assert.deepEqual([picks.spares, gone], [[], ['b']]);
});

test('준비 확인이 늦으면 마지막 상태로 정하고 빠르면 결과를 기다린다', async () => {
  const slow = createReadyCache(() => new Promise(() => undefined));
  assert.equal(await slow.soon(5), false);
  const fast = createReadyCache(async () => ({ ok: true, ready: true }));
  assert.equal(await fast.soon(1000), true);
});

test('코스 붙이기: course_id 가 없는 서버를 구분하고 요청을 보낸다', async () => {
  const raw = { id: 'p', title: 't', region: '성수', options: [] };
  assert.equal('courseId' in (toOwnerPoll(raw) ?? {}), false);
  assert.equal(toOwnerPoll({ ...raw, course_id: null })?.courseId, null);
  assert.equal(toOwnerPoll({ ...raw, course_id: 'c' })?.courseId, 'c');
  const sent: unknown[] = [];
  const client = createPollsClient({ supabaseUrl: 'https://x.example', anonKey: 'k', fetch: async (_u, init) => { sent.push(JSON.parse(String(init.body))); return new Response(JSON.stringify({ ok: true, poll: { ...raw, course_id: 'c' } })); } });
  const r = await client.course('p', 'c', ['id-a'], 'token');
  assert.equal(r.ok && r.poll.courseId, 'c');
  await client.course('p', null, [], 'token');
  assert.deepEqual(sent, [{ action: 'course', pollId: 'p', courseId: 'c', confirmedPlaceIds: ['id-a'] }, { action: 'course', pollId: 'p', courseId: null, confirmedPlaceIds: [] }]);
  await client.link('p', 'c', 't');
  assert.deepEqual(sent[2], { action: 'link', pollId: 'p', courseId: 'c' });
});
