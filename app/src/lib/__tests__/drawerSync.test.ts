// 서랍: 약속 조회 실패, 알림 예약과 로그아웃 순서 (drawerClient.ts·drawerNudgeSync.ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { beforeEach, test } from 'node:test';

import { dayNumberToDate, localDayNumber } from '../localDay.ts';
import { REMINDER_LOG_KEY } from '../reminderLog.ts';
import type { SavedPost } from '../myPosts.ts';

register('./support/drawerHook.mjs', import.meta.url);
const { ctl, emit, scheduled, store, supabase } = await import('./support/drawerStub.mjs');
const client = await import('../drawerClient.ts');
const sync = await import('../drawerNudgeSync.ts');
const { placeFadeStage } = await import('../fading.ts');
console.log = () => {};

const STATE_KEY = 'lifecuration.drawer.nudge.v1';
const HOLDS_KEY = 'lifecuration.drawer.holds.v1';
const today = localDayNumber(new Date(), 540);
const inDays = (n: number) => dayNumberToDate(today + n);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const row = (id: string, over: object = {}) => ({ id, place_name: id, drawer_on: null, later_at: null, fade_from: null, visited_at: null, ...over });
const rows = (...places: object[]) => [{ id: 'p', source_platform: 'youtube', caption: '', created_at: '2026-01-01T00:00:00Z', places }];
const posts = (...ids: string[]) => [{ id: 'p', createdAt: null, places: ids.map((id, i) => ({ id, place_name: id, drawerOn: inDays(9 + i * 7) })) }] as unknown as SavedPost[];
const tick = () => new Promise((r) => setTimeout(r, 20));
/** 방금 읽기 시작한 목록의 순서 */
const seq = async () => (await client.loadSavedPosts('u', { postId: 'p' })).seq;
const fail = () => ({ data: null, error: { code: '57014' } });
const held = () => ({ data: [{ place_id: 'h', kind: 'course', until_on: inDays(3) }], error: null });

beforeEach(async () => {
  emit('SIGNED_OUT');
  await tick();
  emit('SIGNED_IN', { user: { id: 'u' } });
  await tick();
  Object.assign(ctl, { permission: 'granted', rows: rows(row('h', { drawer_on: inDays(-20) })), rpc: {}, calls: [], onSchedule: null });
  scheduled.clear();
  store.clear();
});

const stageOf = (r: Awaited<ReturnType<typeof client.loadSavedPosts>>) => placeFadeStage(r.posts![0], r.posts![0].places[0], new Date());

test('약속 조회 실패: 남긴 결과가 없으면 서랍으로 내리지 않고 재공유로 꺼내지 않는다', async () => {
  ctl.rpc.drawer_holds = fail;
  const r = await client.loadSavedPosts('u');
  assert.deepEqual([r.holds, stageOf(r)], ['unknown', 'forgotten']);
  ctl.calls.length = 0;
  assert.equal(await client.takeOutPost('p'), 0);
  assert.deepEqual(ctl.calls, ['drawer_holds']);
  ctl.rpc.drawer_holds = () => { throw new TypeError('Network'); };
  assert.equal((await client.loadSavedPosts('u')).holds, 'unknown');
});

test('약속 조회 실패: 같은 회원의 마지막 결과로 보여 주고 다른 회원의 결과는 쓰지 않는다', async () => {
  ctl.rpc.drawer_holds = held;
  assert.deepEqual([stageOf(await client.loadSavedPosts('u'))], ['fresh']);
  await tick();
  ctl.rpc.drawer_holds = fail;
  const r = await client.loadSavedPosts('u');
  assert.deepEqual([r.holds, stageOf(r)], ['saved', 'fresh']);
  assert.equal(await client.takeOutPost('p'), 0, '방금 확인한 약속이 아니면 꺼내지 않는다');
  assert.equal((await client.loadSavedPosts('other')).holds, 'unknown');
});

