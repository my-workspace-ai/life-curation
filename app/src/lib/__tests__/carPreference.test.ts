import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HAS_CAR_KEY,
  createHasCarStore,
  defaultTransport,
  hasCarOfTransport,
  initialTransport,
  parseHasCar,
  shouldAskHasCar,
} from '../carPreference.ts';
import { pollCourseArgs, draftTransport, DRAFT_TRANSPORT } from '../pollCourse.ts';

const memory = (init: Record<string, string> = {}) => {
  const data = new Map(Object.entries(init));
  const writes: Array<[string, string]> = [];
  return {
    data,
    writes,
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      writes.push([k, v]);
      data.set(k, v);
    },
  };
};

test('hasCar: 저장값 읽기. 모르는 값은 묻지 않은 것으로 본다', () => {
  assert.equal(HAS_CAR_KEY, 'lc.hasCar');
  assert.equal(parseHasCar('true'), true);
  assert.equal(parseHasCar('false'), false);
  assert.equal(parseHasCar(null), null);
  assert.equal(parseHasCar('yes'), null);
  assert.equal(parseHasCar(undefined), null);
});

test('기본 이동수단: 차가 있으면 자동차, 없거나 모르면 걷기', () => {
  assert.equal(defaultTransport(true), 'car');
  assert.equal(defaultTransport(false), 'walk');
  assert.equal(defaultTransport(null), 'walk');
});

test('칩으로 고른 이동수단을 hasCar 로 기억한다', () => {
  assert.equal(hasCarOfTransport('car'), true);
  assert.equal(hasCarOfTransport('walk'), false);
  assert.equal(hasCarOfTransport('transit'), false);
});

test('처음 이동수단: 이어서 보는 초안이 있으면 그 값, 없으면 hasCar', () => {
  assert.equal(initialTransport('transit', true), 'transit');
  assert.equal(initialTransport(undefined, true), 'car');
  assert.equal(initialTransport(undefined, null), 'walk');
});

test('한 번만 묻는다: 답이 없고 이어서 보는 초안이 없을 때만', () => {
  assert.equal(shouldAskHasCar(null, false), true);
  assert.equal(shouldAskHasCar(null, true), false);
  assert.equal(shouldAskHasCar(true, false), false);
  assert.equal(shouldAskHasCar(false, false), false);
});

test('저장소: 읽은 값을 기억하고, 바꾸면 저장하고 알린다', async () => {
  const s = memory({ [HAS_CAR_KEY]: 'true' });
  const store = createHasCarStore(s);
  assert.equal(store.peek(), undefined);
  assert.equal(await store.load(), true);
  assert.equal(store.peek(), true);
  const seen: Array<boolean | null> = [];
  const off = store.subscribe((v) => seen.push(v));
  await store.set(false);
  assert.deepEqual(s.writes, [[HAS_CAR_KEY, 'false']]);
  assert.equal(store.peek(), false);
  // 같은 값은 다시 쓰지 않는다
  await store.set(false);
  assert.equal(s.writes.length, 1);
  off();
  await store.set(true);
  assert.deepEqual(seen, [false]);
  assert.equal(s.data.get(HAS_CAR_KEY), 'true');
});

test('저장소: 읽기·쓰기가 실패해도 던지지 않는다', async () => {
  const store = createHasCarStore({
    getItem: async () => {
      throw new Error('x');
    },
    setItem: async () => {
      throw new Error('y');
    },
  });
  assert.equal(await store.load(), null);
  await store.set(true);
  // 기기에 쓰지 못해도 앱이 켜져 있는 동안은 답을 따른다
  assert.equal(store.peek(), true);
});

test('저장소: 읽는 중에 답하면 읽은 값이 덮어쓰지 않는다', async () => {
  let release: (v: string | null) => void = () => {};
  const store = createHasCarStore({ getItem: () => new Promise((r) => (release = r)), setItem: async () => {} });
  const loading = store.load();
  await store.set(true);
  release(null);
  assert.equal(await loading, true);
  assert.equal(store.peek(), true);
});

test('투표 코스 초안: hasCar 가 true 면 자동차, 아니면 걷기. 저장 인자에 담는다', () => {
  assert.equal(DRAFT_TRANSPORT, 'walk');
  assert.equal(draftTransport(true), 'car');
  assert.equal(draftTransport(false), 'walk');
  assert.equal(draftTransport(null), 'walk');
  const args = pollCourseArgs({ region: '성수' }, [], null, 'car');
  assert.equal(args.p_transport, 'car');
  assert.equal(pollCourseArgs({ region: '성수' }, [], null).p_transport, 'walk');
});
