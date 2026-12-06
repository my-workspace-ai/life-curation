import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isKakaoMapLink,
  classifyNaverInput,
  createImportNoticeBox,
  importDoneTitle,
  importResult,
  isNaverMapLink,
  naverListErrorText,
  parseImportBody,
  parsePreviewBody,
  previewCopy,
  NAVER_LIST_NETWORK,
  NAVER_LIST_NOT_READY,
  NAVER_LIST_NOTHING_NEW,
  NAVER_LIST_CHECK_LINK,
  NAVER_LIST_TOO_MANY,
} from '../naverList.ts';
import { createPlacesClient } from '../placesClient.ts';

const FOLDER = '0123456789abcdef0123456789ABCDEF';

test('네이버 지도 링크 판별: naver.me·map.naver.com 만', () => {
  assert.equal(isNaverMapLink('https://naver.me/5aj4wlfG'), true);
  assert.equal(isNaverMapLink('https://map.naver.com/p/favorite/myPlace/folder/' + FOLDER), true);
  assert.equal(isNaverMapLink('http://NAVER.ME/abc'), true);
  assert.equal(isNaverMapLink('https://m.map.naver.com/x'), true);
  assert.equal(isNaverMapLink('https://www.naver.com/'), false);
  assert.equal(isNaverMapLink('https://blog.naver.com/a/1'), false);
  assert.equal(isNaverMapLink('https://naver.me.evil.com/a'), false);
  assert.equal(isNaverMapLink('https://youtube.com/shorts/a'), false);
  assert.equal(isNaverMapLink(null), false);
});

test('입력 해석: 단축 링크와 폴더 링크는 리스트', () => {
  assert.deepEqual(classifyNaverInput('  https://naver.me/5aj4wlfG  '), { kind: 'list', url: 'https://naver.me/5aj4wlfG' });
  assert.deepEqual(classifyNaverInput('[네이버 지도]\n공개 - 맛집\nhttps://naver.me/5aj4wlfG'), { kind: 'list', url: 'https://naver.me/5aj4wlfG' });
  const folder = `https://map.naver.com/p/favorite/myPlace/folder/${FOLDER}?c=15.00,0,0,0,dh`;
  assert.deepEqual(classifyNaverInput(folder), { kind: 'list', url: folder });
  const v5 = `https://map.naver.com/v5/favorite/myPlace/folder/${FOLDER}`;
  assert.deepEqual(classifyNaverInput(v5), { kind: 'list', url: v5 });
});

test('입력 해석: http 는 https 로 바꾼다', () => {
  assert.deepEqual(classifyNaverInput('http://naver.me/abcd'), { kind: 'list', url: 'https://naver.me/abcd' });
});

test('입력 해석: 계약의 링크 형식 (코드 4~20자, 공유 ID 대소문자, 뒤 경로, m.map.naver.com)', () => {
  assert.equal(classifyNaverInput('https://naver.me/ab_cd-EF').kind, 'list');
  assert.equal(classifyNaverInput('https://naver.me/abcd/').kind, 'list');
  assert.equal(classifyNaverInput('https://naver.me/' + 'a'.repeat(20)).kind, 'list');
  assert.equal(classifyNaverInput('https://naver.me/abc').kind, 'notList');
  assert.equal(classifyNaverInput('https://naver.me/' + 'a'.repeat(21)).kind, 'notList');
  assert.equal(classifyNaverInput('https://naver.me/ab.cd').kind, 'notList');
  assert.equal(classifyNaverInput(`https://map.naver.com/p/favorite/myPlace/folder/${FOLDER.toUpperCase()}`).kind, 'list');
  assert.equal(classifyNaverInput(`https://map.naver.com/p/favorite/myPlace/folder/${FOLDER}/place/1234567?c=15`).kind, 'list');
  assert.equal(classifyNaverInput(`https://m.map.naver.com/p/favorite/myPlace/folder/${FOLDER}`).kind, 'list');
  assert.equal(classifyNaverInput(`https://m.map.naver.com/p/entry/place/1234567`).kind, 'notList');
});

test('입력 해석: 장소 하나·형식이 다른 네이버 링크는 리스트 아님', () => {
  assert.deepEqual(classifyNaverInput('https://map.naver.com/p/entry/place/1234567'), { kind: 'notList' });
  assert.deepEqual(classifyNaverInput('https://map.naver.com/p/favorite/myPlace/folder/1234'), { kind: 'notList' });
  assert.deepEqual(classifyNaverInput('https://naver.me/'), { kind: 'notList' });
  assert.deepEqual(classifyNaverInput('https://naver.me/a/b'), { kind: 'notList' });
});

