import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFirstUrl, extractUrlFromPayloads } from '../extractUrl.ts';

test('URL만 있는 경우', () => {
  assert.equal(
    extractFirstUrl('https://youtube.com/shorts/AbC123xyz?si=k9_Q-z'),
    'https://youtube.com/shorts/AbC123xyz?si=k9_Q-z',
  );
});

test('TikTok: 문장 + 링크 + 끝 슬래시 유지', () => {
  assert.equal(
    extractFirstUrl('Check out this video! https://vt.tiktok.com/ZSabc123/'),
    'https://vt.tiktok.com/ZSabc123/',
  );
});

test('TikTok 한국어 공유 문구', () => {
  assert.equal(
    extractFirstUrl('TikTok에서 이 동영상 보기: https://vt.tiktok.com/ZSkR8aBcD/ 더 많은 동영상을 보려면 TikTok을 다운로드하세요!'),
    'https://vt.tiktok.com/ZSkR8aBcD/',
  );
});

test('제목 + 줄바꿈 + 링크', () => {
  assert.equal(
    extractFirstUrl('성수 숨은 파스타집 🍝\nhttps://www.instagram.com/reel/C9xYz_1AbC/?igsh=MTRhb2s='),
    'https://www.instagram.com/reel/C9xYz_1AbC/?igsh=MTRhb2s=',
  );
});

test('끝에 붙은 문장부호 제거', () => {
  assert.equal(extractFirstUrl('여기 봐 https://youtu.be/abc123.'), 'https://youtu.be/abc123');
  assert.equal(extractFirstUrl('이거 https://youtu.be/abc123!!'), 'https://youtu.be/abc123');
  assert.equal(extractFirstUrl('"https://youtu.be/abc123",'), 'https://youtu.be/abc123');
  assert.equal(extractFirstUrl('link: https://youtu.be/abc123?'), 'https://youtu.be/abc123');
});

test('괄호로 감싼 URL / 짝 맞는 괄호는 유지', () => {
  assert.equal(extractFirstUrl('(https://youtu.be/abc123)'), 'https://youtu.be/abc123');
  assert.equal(
    extractFirstUrl('see https://en.wikipedia.org/wiki/Foo_(bar) now'),
    'https://en.wikipedia.org/wiki/Foo_(bar)',
  );
});

test('한글·이모지가 공백 없이 붙은 경우', () => {
  assert.equal(extractFirstUrl('https://youtu.be/abc123링크입니다'), 'https://youtu.be/abc123');
  assert.equal(extractFirstUrl('https://youtu.be/abc123🔥'), 'https://youtu.be/abc123');
  assert.equal(extractFirstUrl('「https://youtu.be/abc123」'), 'https://youtu.be/abc123');
});

test('여러 URL 중 첫 번째, http도 허용, 대소문자 무관', () => {
  assert.equal(
    extractFirstUrl('a http://example.com/a b https://example.com/b'),
    'http://example.com/a',
  );
  assert.equal(extractFirstUrl('HTTPS://YOUTU.BE/X'), 'HTTPS://YOUTU.BE/X');
});

test('URL 없음 / 빈 값', () => {
  assert.equal(extractFirstUrl('그냥 텍스트'), null);
  assert.equal(extractFirstUrl('www.youtube.com/watch?v=1'), null);
  assert.equal(extractFirstUrl('https://'), null);
  assert.equal(extractFirstUrl(''), null);
  assert.equal(extractFirstUrl(null), null);
  assert.equal(extractFirstUrl(undefined), null);
});

test('payloads: url 타입을 우선', () => {
  assert.equal(
    extractUrlFromPayloads([
      { shareType: 'text', value: 'Check this https://example.com/other' },
      { shareType: 'url', value: 'https://www.youtube.com/watch?v=abc' },
    ]),
    'https://www.youtube.com/watch?v=abc',
  );
});

test('payloads: url 필드가 없고 text에 섞여 오는 경우', () => {
  assert.equal(
    extractUrlFromPayloads([{ shareType: 'text', value: '맛집 영상\nhttps://vt.tiktok.com/ZS1/' }]),
    'https://vt.tiktok.com/ZS1/',
  );
});

test('payloads: url 타입 값이 비어 있으면 text로 폴백', () => {
  assert.equal(
    extractUrlFromPayloads([
      { shareType: 'url', value: '' },
      { shareType: 'text', value: 'https://youtu.be/xyz' },
    ]),
    'https://youtu.be/xyz',
  );
});

test('payloads: 비어 있음 / URL 없음', () => {
  assert.equal(extractUrlFromPayloads([]), null);
  assert.equal(extractUrlFromPayloads(null), null);
  assert.equal(extractUrlFromPayloads([{ shareType: 'text', value: '텍스트만' }, {}]), null);
});
