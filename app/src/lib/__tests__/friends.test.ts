import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  checkNickname, classifyFriendError, describeFriendError, formatInviteCode, INVITE_PAGE, inviteLink, inviteMessage, mutualLabel, nextRevealLabel, parseCandidates, parseConfirm, withFriendAuth,
  parseFriendState, parseInvite, parseInviteCode, parseOverlaps, planMessage, planPlaceIds, refreshOrClear, withTimeout,
} from '../friends.ts';

const CODE = '0A1B2C3D4E5F6G7H';

test('초대 코드: 붙여 넣은 메시지 전체, 딥링크, 손으로 적은 값에서 찾는다', () => {
  assert.equal(parseInviteCode(CODE), CODE);
  assert.equal(parseInviteCode('0a1b-2c3d-4e5f-6g7h'), CODE);
  assert.equal(parseInviteCode(' 0A1B 2C3D 4E5F 6G7H '), CODE);
  assert.equal(parseInviteCode(inviteMessage(CODE)), CODE);
  assert.equal(parseInviteCode(`lifecuration://friends/join?code=${CODE}`), CODE);
  // 헷갈리는 글자는 바꿔 읽는다 (O → 0, I·L → 1)
  assert.equal(parseInviteCode('OAIB-2C3D-4E5F-6G7H'), CODE);
});

test('초대 코드: 길이가 다르거나 쓰지 않는 글자면 null', () => {
  for (const v of ['', '0A1B', `${CODE}X`, '0A1B-2C3D-4E5F-6G7U', 'https://youtu.be/abcdefghijk', null as unknown as string]) assert.equal(parseInviteCode(v), null);
});

test('초대 코드 표시와 공유 문구', () => {
  assert.equal(formatInviteCode(CODE), '0A1B-2C3D-4E5F-6G7H');
  const m = inviteMessage(CODE);
  assert.ok(m.startsWith('시들기 전에, 같이 가요'));
  assert.ok(!m.includes('lifecuration://'));
  assert.ok(m.includes(`${INVITE_PAGE}#0A1B-2C3D-4E5F-6G7H`));
  assert.match(m, /설정 > 둘 다 찜한 곳 > 초대 코드 입력/);
  assert.match(m, /48시간 안에 한 사람만/);
});

test('초대 글: 통째로, 링크만, 링크를 뺀 글만, 예전 글 모두 같은 코드를 읽는다', () => {
  const m = inviteMessage(CODE);
  assert.equal(parseInviteCode(m), CODE);
  assert.equal(parseInviteCode(inviteLink(CODE)), CODE);
  assert.equal(parseInviteCode(`${INVITE_PAGE}#${CODE}`), CODE);
  assert.equal(parseInviteCode(`${INVITE_PAGE}#${CODE.toLowerCase()}\n보내요`), CODE);
  assert.equal(parseInviteCode(m.replace(inviteLink(CODE), '')), CODE);
  // 링크가 잘렸어도 글의 코드로 읽는다
  assert.equal(parseInviteCode(m.replace(inviteLink(CODE), `${INVITE_PAGE}#0A1B`)), CODE);
  assert.equal(parseInviteCode(INVITE_PAGE), null);
  assert.equal(parseInviteCode(`${INVITE_PAGE}#0A1B`), null);
  const old = ['Life Curation에서 둘 다 찜한 곳을 찾아봐요.', '', '1. Life Curation을 설치하고 로그인해요.', '2. 설정 > 둘 다 찜한 곳 > 초대 코드 입력에 이 글을 붙여 넣어요.', '초대 코드: 0A1B-2C3D-4E5F-6G7H', '', `앱이 있으면 바로 열기: lifecuration://friends/join?code=${CODE}`, '48시간 안에 한 사람만 쓸 수 있어요.'].join('\n');
  assert.equal(parseInviteCode(old), CODE);
});

// ---- 초대 페이지 (web/poll/public) ----
const webUrl = (f: string) => new URL(`../../../../web/poll/public/${f}`, import.meta.url);
const web = (f: string) => readFileSync(webUrl(f), 'utf8');