test('입력 해석: 비었거나 다른 사이트', () => {
  assert.deepEqual(classifyNaverInput('   '), { kind: 'empty' });
  assert.deepEqual(classifyNaverInput(undefined), { kind: 'empty' });
  assert.deepEqual(classifyNaverInput('맛집 리스트'), { kind: 'other' });
  assert.deepEqual(classifyNaverInput('https://youtube.com/shorts/abc'), { kind: 'other' });
  assert.deepEqual(classifyNaverInput('https://naver.me/' + 'a'.repeat(500)), { kind: 'other' });
});

test('미리보기 본문 해석', () => {
  const body = { ok: true, list: { name: ' 공개 - 맛집 ', total: 165, importable: 157, already_saved: 3, skipped: 5 } };
  assert.deepEqual(parsePreviewBody(body), { name: '공개 - 맛집', total: 165, importable: 157, alreadySaved: 3, skipped: 5 });
  assert.deepEqual(parsePreviewBody({ list: { total: 2, importable: 2 } }), { name: '', total: 2, importable: 2, alreadySaved: 0, skipped: 0 });
  assert.equal(parsePreviewBody({ list: { name: 'a', total: '3', importable: 1 } }), null);
  assert.equal(parsePreviewBody({ list: { name: 'a', total: 3, importable: -1 } }), null);
  assert.equal(parsePreviewBody({}), null);
});

test('가져오기 본문 해석', () => {
  assert.deepEqual(parseImportBody({ ok: true, postId: 'p1', added: 157, already_saved: 3, skipped: 5, truncated: 0 }), {
    postId: 'p1', added: 157, alreadySaved: 3, skipped: 5, truncated: 0,
  });
  assert.deepEqual(parseImportBody({ postId: 'p1', added: 0 }), { postId: 'p1', added: 0, alreadySaved: 0, skipped: 0, truncated: 0 });
  assert.equal(parseImportBody({ postId: '', added: 1 }), null);
  assert.equal(parseImportBody({ postId: 'p1' }), null);
  assert.equal(parseImportBody({ added: 1 }), null);
});

test('가져오기 본문 해석: 새로 저장할 곳이 없으면 postId 는 null', () => {
  assert.deepEqual(parseImportBody({ ok: true, postId: null, added: 0, already_saved: 2, skipped: 1, truncated: 0 }), {
    postId: null, added: 0, alreadySaved: 2, skipped: 1, truncated: 0,
  });
});

test('가져온 뒤 할 일: 새로 저장한 곳이 없으면 화면에 남는다', () => {
  assert.deepEqual(importResult({ postId: null, added: 0, alreadySaved: 2 }), { kind: 'nothing', message: NAVER_LIST_NOTHING_NEW });
  assert.deepEqual(importResult({ postId: 'p1', added: 0, alreadySaved: 2 }), { kind: 'nothing', message: NAVER_LIST_NOTHING_NEW });
  assert.deepEqual(importResult({ postId: 'p1', added: 5, alreadySaved: 0 }), { kind: 'done', notice: { added: 5, again: false } });
  assert.deepEqual(importResult({ postId: 'p1', added: 5, alreadySaved: 3 }), { kind: 'done', notice: { added: 5, again: true } });
});

test('미리보기 문구: 0 이 아닌 수만 작게', () => {
  const all = previewCopy({ name: '공개 - 맛집', total: 160, importable: 160, alreadySaved: 0, skipped: 0 });
  assert.deepEqual(all, { title: '공개 - 맛집', headline: '160곳을 가져올 수 있어요', detail: null, canImport: true });
  const some = previewCopy({ name: '맛집', total: 165, importable: 157, alreadySaved: 3, skipped: 5 });
  assert.equal(some.detail, '이미 저장한 3곳 · 영업 종료 등으로 뺀 5곳');
  const cut = previewCopy({ name: '맛집', total: 400, importable: 300, alreadySaved: 0, skipped: 0 });
  assert.equal(cut.detail, '한 번에 가져올 수 있는 수를 넘은 100곳');
});

