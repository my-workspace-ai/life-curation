import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterSelect, draftOf, dropDraft, putDraft, type ReviewDrafts } from '../reviewDraft.ts';

const A = { rating: 4, body: '맛있다' };
const NONE: ReviewDrafts = {};

test('draftOf: 초안 → 저장된 후기 → 빈 값 순', () => {
  assert.deepEqual(draftOf(NONE, 'a', null), { rating: null, body: '' });
  assert.deepEqual(draftOf(NONE, 'a', { rating: 5, body: null }), { rating: 5, body: '' });
  assert.deepEqual(draftOf({ a: A }, 'a', { rating: 5, body: null }), A);
});

test('putDraft: 칸마다 따로 보관하고, 저장된 후기와 같아지면 지운다', () => {
  const d = putDraft(putDraft(NONE, 'a', A, null), 'b', { rating: null, body: 'x' }, null);
  assert.deepEqual(d, { a: A, b: { rating: null, body: 'x' } });
  assert.deepEqual(putDraft(d, 'b', { rating: null, body: '' }, null), { a: A });
  assert.deepEqual(putDraft({ a: A }, 'a', { rating: 5, body: '좋다' }, { rating: 5, body: '좋다' }), {});
  assert.deepEqual(dropDraft(d, 'a'), { b: { rating: null, body: 'x' } });
});

test('afterSelect: 다른 칸·빈 지도·같은 칸을 눌러도 초안이 남고, 돌아오면 다시 열린다', () => {
  const drafts = { a: A };
  let s = { selectedId: 'a' as string | null, editingId: 'a' as string | null };
  s = afterSelect(s, 'b', drafts, false);
  assert.deepEqual(s, { selectedId: 'b', editingId: null });
  s = afterSelect(s, null, drafts, false);
  assert.deepEqual(s, { selectedId: null, editingId: null });
  s = afterSelect(s, 'a', drafts, false);
  assert.deepEqual(s, { selectedId: 'a', editingId: 'a' });
});

test('afterSelect: 같은 칸을 다시 고르면 빈 입력도 닫지 않는다. 고친 것이 없으면 떠날 때 닫힌다', () => {
  const s = { selectedId: 'a', editingId: 'a' };
  assert.deepEqual(afterSelect(s, 'a', NONE, false), s);
  assert.deepEqual(afterSelect(s, 'b', NONE, false), { selectedId: 'b', editingId: null });
});

test('저장 중에는 선택도 입력도 그대로', () => {
  const s = { selectedId: 'a', editingId: 'a' };
  for (const id of ['a', 'b', null]) assert.equal(afterSelect(s, id, { a: A }, true), s);
});