test('초대 페이지: 앱과 같은 글을 복사하고 링크의 코드만 읽는다', async () => {
  const page = await import(webUrl('invite-code.js').href) as { codeFromHash(h: string): string | null; inviteText(c: string): string };
  assert.equal(page.inviteText(CODE), inviteMessage(CODE));
  assert.equal(page.codeFromHash(new URL(inviteLink(CODE)).hash), CODE);
  assert.equal(page.codeFromHash(`#${CODE.toLowerCase()}`), CODE);
  assert.equal(page.codeFromHash('#OAIB-2C3D-4E5F-6G7H'), CODE);
  for (const h of ['', '#', '#0A1B', `#${CODE}X`, `${CODE}`, '#0A1B-2C3D-4E5F-6G7U', '#<img src=x onerror=1>', `#${CODE}&x=1`, '#0A1B%2D2C3D', `#${CODE}\n`]) assert.equal(page.codeFromHash(h), null, h);
});

test('초대 페이지: 화면 코드(invite.js, invite-code.js)는 코드를 보내거나 저장하지 않고 미리보기는 절대 주소다. 장소 조회는 invite-api.js가 POST 본문으로만 보낸다', () => {
  const html = web('f.html');
  const js = web('invite.js') + web('invite-code.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|cookie/.test(js));
  assert.ok(!/<script(?![^>]*src="\/)|<style|\sstyle=|\son\w+=/.test(html));
  assert.match(html, /noindex/);
  assert.match(html, /name="referrer" content="no-referrer"/);
  for (const [, u] of html.matchAll(/(?:src|<link[^>]*href)="([^"]+)"/g)) assert.match(u, /^(\/|data:,)/);
  assert.ok(html.includes(`property="og:url" content="${INVITE_PAGE}"`));
  const image = `property="og:image" content="${new URL('/og.png', INVITE_PAGE).href}"`;
  for (const f of ['f.html', 'index.html']) assert.ok(web(f).includes(image), f);
  const png = readFileSync(webUrl('og.png'));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

test('초대 페이지: invite-api.js는 코드를 POST 본문으로만 보내고 저장하거나 HTML로 넣지 않는다', async () => {
  const js = web('invite-api.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.|eval\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|indexedDB|cookie|caches/.test(js));
  assert.equal(js.match(/fetch\(/g)?.length, 1);
  assert.match(js, /fetch\(window\.INVITE_API, \{/);
  const g = globalThis as unknown as { window?: unknown; fetch: unknown };
  const before = { window: g.window, fetch: g.fetch };
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let reply: unknown = { ok: true, nickname: '가', places: [{ place_name: '온실', area: '성수동', naver_map_url: 'https://map.naver.com/x', kakao_map_url: 'javascript:alert(1)' }] };
  g.window = { INVITE_API: 'https://api.test/friend-invite' };
  g.fetch = async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response(JSON.stringify(reply)));
  try {
    const api = await import(webUrl('invite-api.js').href) as { loadInvite(c: string): Promise<{ nickname: string; places: Array<{ links: string[][] }> } | null> };
    const invite = await api.loadInvite(CODE);
    assert.deepEqual(invite?.places.map((p) => p.links.map(([label]) => label)), [['네이버']], '정해진 지도 주소만');
    const [{ url, init }] = calls;
    assert.equal(url, 'https://api.test/friend-invite');
    assert.deepEqual([init.method, JSON.parse(String(init.body)), init.credentials, init.referrerPolicy, init.cache], ['POST', { code: CODE }, 'omit', 'no-referrer', 'no-store']);
    assert.ok(!JSON.stringify(init.headers).includes(CODE));
    reply = { ok: false };
    assert.equal(await api.loadInvite(CODE), null);
    assert.equal(calls.length, 2);
  } finally {
    Object.assign(g, before);
  }
});

test('이름: 1~12자 한글·영문·숫자·가운데 공백', () => {
  assert.equal(checkNickname(' 성수 탐험가 '), '성수 탐험가');
  for (const v of ['', '   ', '가'.repeat(13), '<b>', 'a​b', 'http://x', '가\n나']) assert.equal(checkNickname(v), null);
});

test('오류: DB 오류를 화면 문구로 바꾸고 없음·차단·만료를 구분하지 않는다', () => {
  assert.equal(classifyFriendError({ code: 'P0002', message: 'NOT_FOUND' }), 'not_found');
  assert.equal(classifyFriendError({ code: 'P0002', message: 'SELF_INVITE' }), 'self_invite');
  assert.equal(classifyFriendError({ code: 'P0002', message: 'ALREADY_FRIENDS' }), 'already_friends');
  for (const code of ['PGRST301', 'PGRST302', 'PGRST303']) assert.equal(classifyFriendError({ code, message: 'JWT expired' }), 'auth');
  assert.equal(classifyFriendError({ code: '22023', message: 'LIMIT_EXCEEDED' }), 'limit');
  assert.equal(classifyFriendError({ code: '22023', message: 'HIDE_LIMIT' }), 'hide_limit');
  assert.equal(classifyFriendError({ code: '22023', message: 'NICKNAME_REQUIRED' }), 'nickname');
  assert.equal(classifyFriendError({ code: '22023', message: 'BAD_REQUEST' }), 'bad_request');
  assert.equal(classifyFriendError({ code: '42501', message: 'x' }), 'auth');
  assert.equal(classifyFriendError({ code: 'PGRST202', message: 'x' }), 'not_ready');
  assert.equal(classifyFriendError({ message: 'Network request failed' }), 'network');
  for (const k of ['not_found', 'limit', 'hide_limit', 'nickname', 'bad_request', 'auth', 'not_ready', 'network'] as const) {
    const d = describeFriendError(k);
    assert.ok(d.title && d.message);
    assert.doesNotMatch(d.message, /차단|해제/);
  }
});

test('상태: 모양이 다르면 null, 이상한 항목은 뺀다', () => {
  assert.equal(parseFriendState(null), null);
  assert.equal(parseFriendState({ friends: 1 }), null);
  const s = parseFriendState({
    profile: { nickname: '가', paused: false, hidden_until: '2026-12-06T15:00:00Z' }, past: [{ id: 'x', nickname: '사' }],
    next_batch_at: '2026-12-06T15:00:00Z',
    friends: [{ id: 'p', nickname: '나', connected_at: 'x', overlap_count: 3 }, { id: 1 }],
    requests: [{ id: 'i', nickname: '다', expires_at: 'x' }],
    waiting: [{ id: 'w', nickname: '라', check_code: '0123', expires_at: 'x' }, { id: 'w2', nickname: '마', check_code: null }],
    invites: [{ id: 'o', expires_at: 'x' }],
    blocks: [{ id: 'b', nickname: '바' }],
  });
  assert.equal(s?.friends.length, 1);
  assert.equal(s?.friends[0].overlapCount, 3);
  assert.equal(s?.waiting.length, 1);
  assert.equal(s?.waiting[0].checkCode, '0123');
  assert.equal(s?.profile?.hiddenUntil, '2026-12-06T15:00:00Z');
  assert.equal(s?.past[0].nickname, '사');
  assert.equal(parseFriendState({ profile: null, friends: [], requests: [], waiting: [], invites: [], blocks: [], past: [] })?.profile, null);
});

test('겹친 곳: 지도 주소가 다른 도메인이면 링크를 뺀다', () => {
  const r = parseOverlaps({
    nickname: '나', next_batch_at: 'x',
    places: [
      { place_id: 'a', post_id: 'p', place_name: '어니언', address: null, category: '카페', kakao_map_url: 'https://map.kakao.com/link/search/x', naver_map_url: 'https://evil.test/', visited: true, revealed_at: 'x' },
      { place_id: 1 },
    ],
  });
  assert.equal(r?.places.length, 1);
  assert.equal(r?.places[0].naverMapUrl, null);
  assert.equal(r?.places[0].kakaoMapUrl, 'https://map.kakao.com/link/search/x');
  assert.equal(r?.places[0].visited, true);
  assert.equal(r?.pending, false);
  assert.equal(parseOverlaps({ nickname: '친구', places: [], pending: true })?.pending, true);
  assert.equal(parseOverlaps([]), null);
});

test('초대·확정·비교 장소 응답', () => {
  assert.deepEqual(parseInvite({ id: 'i', code: CODE, expires_at: 'x' }), { id: 'i', code: CODE, expiresAt: 'x' });
  assert.equal(parseInvite({ id: 'i', code: 'short' }), null);
  assert.deepEqual(parseConfirm({ result: 'connected', pair_id: 'p' }), { kind: 'connected', pairId: 'p' });
  assert.deepEqual(parseConfirm({ result: 'mismatch', attempts_left: 2 }), { kind: 'mismatch', attemptsLeft: 2 });
  assert.equal(parseConfirm({}), null);
  assert.equal(parseCandidates([{ place_id: 'a', place_name: '어니언', address: null, category: null, excluded: true, returns_at: 'x' }, {}])?.length, 1);
  assert.equal(parseCandidates({}), null);
});

test('문구: 겹친 곳 수, 다음 공개, 약속 메시지', () => {
  assert.equal(mutualLabel(0), '아직 둘 다 찜한 곳이 없어요');
  assert.equal(mutualLabel(2), '둘 다 찜한 곳 2곳');
  // 2026-12-07(월) 00:00 KST
  assert.equal(nextRevealLabel('2026-12-06T15:00:00Z'), '다음 확인은 12월 7일 월요일이에요');
  assert.equal(nextRevealLabel('x'), null);
  assert.equal(planMessage({ placeName: '어니언', kakaoMapUrl: 'https://map.kakao.com/a', naverMapUrl: null }), '어니언, 시들기 전에 같이 가요.\nhttps://map.kakao.com/a');
  assert.equal(planMessage({ placeName: '어니언', kakaoMapUrl: null, naverMapUrl: null }), '어니언, 시들기 전에 같이 가요.');
});

test('요청 제한 시간: 넘으면 중단하고 거절하며, 제때 오면 값을 준다', async () => {
  let aborted = 0;
  await assert.rejects(withTimeout(new Promise(() => undefined), 5, () => (aborted += 1)), /timeout/);
  assert.equal(aborted, 1);
  assert.equal(await withTimeout(Promise.resolve(3), 5, () => (aborted += 1)), 3);
  await assert.rejects(withTimeout(Promise.reject(new Error('x')), 5, () => (aborted += 1)), /x/);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(aborted, 1);
});

test('다시 불러오기: 늦어지면 앞서 본 값을 지우고, 제때 오면 지우지 않는다', async () => {
  let cleared = 0;
  const slow = new Promise<number>((r) => setTimeout(() => r(1), 30));
  assert.equal(await refreshOrClear(slow, () => (cleared += 1), 5), 1);
  assert.equal(cleared, 1);
  assert.equal(await refreshOrClear(Promise.resolve(2), () => (cleared += 1), 5), 2);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(cleared, 1);
});

test('같이 가자고 하기: 누른 곳 먼저, 같은 지역의 안 가 본 겹친 곳을 다섯 곳까지', () => {
  const place = (placeId: string, address: string | null, visited = false) => ({ placeId, postId: null, placeName: placeId, address, category: null, naverMapUrl: null, kakaoMapUrl: null, visited });
  const all = [place('a', '서울 성동구 1'), place('b', '부산 해운대구 1'), place('c', '서울 성동구 2', true), ...['d', 'e', 'f', 'g', 'h'].map((x) => place(x, '서울 성동구 3'))];
  assert.deepEqual(planPlaceIds(all, all[2]), ['c', 'a', 'd', 'e', 'f']);
  assert.deepEqual(planPlaceIds(all, all[1]), ['b']);
  assert.deepEqual(planPlaceIds([...all, place('z', null)], place('y', null)), ['y']);
});

test('홈과 같이 가기 탭에서 친구 화면으로 가고 홈은 친구 상태만 읽는다', () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const home = read('../../app/(tabs)/(home)/index.tsx');
  assert.equal(/friendsApi|friendAlerts|friendPush/.test(home), false);
  const next = read('../../components/HomeNext.tsx');
  assert.match(next, /go\('\/friends'\)/);
  assert.deepEqual([...next.matchAll(/friendsApi\.(\w+)/g)].map((m) => m[1]), ['state']);
  assert.equal(/friendAlerts|friendPush|nickname|place_name/.test(next), false);
  // 친구 진입은 설정이 아니라 같이 가기 탭에 둔다 (docs/product/ux-simplify.md 3-3절)
  assert.match(read('../../app/(tabs)/course/index.tsx'), /router\.push\('\/friends'\)/);
  assert.equal(/'\/friends'/.test(read('../../app/(tabs)/settings/index.tsx')), false);
});

test('로그인 오류면 세션을 한 번만 갱신하고 다시 부른다', async () => {
  const run = async (first: string | null, second: string | null, refreshed: 'ok' | 'auth' | 'network') => {
    const results = [first, second];
    let calls = 0;
    let refreshes = 0;
    const r = await withFriendAuth(
      async () => {
        const error = results[calls++];
        return error ? { ok: false as const, error: error as 'auth' } : { ok: true as const, value: 1 };
      },
      async () => {
        refreshes += 1;
        return refreshed;
      },
      async () => 'a',
    );
    return [r.ok ? 'ok' : r.error, calls, refreshes];
  };
  assert.deepEqual(await run(null, null, 'ok'), ['ok', 1, 0]);
  assert.deepEqual(await run('network', null, 'ok'), ['network', 1, 0]);
  assert.deepEqual(await run('auth', null, 'ok'), ['ok', 2, 1]);
  assert.deepEqual(await run('auth', 'auth', 'ok'), ['auth', 2, 1]);
  assert.deepEqual(await run('auth', null, 'auth'), ['auth', 1, 1]);
  assert.deepEqual(await run('auth', null, 'network'), ['network', 1, 1]);
});

test('처음과 다른 회원이면 다시 부르지 않는다', async () => {
  const run = async (users: Array<string | null | undefined>) => {
    let asked = 0;
    const calls: string[] = [];
    const r = await withFriendAuth(
      async () => {
        calls.push('run');
        return calls.length === 1 ? { ok: false as const, error: 'auth' as const } : { ok: true as const, value: 1 };
      },
      async () => {
        calls.push('refresh');
        return 'ok';
      },
      async () => users[Math.min(asked++, users.length - 1)],
    );
    return [r.ok ? 'ok' : r.error, calls.join(' ')];
  };
  // 처음, 갱신하기 전, 갱신한 뒤의 회원
  assert.deepEqual(await run(['a', 'a', 'a']), ['ok', 'run refresh run']);
  assert.deepEqual(await run(['a', 'a', 'b']), ['network', 'run refresh']);
  assert.deepEqual(await run(['a', 'b', 'b']), ['network', 'run']);
  assert.deepEqual(await run(['a', 'a', null]), ['auth', 'run refresh']);
  assert.deepEqual(await run(['a', 'a', undefined]), ['network', 'run refresh']);
  assert.deepEqual(await run([null, 'b', 'b']), ['auth', 'run']);
  assert.deepEqual(await run([undefined, 'b', 'b']), ['network', 'run']);
});

test('친구 RPC는 모두 회원을 확인하는 호출을 거친다', () => {
  const api = readFileSync(new URL('../friendsApi.ts', import.meta.url), 'utf8');
  assert.match(api, /withFriendAuth<FriendResult<T>>\(\(\) => callOnce\(fn, args, parse\), refreshSession, sessionUser\)/);
  assert.equal(api.split('callOnce').length - 1, 2);
});
