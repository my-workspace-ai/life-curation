import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickToolsOpen, pickToolsToggle } from '../pollPickEdit.ts';
import { OPTIONS_MIN } from '../polls.ts';

test('후보 고치기: 후보가 충분하면 접어 두고 누를 때만 펼친다', () => {
  assert.equal(pickToolsOpen(false, 3), false);
  assert.equal(pickToolsOpen(true, 3), true);
  assert.deepEqual(pickToolsToggle(false, 3), { label: '후보 고치기', a11y: '후보를 바꾸거나 빼거나 더 넣기' });
  assert.deepEqual(pickToolsToggle(true, 3), { label: '고치기 끝', a11y: '후보 고치기 접기' });
});

test('후보 고치기: 후보가 모자라면 저절로 펼치고 접기 링크는 숨긴다', () => {
  assert.equal(pickToolsOpen(false, OPTIONS_MIN - 1), true);
  assert.equal(pickToolsOpen(false, 0), true);
  assert.equal(pickToolsToggle(false, OPTIONS_MIN - 1), null);
  assert.equal(pickToolsOpen(false, OPTIONS_MIN), false);
  assert.notEqual(pickToolsToggle(false, OPTIONS_MIN), null);
});
