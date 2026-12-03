// 약속 알림 예약: 날짜 변경·다녀옴·로그아웃 때 취소, 권한, 다른 예약과 겹치지 않는 id (planReminderSync.ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { beforeEach, test } from 'node:test';

import { dayNumberToDate, localDayNumber } from '../localDay.ts';

register('./support/drawerHook.mjs', import.meta.url);
const { ctl, emit, scheduled, supabase } = await import('./support/drawerStub.mjs');
const sync = await import('../planReminderSync.ts');
console.log = () => {};

const today = localDayNumber(new Date(), 540);
const course = (id: string, days: number, over: object = {}) => ({ id, status: 'planned', title: 't', course_date: dayNumberToDate(today + days), created_at: '2026-01-01T00:00:00Z', course_stops: [], ...over });
const tick = () => new Promise((r) => setTimeout(r, 20));
const ids = () => [...scheduled.keys()].sort();

beforeEach(async () => {
  emit('SIGNED_OUT');
  await tick();
  emit('SIGNED_IN', { user: { id: 'u' } });
  await tick();
  Object.assign(ctl, { permission: 'granted', rows: [course('a', 3)], calls: [], stored: null, onSchedule: null });
  scheduled.clear();
});

test('예약하고, 날짜를 바꾸거나 다녀오거나 지우면 다시 예약한다', async () => {
  scheduled.set('drawer-nudge-0', {});
  await sync.loadPlans();
  await tick();
  assert.deepEqual(ids(), ['drawer-nudge-0', 'plan-reminder-0', 'plan-reminder-1']);
  ctl.rows = [course('a', 3, { status: 'done' })];
  await sync.loadPlans();
  await tick();
  assert.deepEqual(ids(), ['drawer-nudge-0']);
  ctl.rows = [course('a', 9)];
  await sync.loadPlans();
  await tick();
  const at = scheduled.get('plan-reminder-0').trigger.date as Date;
  assert.equal(localDayNumber(at, 540), today + 8);
  ctl.rows = [];
  await sync.loadPlans();
  await tick();
  assert.deepEqual(ids(), ['drawer-nudge-0']);
});

test('로그아웃하면 지우고, 예약하는 도중에 로그아웃해도 남지 않는다', async () => {
  await sync.loadPlans();
  await tick();
  assert.equal(ids().length, 2);
  emit('SIGNED_OUT');
  await tick();
  assert.deepEqual(ids(), []);
  emit('SIGNED_IN', { user: { id: 'u' } });
  await tick();
  ctl.onSchedule = () => {
    ctl.onSchedule = null;
    emit('SIGNED_OUT');
  };
  await sync.loadPlans();
  await tick();
  assert.deepEqual(ids(), []);
});

test('오프라인이라 비어 있는 세션이면 지우지 않는다', async () => {
  await sync.loadPlans();
  await tick();
  ctl.stored = { user: { id: 'u' } };
  emit('INITIAL_SESSION', null);
  await tick();
  assert.equal(ids().length, 2);
  assert.equal(await sync.loadPlans(), null, '로그인을 확인하지 못하면 다시 예약하지 않는다');
  assert.equal(ids().length, 2);
});

test('권한이 없으면 예약하지 않고, 읽지 못하면 예약을 그대로 둔다', async () => {
  await sync.loadPlans();
  await tick();
  const from = supabase.from;
  supabase.from = () => ({ ...from(), select: () => ({ order: () => ({ limit: () => ({ abortSignal: () => Promise.resolve({ data: null, error: { code: 'x' } }) }) }) }) }) as never;
  const r = await sync.loadPlans();
  supabase.from = from;
  await tick();
  assert.equal(r?.complete, false);
  assert.equal(ids().length, 2);
  ctl.permission = 'denied';
  await sync.loadPlans();
  await tick();
  assert.deepEqual(ids(), []);
});

test('날짜를 정해 저장했을 때만 권한을 묻는다', async () => {
  await sync.planSaved(null);
  assert.deepEqual(ctl.calls, []);
  await sync.planSaved('2026-12-05');
  assert.deepEqual(ctl.calls, ['ask']);
});

test('담은 약속이 바뀌면 다시 담을 때까지 그 코스만 알리지 않는다', async () => {
  const token = 'a'.repeat(32);
  const box = (changed: boolean) => Promise.resolve({ plans: [{ token, courseId: 'r', title: '', date: null, placeName: null, stopCount: 1, changed, replaceable: true }], shares: null, newCount: 0, next: null });
  ctl.rows = [course('a', 3), course('r', 6, { received_token: token })];
  await sync.loadPlans(box(false));
  await tick();
  assert.equal(ids().length, 4);
  const plans = await sync.loadPlans(box(true));
  await tick();
  assert.deepEqual([...scheduled.values()].map((n) => n.content.data.url), Array(2).fill('lifecuration://course/a'));
  assert.deepEqual(sync.steady(plans!).map((c) => c.id), ['a']);
  // 다시 담으면 새 날짜로 예약한다
  ctl.rows = [course('a', 3), course('r', 9, { received_token: token })];
  await sync.loadPlans(box(false));
  await tick();
  assert.equal(ids().length, 4);
  assert.equal(localDayNumber(scheduled.get('plan-reminder-3').trigger.date as Date, 540), today + 9);
});