test('미리보기 문구: 가져올 곳이 없으면 버튼 대신 안내', () => {
  const none = previewCopy({ name: '', total: 3, importable: 0, alreadySaved: 3, skipped: 0 });
  assert.equal(none.canImport, false);
  assert.equal(none.headline, NAVER_LIST_NOTHING_NEW);
  assert.equal(none.title, '네이버 지도 리스트');
});

test('완료 문구: 처음은 저장, 다시 가져오면 더했어요', () => {
  assert.equal(importDoneTitle(12), '12곳을 저장했어요');
  assert.equal(importDoneTitle(12, false), '12곳을 저장했어요');
  assert.equal(importDoneTitle(4, true), '새로 4곳을 더했어요');
  assert.equal(importDoneTitle(0), NAVER_LIST_NOTHING_NEW);
  assert.equal(importDoneTitle(0, true), NAVER_LIST_NOTHING_NEW);
});

test('오류 문구: 서버 message 그대로, 연결 실패·액션 없음은 앱 문구', () => {
  const msg = '리스트를 열 수 없어요. 네이버 지도에서 전체 공개로 바꿨는지 확인해 주세요';
  assert.equal(naverListErrorText({ error: { code: 'LIST_UNAVAILABLE', message: msg } }), msg);
  assert.equal(naverListErrorText({ error: { code: 'RATE_LIMITED', message: '잠시 뒤에 다시 해 주세요' } }), '잠시 뒤에 다시 해 주세요');
  assert.equal(naverListErrorText({ error: { code: 'NETWORK_ERROR', message: '인터넷 연결을 확인해 주세요.' } }), NAVER_LIST_NETWORK);
  assert.equal(naverListErrorText({ error: { code: 'TIMEOUT', message: '20초 안에' } }), NAVER_LIST_NETWORK);
  assert.equal(naverListErrorText({ error: { code: 'BAD_REQUEST', message: 'action must be one of search, add' } }), NAVER_LIST_NOT_READY);
  assert.equal(naverListErrorText({ error: { code: 'NOT_DEPLOYED', message: 'x' } }), NAVER_LIST_NOT_READY);
  assert.equal(naverListErrorText({ error: { code: 'BAD_REQUEST', message: 'url must be a naver.me or map.naver.com list link' } }), NAVER_LIST_CHECK_LINK);
  assert.equal(naverListErrorText({ error: { code: 'BAD_REQUEST', message: '' } }), NAVER_LIST_CHECK_LINK);
  assert.equal(naverListErrorText({ error: { code: 'LIMIT_EXCEEDED', message: '가져온 리스트가 많아요' } }), '가져온 리스트가 많아요');
  assert.equal(naverListErrorText({ error: { code: 'LIMIT_EXCEEDED', message: '' } }), NAVER_LIST_TOO_MANY);
  assert.equal(naverListErrorText({ error: { code: 'NOT_A_LIST', message: '' } }), '리스트 공유 링크만 가져올 수 있어요');
});

test('가져온 뒤 안내는 한 번만 꺼낸다', () => {
  const box = createImportNoticeBox();
  assert.equal(box.take(), null);
  box.put({ added: 3, again: false });
  assert.deepEqual(box.take(), { added: 3, again: false });
  assert.equal(box.take(), null);
});

// ---- 클라이언트 ----

function fakeFetch(status: number, body: unknown, seen: unknown[] = []) {
  return async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)));
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
}

test('클라이언트: 미리보기 요청과 응답', async () => {
  const seen: unknown[] = [];
  const client = createPlacesClient({
    supabaseUrl: 'https://x.supabase.co',
    anonKey: 'anon',
    fetch: fakeFetch(200, { ok: true, list: { name: '맛집', total: 2, importable: 1, already_saved: 1, skipped: 0 } }, seen),
  });
  const r = await client.naverListPreview('https://naver.me/abc', 'tok');
  assert.deepEqual(r, { ok: true, list: { name: '맛집', total: 2, importable: 1, alreadySaved: 1, skipped: 0 } });
  assert.deepEqual(seen, [{ action: 'naver-list-preview', url: 'https://naver.me/abc' }]);
});

