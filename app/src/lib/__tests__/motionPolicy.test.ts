import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultHaptic,
  enterPlan,
  exitPlan,
  flyAwayFrame,
  hapticPlan,
  pressedTarget,
  staggerDelay,
  type HapticIntent,
  type PressFeedback,
} from '../motionPolicy.ts';
import { duration, momentMotion, motion, press } from '../../theme/tokens.ts';

const KINDS: PressFeedback[] = ['button', 'chip', 'card', 'row', 'link'];

test('pressedTarget: 동작 줄이기가 꺼져 있으면 토큰 값 그대로', () => {
  for (const k of KINDS) {
    assert.deepEqual(pressedTarget(k, false), { scale: press.scale[k], opacity: press.opacity[k] });
  }
});

test('pressedTarget: 동작 줄이기면 크기는 그대로, 흐림은 reducedOpacity 이하', () => {
  for (const k of KINDS) {
    const t = pressedTarget(k, true);
    assert.equal(t.scale, 1);
    assert.ok(t.opacity <= press.reducedOpacity, `${k}: ${t.opacity}`);
    assert.ok(t.opacity <= press.opacity[k]);
  }
  // 원래 더 흐린 글자 버튼은 그 값을 유지한다
  assert.equal(pressedTarget('link', true).opacity, press.opacity.link);
});

test('pressedTarget: 모든 종류가 눌렀을 때 눈에 띄는 변화가 있다', () => {
  for (const k of KINDS) {
    const t = pressedTarget(k, false);
    assert.ok(t.scale < 1 || t.opacity < 1, k);
    assert.ok(t.scale >= 0.9 && t.opacity >= 0.4, `${k} 과한 변화`);
  }
});

test('row·link 는 화면 폭 요소라 크기를 바꾸지 않는다', () => {
  assert.equal(pressedTarget('row', false).scale, 1);
  assert.equal(pressedTarget('link', false).scale, 1);
});

test('hapticPlan: 의도별 진동', () => {
  const cases: Array<[HapticIntent, ReturnType<typeof hapticPlan>]> = [
    ['selection', { type: 'selection' }],
    ['soft', { type: 'impact', style: 'light' }],
    ['destructive', { type: 'impact', style: 'medium' }],
    ['success', { type: 'notification', kind: 'success' }],
    ['warning', { type: 'notification', kind: 'warning' }],
    ['error', { type: 'notification', kind: 'error' }],
  ];
  for (const [intent, plan] of cases) assert.deepEqual(hapticPlan(intent), plan, intent);
});

test('defaultHaptic: 고르기(chip)만 selection, 나머지는 누를 때 진동 없음', () => {
  assert.equal(defaultHaptic('chip'), 'selection');
  for (const k of ['button', 'card', 'row', 'link'] as const) assert.equal(defaultHaptic(k), null);
});

test('enterPlan: 동작 줄이기면 이동 없이 같은 시간 동안 옅게 나타난다', () => {
  assert.deepEqual(enterPlan(false), { durationMs: motion.enterMs, delayMs: 0, offsetY: motion.enterOffset, scale: 1 });
  assert.deepEqual(enterPlan(true), { durationMs: motion.enterMs, delayMs: 0, offsetY: 0, scale: 1 });
  assert.equal(enterPlan(false, 2).delayMs, 2 * momentMotion.staggerMs);
  assert.equal(enterPlan(true, 2).delayMs, 2 * momentMotion.staggerMs);
});

test('exitPlan: 동작 줄이기면 크기 변화 없이 사라진다', () => {
  assert.equal(exitPlan(false).scale, motion.exitScale);
  assert.equal(exitPlan(true).scale, 1);
  assert.equal(exitPlan(true).durationMs, motion.exitMs);
});

test('staggerDelay: 음수·비정상은 0, staggerMax 뒤로는 같은 지연', () => {
  assert.equal(staggerDelay(0), 0);
  assert.equal(staggerDelay(-3), 0);
  assert.equal(staggerDelay(Number.NaN), 0);
  assert.equal(staggerDelay(1), momentMotion.staggerMs);
  assert.equal(staggerDelay(momentMotion.staggerMax), momentMotion.staggerMax * momentMotion.staggerMs);
  assert.equal(staggerDelay(momentMotion.staggerMax + 10), momentMotion.staggerMax * momentMotion.staggerMs);
});

test('flyAwayFrame: 동작 줄이기면 제자리에서 옅어진다', () => {
  assert.deepEqual(flyAwayFrame(0.5, 400, true), { opacity: 0.5, translateX: 0, rotateDeg: 0 });
  const f = flyAwayFrame(1, 400, false);
  assert.equal(f.opacity, 0);
  assert.equal(f.translateX, 400 * motion.flyAwayDistance);
  assert.equal(f.rotateDeg, motion.flyAwayRotateDeg);
  assert.deepEqual(flyAwayFrame(2, 400, true), flyAwayFrame(1, 400, true));
});

test('지속 시간 토큰: 네 단계가 커지는 순서이고, 모션 토큰이 그 단계를 쓴다', () => {
  assert.ok(duration.press < duration.fast && duration.fast < duration.base && duration.base < duration.slow);
  const steps = new Set<number>(Object.values(duration));
  for (const v of [motion.enterMs, motion.exitMs, motion.flyAwayMs, momentMotion.dropMs, momentMotion.fadeMs, momentMotion.foldMs]) {
    assert.ok(steps.has(v), `${v}ms 는 duration 단계가 아니다`);
  }
  // 와우 모먼트는 0.5초 안에 끝난다
  assert.ok(momentMotion.phraseDelayMs + momentMotion.fadeMs <= 500);
  assert.ok(momentMotion.dropMs <= 500 && momentMotion.foldMs <= 500);
});
