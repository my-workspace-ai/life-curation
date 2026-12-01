import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addRecentLink,
  classifyClipboardText,
  EMPTY_MEMORY,
  hasRecentLink,
  hasSupportedLink,
  linkKey,
  loadRecentLinks,
  noteClipboardChanged,
  noteHandled,
  noteProbe,
  parseRecentLinks,
  RECENT_LINKS_KEY,
  RECENT_LINKS_MAX,
  rememberAnalyzedLink,
  shouldSuggest,
  supportedPlatformOf,
} from '../clipboardLink.ts';

test('처음 본 링크는 제안한다', () => {
  const m = noteProbe(EMPTY_MEMORY, true, 1000);
  assert.equal(shouldSuggest(m, true), true);
});

test('링크가 없으면 제안하지 않는다', () => {
  const m = noteProbe(EMPTY_MEMORY, false, 1000);
  assert.equal(shouldSuggest(m, false), false);
});

test('닫거나 분석한 뒤 같은 클립보드면 다시 제안하지 않는다', () => {
  let m = noteProbe(EMPTY_MEMORY, true, 1000);
  m = noteHandled(m, 2000);
  m = noteProbe(m, true, 3000); // 홈으로 돌아와 다시 확인
  assert.equal(shouldSuggest(m, true), false);
});

test('닫은 뒤 오래 지나 다시 확인해도 (백그라운드 복귀 등) 변경 신호가 없으면 제안하지 않는다', () => {
  let m = noteHandled(noteProbe(EMPTY_MEMORY, true, 1000), 2000);
  m = noteProbe(m, true, 2000 + 60 * 60 * 1000);
  assert.equal(shouldSuggest(m, true), false);
});

test('Android: 읽은 내용이 지원 링크일 때만 링크가 있다고 본다', () => {
  assert.equal(hasSupportedLink('성수 카페 https://www.instagram.com/reel/C1/?igsh=x'), true);
  assert.equal(hasSupportedLink('https://youtu.be/abc'), true);
  assert.equal(hasSupportedLink('https://naver.me/abc'), false);
  assert.equal(hasSupportedLink('그냥 글'), false);
  assert.equal(hasSupportedLink(''), false);
  assert.equal(hasSupportedLink(null), false);
  // 지원하지 않는 링크 → 지원 링크로 바뀌면 없음 → 있음 전환으로 다시 제안한다
  let m = noteHandled(noteProbe(EMPTY_MEMORY, hasSupportedLink('https://youtu.be/a'), 1000), 2000);
  m = noteProbe(m, hasSupportedLink('https://naver.me/x'), 3000);
  m = noteProbe(m, hasSupportedLink('https://youtu.be/b'), 4000);
  assert.equal(shouldSuggest(m, true), true);
});

test('앱 안 클립보드 변경 이벤트 뒤에는 다시 제안한다', () => {
  let m = noteHandled(noteProbe(EMPTY_MEMORY, true, 1000), 2000);
  m = noteClipboardChanged(m, 3000);
  assert.equal(shouldSuggest(m, true), true);
});

test('링크 없음 → 있음으로 바뀌면 다시 제안한다', () => {
  let m = noteHandled(noteProbe(EMPTY_MEMORY, true, 1000), 2000);
  m = noteProbe(m, false, 3000);
  m = noteProbe(m, true, 4000);
  assert.equal(shouldSuggest(m, true), true);
});

test('변경 신호가 처리보다 먼저면 제안하지 않는다', () => {
  let m = noteClipboardChanged(EMPTY_MEMORY, 1000);
  m = noteHandled(m, 2000);
  assert.equal(shouldSuggest(m, true), false);
});

test('지원 플랫폼 판별 (호스트)', () => {
  assert.equal(supportedPlatformOf('https://youtube.com/shorts/abc?si=x'), 'youtube');
  assert.equal(supportedPlatformOf('https://www.youtube.com/watch?v=abc'), 'youtube');
  assert.equal(supportedPlatformOf('https://m.youtube.com/shorts/abc'), 'youtube');
  assert.equal(supportedPlatformOf('https://youtu.be/abc'), 'youtube');
  assert.equal(supportedPlatformOf('https://www.instagram.com/reel/C1/?igsh=x'), 'instagram');
  assert.equal(supportedPlatformOf('https://vt.tiktok.com/ZSabc/'), 'tiktok');
  assert.equal(supportedPlatformOf('https://www.tiktok.com/@a/video/1'), 'tiktok');
  assert.equal(supportedPlatformOf('https://example.com/a'), null);
  assert.equal(supportedPlatformOf('https://notyoutube.com/a'), null);
  assert.equal(supportedPlatformOf('https://youtube.com.evil.io/a'), null);
  assert.equal(supportedPlatformOf('ftp://youtube.com/a'), null);
});