test('클라이언트: 네이버 오류 코드는 서버 message 를 살린다', async () => {
  const client = createPlacesClient({
    supabaseUrl: 'https://x.supabase.co',
    anonKey: 'anon',
    fetch: fakeFetch(404, { ok: false, error: { code: 'LIST_UNAVAILABLE', message: '리스트를 열 수 없어요' } }),
  });
  const r = await client.naverListPreview('https://naver.me/abc', 'tok');
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error.code, 'LIST_UNAVAILABLE');
    assert.equal(naverListErrorText(r), '리스트를 열 수 없어요');
  }
});

test('클라이언트: 가져오기 성공·형식 오류·다시 보내지 않음', async () => {
  const seen: unknown[] = [];
  const ok = createPlacesClient({
    supabaseUrl: 'https://x.supabase.co',
    anonKey: 'anon',
    fetch: fakeFetch(200, { ok: true, postId: 'p1', added: 2, already_saved: 0, skipped: 1, truncated: 0 }, seen),
  });
  assert.deepEqual(await ok.naverListImport('https://naver.me/abc', 'tok'), { ok: true, postId: 'p1', added: 2, alreadySaved: 0, skipped: 1, truncated: 0 });
  assert.deepEqual(seen, [{ action: 'naver-list-import', url: 'https://naver.me/abc' }]);

  const bad = createPlacesClient({ supabaseUrl: 'https://x.supabase.co', anonKey: 'anon', fetch: fakeFetch(200, { ok: true, added: 2 }) });
  const r = await bad.naverListImport('https://naver.me/abc', 'tok');
  assert.equal(r.ok ? 'ok' : r.error.code, 'INVALID_RESPONSE');

  let calls = 0;
  const offline = createPlacesClient({
    supabaseUrl: 'https://x.supabase.co',
    anonKey: 'anon',
    fetch: async () => {
      calls += 1;
      throw new TypeError('Network request failed');
    },
    sleep: async () => {},
  });
  const n = await offline.naverListImport('https://naver.me/abc', 'tok');
  assert.equal(n.ok ? 'ok' : n.error.code, 'NETWORK_ERROR');
  assert.equal(calls, 1);
});

test('클라이언트: 로그인 안 했으면 부르지 않는다', async () => {
  const seen: unknown[] = [];
  const client = createPlacesClient({ supabaseUrl: 'https://x.supabase.co', anonKey: 'anon', fetch: fakeFetch(200, {}, seen) });
  const r = await client.naverListPreview('https://naver.me/abc', null);
  assert.equal(r.ok ? 'ok' : r.error.code, 'AUTH_REQUIRED');
  assert.equal(seen.length, 0);
});

test('카카오맵 링크는 가져오지 않고 안내만 한다 (카카오 정책)', () => {
  assert.equal(isKakaoMapLink('https://kko.to/AbCdEf'), true);
  assert.equal(isKakaoMapLink('https://map.kakao.com/?folderid=1'), true);
  assert.equal(isKakaoMapLink('https://place.map.kakao.com/123'), true);
  assert.equal(isKakaoMapLink('https://naver.me/5aj4wlfG'), false);
  assert.equal(isKakaoMapLink('https://kakao.com.evil.example/x'), false);
  assert.deepEqual(classifyNaverInput('[카카오맵] 맛집\nhttps://kko.to/AbCdEf'), { kind: 'kakao' });
  assert.equal(isNaverMapLink('https://kko.to/AbCdEf'), false);
});

test('클라이언트: 가져오기 postId null 과 409 LIMIT_EXCEEDED', async () => {
  const none = createPlacesClient({
    supabaseUrl: 'https://x.supabase.co',
    anonKey: 'anon',
    fetch: fakeFetch(200, { ok: true, postId: null, added: 0, already_saved: 3, skipped: 0, truncated: 0 }),
  });
  assert.deepEqual(await none.naverListImport('https://naver.me/abcd', 'tok'), { ok: true, postId: null, added: 0, alreadySaved: 3, skipped: 0, truncated: 0 });

  const msg = '가져온 리스트가 너무 많아요. 안 쓰는 리스트를 지운 뒤 다시 해 주세요';
  const full = createPlacesClient({
    supabaseUrl: 'https://x.supabase.co',
    anonKey: 'anon',
    fetch: fakeFetch(409, { ok: false, error: { code: 'LIMIT_EXCEEDED', message: msg } }),
  });
  const r = await full.naverListImport('https://naver.me/abcd', 'tok');
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error.code, 'LIMIT_EXCEEDED');
    assert.equal(naverListErrorText(r), msg);
  }
});