test('약속: 로그아웃하면 지우고, 조회 중에 로그아웃하면 남기지 않는다', async () => {
  ctl.rpc.drawer_holds = held;
  await client.loadSavedPosts('u');
  await tick();
  assert.ok(store.has(HOLDS_KEY));
  let done!: (v: unknown) => void;
  ctl.rpc.drawer_holds = () => new Promise((resolve) => (done = resolve));
  const loading = client.loadSavedPosts('u');
  await tick();
  emit('SIGNED_OUT');
  await tick();
  assert.ok(!store.has(HOLDS_KEY));
  done(held());
  await loading;
  await tick();
  assert.ok(!store.has(HOLDS_KEY));
});

test('서랍 시작은 내 장소 목록에서만 한다', async () => {
  ctl.rows = rows(row('n'));
  await client.loadSavedPosts('u', { postId: 'p' });
  await client.takeOutPost('p');
  await client.loadSavedPosts('u');
  assert.ok(!ctl.calls.includes('start_drawer'));
  await client.loadSavedPosts('u', { start: true });
  assert.ok(ctl.calls.includes('start_drawer'));
});

test('알림: 목록을 읽는 동안 로그아웃하면 예약하지 않는다', async () => {
  emit('SIGNED_OUT');
  await sync.syncDrawerNudges('u', posts('a'), await seq());
  assert.equal(scheduled.size, 0);
  assert.ok(!store.has(STATE_KEY));
  // 다른 회원으로 로그인한 뒤 이전 회원의 목록이 도착해도 같다
  emit('SIGNED_IN', { user: { id: 'other' } });
  await sync.syncDrawerNudges('u', posts('a'), await seq());
  assert.equal(scheduled.size, 0);
  // 이전 회원의 목록을 기억했다가 설정에서 다시 예약하지 않는다
  await sync.setNudgeEnabled(true);
  assert.equal(scheduled.size, 0);
});

test('알림: 예약하는 도중에 로그아웃해도 남지 않는다', async () => {
  for (const stop of [0, 1, 2]) {
    emit('SIGNED_IN', { user: { id: 'u' } });
    await tick();
    let n = 0;
    ctl.onSchedule = () => {
      if (n++ === stop) emit('SIGNED_OUT');
    };
    await sync.syncDrawerNudges('u', posts('a', 'b', 'c'), await seq());
    await tick();
    assert.equal(scheduled.size, 0, `${stop}번째`);
    assert.ok(!store.has(STATE_KEY));
  }
});

test('알림: 세션 저장값만 사라지고 이벤트가 늦어도 되돌린다', async () => {
  ctl.onSchedule = () => (ctl.session = null);
  await sync.syncDrawerNudges('u', posts('a', 'b'), await seq());
  assert.equal(scheduled.size, 0);
  assert.ok(!store.has(STATE_KEY));
});

test('알림: 앱을 열었을 때 세션이 끝나 있으면 남은 예약을 지운다', async () => {
  await sync.syncDrawerNudges('u', posts('a'), await seq());
  assert.equal(scheduled.size, 1);
  emit('INITIAL_SESSION', null);
  await tick();
  assert.equal(scheduled.size, 0);
});

const sentState = (at: string) => store.set(STATE_KEY, JSON.stringify({ userId: 'u', planned: [{ at, placeIds: ['q'] }] }));
const logged = () => Object.keys(JSON.parse(store.get(REMINDER_LOG_KEY) ?? '{}'));

test('알림 해제: 보낸 것만 기록하고 남은 예정은 저장값까지 지운다', async () => {
  sentState(new Date(Date.now() + 60_000).toISOString());
  scheduled.set('drawer-nudge-0', {});
  await sync.setNudgeEnabled(false);
  assert.equal(scheduled.size, 0);
  assert.ok(!store.has(STATE_KEY));
  await sync.syncDrawerNudges('u', [], await seq());
  assert.deepEqual(logged(), []);
  store.clear();
  sentState(ago(3_600_000));
  await sync.setNudgeEnabled(false);
  assert.deepEqual(logged(), ['q'], '해제하기 전에 보낸 알림');
});

test('알림: 권한을 거부했으면 노출로 기록하지 않고 저장값을 지운다', async () => {
  sentState(ago(3_600_000));
  ctl.permission = 'denied';
  await sync.syncDrawerNudges('u', posts('a'), await seq());
  assert.deepEqual(logged(), []);
  assert.equal(scheduled.size, 0);
  assert.ok(!store.has(STATE_KEY));
  // 다시 허용하면 읽어 둔 목록으로 예약한다
  ctl.permission = 'granted';
  await sync.resyncDrawerNudges();
  assert.equal(scheduled.size, 1);
});

