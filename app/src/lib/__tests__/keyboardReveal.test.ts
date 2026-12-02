import { test } from 'node:test';
import assert from 'node:assert/strict';

import { keyboardTopOf, revealDelta } from '../keyboardReveal.ts';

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

/** 한 번 움직인 뒤 다시 재도 더 움직이지 않아야 한다 */
const settles = (f: { fieldTop: number; fieldBottom: number; blockBottom: number }) => {
  const d = revealDelta({ ...base, ...f });
  return revealDelta({ ...base, fieldTop: f.fieldTop - d, fieldBottom: f.fieldBottom - d, blockBottom: f.blockBottom - d });
};

test('보이는 높이보다 큰 입력칸에서 위아래로 오가지 않는다', () => {
  assert.equal(settles({ fieldTop: 150, fieldBottom: 700, blockBottom: 760 }), 0);
  assert.equal(settles({ fieldTop: -300, fieldBottom: 250, blockBottom: 310 }), 0);
  assert.equal(settles({ fieldTop: 112, fieldBottom: 488.5, blockBottom: 520 }), 0);
});

test('보이는 높이보다 큰 입력칸의 가운데를 고칠 때는 움직이지 않는다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: -100, fieldBottom: 700, blockBottom: 760 }), 0);
});

test('보이는 높이보다 큰 입력칸의 끝에 이어 쓰면 길어진 만큼 따라간다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: -100, fieldBottom: 528, blockBottom: 600, grew: 40 }), 40);
  assert.equal(revealDelta({ ...base, fieldTop: 80, fieldBottom: 900, blockBottom: 960, grew: 600 }), 900 + 12 - 500);
  assert.equal(revealDelta({ ...base, fieldTop: -100, fieldBottom: 700, blockBottom: 760, grew: 40 }), 0);
});

test('위로 잘린 큰 입력칸을 내려도 아래(커서)가 키보드에 가리지 않는다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: -100, fieldBottom: 400, blockBottom: 460 }), 400 + 12 - 500);
});

test('화면 위로 벗어난 입력칸을 되돌린다', () => {
  assert.equal(revealDelta({ ...base, fieldTop: 32, fieldBottom: 104, blockBottom: 160 }), 32 - 100 - 12);
});

test('keyboardTopOf: 앱이 백그라운드로 갈 때 오는 높이 0짜리 이벤트는 무시한다', () => {
  assert.equal(keyboardTopOf({ screenY: 0, height: 0 }, 874), null);
});

test('keyboardTopOf: 좌표를 쓰고, 좌표 없이 높이만 오면 화면 아래에서 뺀다', () => {
  assert.equal(keyboardTopOf({ screenY: 566, height: 308 }, 874), 566);
  assert.equal(keyboardTopOf({ screenY: 0, height: 308 }, 874), 566);
});
