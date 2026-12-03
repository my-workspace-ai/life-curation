import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadErrorText } from '../loadError.ts';

test('연결 문제와 갱신하지 못한 토큰은 연결 안내로 바꾼다', () => {
  for (const raw of ['Error: fetch failed: The network connection was lost.', 'TypeError: Network request failed', 'permission denied for table posts', 'JWT expired']) {
    assert.match(loadErrorText(raw), /인터넷 연결/);
  }
});

test('그 밖의 오류는 그대로 둔다', () => {
  assert.equal(loadErrorText('저장한 장소를 읽지 못했어요.'), '저장한 장소를 읽지 못했어요.');
});
