import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANALYZE_DEEP_LINK_PREFIX,
  analyzeDeepLinkTarget,
  analyzeUrlFromDeepLink,
  isAnalyzeDeepLink,
  LINK_SOURCE,
  shortLinkLabel,
} from '../analyzeDeepLink.ts';
import { isAuthCallbackPath } from '../authCallback.ts';

const YT = 'https://youtube.com/shorts/abc?si=xyz';
/** 딥링크로 열린 분석 화면 경로 (확인 카드를 띄우도록 source=link 를 붙인다) */
const target = (enc: string) => `/handle-share?url=${enc}&source=${LINK_SOURCE}`;

test('접두사 + 인코딩한 링크 → 분석 화면', () => {
  const path = ANALYZE_DEEP_LINK_PREFIX + encodeURIComponent(YT);
  assert.equal(analyzeDeepLinkTarget(path), target(encodeURIComponent(YT)));
  assert.equal(LINK_SOURCE, 'link');
});

test('scheme 없는 경로 형태도 받는다', () => {
  const enc = encodeURIComponent(YT);
  assert.equal(analyzeDeepLinkTarget(`/analyze?url=${enc}`), target(enc));
  assert.equal(analyzeDeepLinkTarget(`analyze?url=${enc}`), target(enc));
  assert.equal(analyzeDeepLinkTarget(`lifecuration:///analyze?url=${enc}`), target(enc));
});

test('인코딩을 빼먹어도 url= 뒤 전체를 링크로 본다', () => {
  assert.equal(
    analyzeUrlFromDeepLink('lifecuration://analyze?url=https://www.youtube.com/watch?v=abc&si=x'),
    'https://www.youtube.com/watch?v=abc&si=x',
  );
});

test('클립보드에 제목과 링크가 함께 있으면 링크만 쓴다', () => {
  const text = '성수 파스타 맛집\nhttps://www.instagram.com/reel/C1/?igsh=x';
  assert.equal(
    analyzeUrlFromDeepLink(ANALYZE_DEEP_LINK_PREFIX + encodeURIComponent(text)),
    'https://www.instagram.com/reel/C1/?igsh=x',
  );
});

test('다른 파라미터가 앞에 있어도 url 을 찾는다', () => {
  assert.equal(analyzeUrlFromDeepLink(`lifecuration://analyze?from=shortcut&url=${encodeURIComponent(YT)}`), YT);
});

test('빈 값·잘못된 값은 홈으로', () => {
  for (const path of [
    'lifecuration://analyze',
    'lifecuration://analyze?',
    'lifecuration://analyze?url=',
    'lifecuration://analyze?url=%20',
    'lifecuration://analyze?url=not-a-link',
    'lifecuration://analyze?url=%E0%A4%A',
    'lifecuration://analyze?link=https://youtu.be/a',
    'lifecuration://analyze?url=https%3A%2F%2F',
  ]) {
    assert.equal(analyzeDeepLinkTarget(path), '/', path);
  }
});

test('지원 플랫폼(YouTube·Instagram·TikTok)이 아닌 링크는 홈으로', () => {
  for (const url of [
    'https://example.com/a',
    'https://naver.me/abc',
    'https://youtube.com.evil.example/shorts/x',
    'https://169.254.169.254/latest/meta-data',
    'http://localhost:54321/functions/v1/analyze',
  ]) {
    assert.equal(analyzeDeepLinkTarget(ANALYZE_DEEP_LINK_PREFIX + encodeURIComponent(url)), '/', url);
  }
  for (const url of ['https://www.instagram.com/reel/C1/?igsh=x', 'https://vt.tiktok.com/ZSabc/', 'https://youtu.be/abc']) {
    assert.equal(
      analyzeDeepLinkTarget(ANALYZE_DEEP_LINK_PREFIX + encodeURIComponent(url)),
      target(encodeURIComponent(url)),
      url,
    );
  }
});

test('딥링크 경로의 url·source 는 라우터 파라미터로 그대로 읽힌다', () => {
  const t = analyzeDeepLinkTarget('lifecuration://analyze?url=https://www.youtube.com/watch?v=abc&si=x')!;
  const q = new URLSearchParams(t.split('?').slice(1).join('?'));
  assert.equal(q.get('url'), 'https://www.youtube.com/watch?v=abc&si=x');
  assert.equal(q.get('source'), LINK_SOURCE);
});

test('확인 카드의 짧은 링크: 호스트 + 경로, 쿼리·www 제외, 길면 줄임', () => {
  assert.equal(shortLinkLabel('https://www.youtube.com/shorts/abc?si=xyz'), 'youtube.com/shorts/abc');
  assert.equal(shortLinkLabel('https://www.instagram.com/reel/C1/?igsh=x#a'), 'instagram.com/reel/C1');
  assert.equal(shortLinkLabel('https://youtu.be/'), 'youtu.be');
  const long = shortLinkLabel(`https://www.tiktok.com/@${'a'.repeat(60)}/video/1`, 30);
  assert.equal([...long].length, 30);
  assert.ok(long.endsWith('…'));
});

test('analyze 딥링크가 아니면 null (다른 처리에 맡긴다)', () => {
  for (const path of [
    'lifecuration://expo-sharing?x=1',
    'lifecuration://auth-callback?code=abc',
    'lifecuration://analyzer?url=https://youtu.be/a',
    '/my',
    '/',
    '',
  ]) {
    assert.equal(analyzeDeepLinkTarget(path), null, path);
    assert.equal(isAnalyzeDeepLink(path), false, path);
  }
});

test('카카오 콜백과 겹치지 않는다', () => {
  const path = ANALYZE_DEEP_LINK_PREFIX + encodeURIComponent(YT);
  assert.equal(isAuthCallbackPath(path), false);
  assert.equal(isAnalyzeDeepLink('lifecuration://auth-callback?code=abc'), false);
});

test('접두사는 app.json scheme 과 같다', () => {
  assert.equal(ANALYZE_DEEP_LINK_PREFIX, 'lifecuration://analyze?url=');
});
