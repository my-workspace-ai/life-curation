import { test } from 'node:test';
import assert from 'node:assert/strict';

import { revealDelta } from '../keyboardReveal.ts';

const base = { viewTop: 100, visibleBottom: 500, margin: 12 };

test('이미 보이면 움직이지 않는다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: 200, fieldBottom: 240, blockBottom: 300 }), 0);
});

test('입력칸은 보이지만 아래 저장 버튼이 가리면 버튼까지 올린다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: 400, fieldBottom: 440, blockBottom: 560 }), 560 + 12 - 500);
});

test('묶음이 보이는 높이보다 크면 입력칸 위가 잘리지 않는 만큼만 올린다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: 300, fieldBottom: 340, blockBottom: 900 }), 300 - 100 - 12);
});

test('입력칸 자체가 보이는 높이보다 크면 아래(커서)를 보인다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: 150, fieldBottom: 700, blockBottom: 760 }), 700 + 12 - 500);
});

test('입력칸이 위로 잘렸으면 내린다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: 60, fieldBottom: 100, blockBottom: 160 }), 60 - 100 - 12);
});

test('묶음이 없으면 입력칸 기준', () => {
  assert.equal(revealDelta({ ...base, fieldTop: 480, fieldBottom: 520, blockBottom: null }), 520 + 12 - 500);
});