test('알림: 게시물 화면에서 바꾸면 목록을 다시 읽어 예약한다. 약속을 모르면 그대로 둔다', async () => {
  await sync.syncDrawerNudges('u', posts('a'), await seq());
  assert.equal(scheduled.size, 1);
  ctl.rows = rows(row('a', { later_at: ago(0) }));
  ctl.rpc.drawer_holds = fail;
  await sync.refreshDrawerNudges();
  assert.equal(scheduled.size, 1);
  ctl.rpc = {};
  await sync.refreshDrawerNudges();
  assert.equal(scheduled.size, 0);
});

const delayed = (ms: number, data: () => unknown) => () => {
  const q: any = { select: () => q, eq: () => q, order: () => q, then: (f: any, r: any) => new Promise((ok) => setTimeout(ok, ms)).then(() => ({ data: data(), error: null })).then(f, r) };
  return q;
};
const withFrom = async (froms: (() => unknown)[], work: () => Promise<unknown>) => {
  const plain = supabase.from;
  supabase.from = (() => froms.shift()!()) as typeof plain;
  try {
    await work();
  } finally {
    supabase.from = plain;
  }
};
const far = () => rows(row('a', { drawer_on: inDays(60) }));

test('알림: 늦게 온 이전 목록이 최신 예약을 덮지 않는다', async () => {
  const soon = () => rows(row('a', { drawer_on: inDays(9) }));
  await withFrom([delayed(60, soon), delayed(5, far)], () => Promise.all([sync.refreshDrawerNudges(), sync.refreshDrawerNudges()]));
  assert.equal(scheduled.size, 0);
  // 순서대로 오면 나중 목록을 사용한다
  await withFrom([delayed(5, far), delayed(60, soon)], () => Promise.all([sync.refreshDrawerNudges(), sync.refreshDrawerNudges()]));
  assert.equal(scheduled.size, 1);
});

test('알림: 화면 목록 읽기가 늦게 끝나도 게시물에서 바꾼 뒤의 예약을 덮지 않는다', async () => {
  const soon = () => rows(row('a', { drawer_on: inDays(9) }));
  let screen!: ReturnType<typeof client.loadSavedPosts>;
  await withFrom([delayed(60, soon), delayed(5, far)], async () => {
    screen = client.loadSavedPosts('u');
    await sync.refreshDrawerNudges();
    await screen;
  });
  const r = await screen;
  await sync.syncDrawerNudges('u', r.posts!, r.seq);
  assert.equal(scheduled.size, 0);
  // 설정을 다시 활성화해도 최신 목록으로 예약한다
  await sync.setNudgeEnabled(true);
  assert.equal(scheduled.size, 0);
});

test('약속: 계정이 바뀐 뒤에 온 이전 회원의 응답을 남기지 않는다', async () => {
  let done!: (v: unknown) => void;
  ctl.rpc.drawer_holds = () => new Promise((resolve) => (done = resolve));
  const loading = client.loadSavedPosts('u');
  await tick();
  emit('SIGNED_IN', { user: { id: 'other' } });
  ctl.rpc.drawer_holds = () => ({ data: [], error: null });
  await client.loadSavedPosts('other');
  done(held());
  await loading;
  await tick();
  assert.equal(JSON.parse(store.get(HOLDS_KEY)!).userId, 'other');
});

test('오프라인이라 비어 있는 세션이면 예약과 저장한 약속을 지우지 않는다', async () => {
  ctl.rpc.drawer_holds = held;
  await client.loadSavedPosts('u');
  await sync.syncDrawerNudges('u', posts('a'), await seq());
  await tick();
  const before = scheduled.size;
  assert.ok(before > 0);
  ctl.stored = { user: { id: 'u' } };
  emit('INITIAL_SESSION', null);
  await tick();
  ctl.stored = null;
  assert.equal(scheduled.size, before);
  assert.ok(store.has(HOLDS_KEY));
});
