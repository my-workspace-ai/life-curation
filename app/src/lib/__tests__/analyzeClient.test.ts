import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFailure, isRetryable, TIMEOUT_MS, type FailureCode } from '../analyzeClient.ts';

test('타임아웃은 45초 (백엔드 Claude 20초 + 캡션 수집 10초 + 여유)', () => {
  assert.equal(TIMEOUT_MS, 45_000);
});

test('재시도해도 소용없는 오류는 retryable=false', () => {
  const never: FailureCode[] = ['UNSUPPORTED_URL', 'BAD_REQUEST', 'CONFIG_MISSING', 'UNAUTHORIZED'];
  for (const code of never) assert.equal(isRetryable(code), false, code);
});

test('일시적일 수 있는 오류는 retryable=true', () => {
  const maybe: FailureCode[] = ['CAPTION_FETCH_FAILED', 'LLM_FAILED', 'TIMEOUT', 'NETWORK_ERROR', 'INVALID_RESPONSE'];
  for (const code of maybe) assert.equal(isRetryable(code), true, code);
});

test('describeFailure: 원인이 드러나는 제목 + 서버 메시지 유지', () => {
  const d = describeFailure({
    ok: false,
    platform: null,
    error: { code: 'UNAUTHORIZED', message: 'HTTP 401', httpStatus: 401 },
  });
  assert.equal(d.title, '앱 설정(Supabase 키)을 확인하세요');
  assert.equal(d.message, 'HTTP 401');
  assert.equal(d.retryable, false);

  const u = describeFailure({
    ok: false,
    platform: null,
    error: { code: 'UNSUPPORTED_URL', message: 'naver blog' },
  });
  assert.match(u.title, /지원하지 않는 링크/);
  assert.equal(u.retryable, false);
});