test('클립보드 내용 분류', () => {
  assert.deepEqual(classifyClipboardText('성수 파스타\nhttps://www.instagram.com/reel/C1/?igsh=x'), {
    kind: 'supported',
    url: 'https://www.instagram.com/reel/C1/?igsh=x',
    platform: 'instagram',
  });
  assert.deepEqual(classifyClipboardText('https://naver.me/abc'), { kind: 'unsupported', url: 'https://naver.me/abc' });
  assert.deepEqual(classifyClipboardText('그냥 글'), { kind: 'empty' });
  assert.deepEqual(classifyClipboardText(''), { kind: 'empty' });
  assert.deepEqual(classifyClipboardText(null), { kind: 'empty' });
});

test('링크 키: 추적 파라미터·www·끝 슬래시를 무시하고 YouTube v 는 남긴다', () => {
  assert.equal(linkKey('https://youtube.com/shorts/abc?si=1'), linkKey('https://www.youtube.com/shorts/abc/?si=2'));
  assert.equal(linkKey('https://www.instagram.com/reel/C1/?igsh=x#a'), 'instagram.com/reel/c1');
  assert.notEqual(linkKey('https://www.youtube.com/watch?v=a'), linkKey('https://www.youtube.com/watch?v=b'));
});

test('최근 링크: 맨 앞에 넣고 중복 제거, 최대 개수', () => {
  let list: string[] = [];
  list = addRecentLink(list, 'https://youtu.be/a?si=1');
  list = addRecentLink(list, 'https://youtu.be/b');
  list = addRecentLink(list, 'https://youtu.be/a?si=2');
  assert.deepEqual(list, ['https://youtu.be/a?si=2', 'https://youtu.be/b']);
  assert.equal(hasRecentLink(list, 'https://www.youtu.be/b/'), true);
  assert.equal(hasRecentLink(list, 'https://youtu.be/c'), false);
  for (let i = 0; i < RECENT_LINKS_MAX + 5; i++) list = addRecentLink(list, `https://youtu.be/x${i}`);
  assert.equal(list.length, RECENT_LINKS_MAX);
});

test('저장값 파싱: 깨진 값은 빈 목록', () => {
  assert.deepEqual(parseRecentLinks(null), []);
  assert.deepEqual(parseRecentLinks('not json'), []);
  assert.deepEqual(parseRecentLinks('{"a":1}'), []);
  assert.deepEqual(parseRecentLinks('["https://a.com", 1, ""]'), ['https://a.com']);
});

test('분석한 링크 기억: 저장소에 쓰고 다시 읽는다, 실패는 무시', async () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      data.set(k, v);
    },
  };
  await rememberAnalyzedLink(storage, 'https://youtu.be/a');
  await rememberAnalyzedLink(storage, 'https://youtu.be/b');
  assert.deepEqual(await loadRecentLinks(storage), ['https://youtu.be/b', 'https://youtu.be/a']);
  assert.ok(data.has(RECENT_LINKS_KEY));

  const broken = {
    getItem: async () => {
      throw new Error('x');
    },
    setItem: async () => {
      throw new Error('x');
    },
  };
  assert.deepEqual(await loadRecentLinks(broken), []);
  await rememberAnalyzedLink(broken, 'https://youtu.be/a'); // 던지지 않는다
});

test('분석한 뒤 앱이 백그라운드에서 돌아오면 같은 iOS 링크라도 카드를 다시 띄운다', async () => {
  const { noteReturnedFromBackground } = await import('../clipboardLink.ts');
  let mem = noteProbe(EMPTY_MEMORY, true, 1);
  mem = noteHandled(mem, 2, 'analyzed');
  assert.equal(shouldSuggest(noteProbe(mem, true, 3), true), false);
  mem = noteReturnedFromBackground(mem, 4);
  assert.equal(shouldSuggest(noteProbe(mem, true, 5), true), true);
});

test('닫은 뒤에는 백그라운드에서 돌아와도 다시 띄우지 않는다', async () => {
  const { noteReturnedFromBackground } = await import('../clipboardLink.ts');
  let mem = noteProbe(EMPTY_MEMORY, true, 1);
  mem = noteHandled(mem, 2, 'dismissed');
  mem = noteReturnedFromBackground(mem, 3);
  assert.equal(shouldSuggest(noteProbe(mem, true, 4), true), false);
});

test('내용을 읽을 수 있으면(Android) 다른 링크로 바뀐 것을 변경 신호로 본다', () => {
  let mem = noteProbe(EMPTY_MEMORY, true, 1, 'youtube:A');
  mem = noteHandled(mem, 2, 'dismissed');
  assert.equal(shouldSuggest(noteProbe(mem, true, 3, 'youtube:A'), true), false);
  assert.equal(shouldSuggest(noteProbe(mem, true, 4, 'youtube:B'), true), true);
});
