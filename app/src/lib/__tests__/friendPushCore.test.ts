import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createFriendPush, EMPTY_PUSH_STATE, IN_FLIGHT_MS, parsePushState, PUSH_REFRESH_MS, PUSH_RETRY_MS, registerDue, type PushDeps } from '../friendPushCore.ts';

const A = 'user-a';
const B = 'user-b';

/** 서버(토큰 하나, 등록한 기기 키와 회원)와 기기를 흉내 낸다 */
function world(over: Partial<PushDeps> = {}) {
  const w = {
    raw: null as string | null, uid: A as string | null | undefined, online: true, allowed: true, remote: false, stops: 0, installed: true, saveFails: false, now: 1_000_000, tokens: 0, registers: 0,
    row: null as { user: string; key: string } | null, loseRegister: false, keys: 0,
  };
  const deps: PushDeps = {
    load: async () => w.raw,
    save: async (raw) => {
      if (w.saveFails) throw new Error('keychain');
      w.raw = raw;
    },
    installed: async () => w.installed,
    markInstalled: async () => { w.installed = true; },
    newKey: () => (w.keys += 1).toString(16).padStart(64, '0'),
    userId: async () => w.uid,
    allowed: async () => w.allowed,
    getToken: async () => {
      w.tokens += 1;
      if (!w.online) throw new Error('offline');
      w.remote = true;
      return 'ExponentPushToken[device]';
    },
    stopRemote: async () => { w.stops += 1; w.remote = false; },
    register: async (_t, key) => {
      w.registers += 1;
      if (!w.online || !w.uid) return { ok: false };
      if (w.row && w.row.user !== w.uid && w.row.key !== key) return { ok: true, value: false };
      w.row = { user: w.uid, key };
      return w.loseRegister ? { ok: false } : { ok: true, value: true };
    },
    registered: async (key) => (w.online ? { ok: true, value: w.row?.user === w.uid && w.row?.key === key } : { ok: false }),
    release: async (key) => {
      if (!w.online) return { ok: false };
      if (w.row?.key === key) w.row = null;
      return { ok: true, value: true };
    },
    now: () => w.now,
    ...over,
  };
  return { w, push: createFriendPush(deps), restart: () => createFriendPush(deps), state: () => parsePushState(w.raw) };
}

test('켜고 끈다. 직접 켜지 않은 회원은 시작·복귀로 등록되지 않는다', async () => {
  const { w, push } = world();
  await push.housekeep();
  assert.equal(await push.verify(), false);
  assert.equal(w.tokens, 0);
  assert.equal(await push.turnOn(), true);
  assert.deepEqual([await push.isOn(), w.row?.user, w.remote], [true, A, true]);
  await push.turnOff();
  assert.deepEqual([await push.isOn(), w.row, w.remote], [false, null, false]);
  await push.housekeep();
  assert.equal(w.tokens, 1);
});

test('복귀를 반복해도 하루에 한 번, 실패하면 10분에 한 번만 등록한다', async () => {
  const { w, push } = world();
  await push.turnOn();
  for (let i = 0; i < 20; i++) await push.housekeep();
  assert.equal(w.tokens, 1);
  w.now += PUSH_REFRESH_MS;
  await push.housekeep();
  await push.housekeep();
  assert.equal(w.tokens, 2);
  w.now += PUSH_REFRESH_MS;
  w.loseRegister = true;
  for (let i = 0; i < 5; i++) await push.housekeep();
  assert.deepEqual([w.tokens, await push.isOn()], [3, false]);
  w.now += PUSH_RETRY_MS;
  w.loseRegister = false;
  await push.housekeep();
  assert.deepEqual([w.tokens, await push.isOn()], [4, true]);
});

test('재진입: 토큰을 받을 때마다 다시 등록을 부르는 기기에서도 반복하지 않는다', async () => {
  let again: (() => Promise<unknown>) | null = null;
  const { w, push } = world({
    getToken: async () => {
      w.tokens += 1;
      // expo-notifications는 토큰을 돌려준 직후 이벤트를 보낸다
      if (w.tokens < 1_000) setTimeout(() => void again?.(), 0);
      return 'ExponentPushToken[device]';
    },
  });
  again = () => push.housekeep();
  await push.turnOn();
  await Promise.all(Array.from({ length: 10 }, () => push.housekeep()));
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(w.tokens, 1);
});

test('로그아웃: 서버와 기기에서 지우고 다시 로그인하면 이어서 쓴다', async () => {
  const { w, push } = world();
  await push.turnOn();
  await push.beforeSignOut();
  assert.deepEqual([w.row, w.remote], [null, false]);
  w.uid = null;
  await push.housekeep();
  w.uid = A;
  await push.housekeep();
  assert.deepEqual([w.row?.user, await push.isOn()], [A, true]);
});

test('오프라인 로그아웃: 기기 알림을 끄고 다음 연결 때 세션 없이 해제한다', async () => {
  const { w, push, restart, state } = world();
  await push.turnOn();
  w.online = false;
  await push.beforeSignOut();
  w.uid = null;
  assert.deepEqual([w.row?.user, w.remote], [A, false]);
  const next = restart();
  await next.housekeep();
  assert.equal(w.remote, false);
  w.online = true;
  await next.housekeep();
  assert.deepEqual([w.row], [null]);
  w.now += IN_FLIGHT_MS;
  await next.housekeep();
  assert.deepEqual(state().stale, []);
});

test('오프라인 로그아웃 뒤 다른 회원: 앞 회원의 등록을 지우기 전에는 켜지지 않는다', async () => {
  const { w, push } = world();
  await push.turnOn();
  w.online = false;
  await push.beforeSignOut();
  w.uid = B;
  assert.equal(await push.turnOn(), false);
  assert.deepEqual([await push.isOn(), w.remote], [false, false]);
  w.online = true;
  assert.equal(await push.turnOn(), true);
  assert.equal(w.row?.user, B);
});

test('등록 응답을 잃은 뒤 로그아웃해도 기기 키로 해제한다', async () => {
  const { w, push, restart } = world();
  await push.turnOn();
  w.now += PUSH_REFRESH_MS;
  w.loseRegister = true;
  await push.housekeep();
  assert.equal(await push.isOn(), false);
  w.uid = null;
  await restart().housekeep();
  assert.deepEqual([w.row], [null]);
});

test('처음 켤 때 응답을 잃으면 켜지지 않고 서버에 남은 등록도 지운다', async () => {
  const { w, push, state } = world();
  w.loseRegister = true;
  assert.equal(await push.turnOn(), false);
  assert.deepEqual([await push.isOn(), w.row, w.remote, state().on], [false, null, false, []]);
  // 늦게 도착한 요청이 되살려도 1분 뒤 다시 해제한다
  w.row = { user: A, key: state().stale[0].key };
  await push.housekeep();
  assert.notEqual(w.row, null);
  w.now += IN_FLIGHT_MS;
  await push.housekeep();
  assert.deepEqual([w.row, state().stale], [null, []]);
});

test('등록 중 앱이 꺼지면 다음 실행에서 앞 회원의 등록을 해제한다', async () => {
  const { w, push, restart } = world({ register: async (_t, key) => { w.row = { user: A, key }; return new Promise(() => undefined); } });
  void push.turnOn();
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(w.row?.user, A);
  w.uid = B;
  await restart().housekeep();
  assert.deepEqual([w.row], [null]);
});

test('등록 중 로그아웃하거나 계정이 바뀌면 해제한다', async () => {
  for (const next of [null, B]) {
    for (const at of ['token', 'register'] as const) {
      const { w, push } = world(
        at === 'token'
          ? { getToken: async () => { w.uid = next; w.remote = true; return 't'; } }
          : { register: async (_t, key) => { w.row = { user: A, key }; w.uid = next; return { ok: true, value: true }; } },
      );
      assert.equal(await push.turnOn(), false);
      assert.deepEqual([w.row, w.remote, await push.isOn()], [null, false, false]);
    }
  }
});

test('토큰을 다른 사람이 먼저 등록했으면 켜진 것으로 보이지 않는다', async () => {
  const { w, push } = world();
  w.row = { user: 'attacker', key: 'f'.repeat(64) };
  assert.equal(await push.turnOn(), false);
  assert.equal(await push.isOn(), false);
  assert.equal(w.row?.user, 'attacker');
});

test('서버에서 사라진 등록은 화면을 열 때 알아차린다', async () => {
  const { w, push } = world();
  await push.turnOn();
  w.row = null;
  assert.equal(await push.verify(), true);
  assert.equal(w.row!.user, A);
  w.row = { user: 'attacker', key: 'f'.repeat(64) };
  assert.equal(await push.verify(), false);
  assert.equal(await push.isOn(), false);
  w.online = false;
  assert.equal(await push.verify(), false);
});

const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));

test('토큰 응답이 없어도 로그아웃이 기다리지 않고 기기 알림을 먼저 끈다', async () => {
  let resume: (() => void) | null = null;
  const { w, push } = world({
    tokenTimeoutMs: 60,
    getToken: () => new Promise((done) => { resume = () => { w.remote = true; done('t'); }; }),
  });
  w.raw = JSON.stringify({ key: 'a'.repeat(64), owner: A, confirmed: true, at: 1, on: [A], stale: [] });
  w.row = { user: A, key: 'a'.repeat(64) };
  w.remote = true;
  w.now += PUSH_REFRESH_MS;
  const keep = push.housekeep().catch(() => undefined);
  await tick(5);
  const out = push.beforeSignOut();
  await tick(5);
  assert.deepEqual([w.remote, w.stops > 0], [false, true]);
  w.uid = null;
  await keep;
  await out;
  assert.deepEqual([w.row, w.remote], [null, false]);
  // 늦게 온 토큰이 기기 알림을 다시 켜도 끈다
  resume!();
  await tick();
  assert.equal(w.remote, false);
});

test('토큰 응답이 없으면 시간이 지나 실패로 끝나고 다음 요청을 처리한다', async () => {
  const { w, push } = world({ tokenTimeoutMs: 20, getToken: () => new Promise(() => undefined) });
  await assert.rejects(push.turnOn());
  assert.equal(await push.verify(), false);
  await push.turnOff();
  assert.equal(w.remote, false);
});

test('로그아웃 도중 받은 토큰으로 등록하지 않는다', async () => {
  let out: Promise<unknown> | null = null;
  const { w, push } = world({ getToken: async () => { w.remote = true; out = push.beforeSignOut(); return 't'; } });
  assert.equal(await push.turnOn(), false);
  await out;
  assert.deepEqual([w.registers, w.row, w.remote], [0, null, false]);
});

test('키체인에 저장하지 못해도 기기 알림을 끄고 서버에서 해제한다', async () => {
  for (const act of ['beforeSignOut', 'turnOff'] as const) {
    for (const online of [true, false]) {
      const { w, push } = world();
      await push.turnOn();
      w.saveFails = true;
      w.online = online;
      await assert.rejects(push[act]());
      assert.deepEqual([w.remote, w.row?.user], [false, online ? undefined : A]);
    }
  }
});

test('다시 설치한 앱은 키체인에 남은 켜짐 기록으로 등록하지 않고 앞 등록을 해제한다', async () => {
  const { w, push, restart, state } = world();
  await push.turnOn();
  w.installed = false;
  const again = restart();
  assert.equal(await again.isOn(), false);
  w.now += PUSH_REFRESH_MS;
  await again.housekeep();
  assert.deepEqual([w.tokens, w.row, state().on], [1, null, []]);
  assert.equal(await again.turnOn(), true);
  assert.equal(await restart().isOn(), true);
});

test('끄기는 회원 단위다', async () => {
  const { w, push } = world();
  await push.turnOn();
  await push.beforeSignOut();
  w.uid = B;
  await push.turnOff();
  w.uid = A;
  await push.housekeep();
  assert.equal(w.row?.user, A);
});

test('세션을 확인하지 못하면 해제하지 않는다', async () => {
  const { w, push } = world();
  await push.turnOn();
  w.uid = undefined;
  await push.housekeep();
  assert.deepEqual([w.row?.user, w.remote], [A, true]);
});

test('저장한 상태가 깨져도 기본값', () => {
  for (const raw of [null, '', '{', '[]', '"x"', '{"key":"짧음","owner":"u","confirmed":true}']) assert.deepEqual({ ...parsePushState(raw), at: 0 }, EMPTY_PUSH_STATE);
  const s = parsePushState(JSON.stringify({ key: 'a'.repeat(64), owner: A, confirmed: true, at: 'x', on: [A, 3, ''], stale: [{ key: 'z' }, { key: 'b'.repeat(64), until: 5 }] }));
  assert.deepEqual(s, { key: 'a'.repeat(64), owner: A, confirmed: true, at: 0, on: [A], stale: [{ key: 'b'.repeat(64), until: 5, released: false }] });
  assert.equal(registerDue(s, B, 1), false);
});

const soon = <T>(work: Promise<T>) => Promise.race([work.then((v) => v as T | 'hang', (e: unknown) => { throw e; }), new Promise<'hang'>((r) => setTimeout(() => r('hang'), 1_000))]);

test('기기 알림 끄기가 응답하지 않아도 서버에서 해제하고 다음 작업이 이어진다', async () => {
  let hang = false;
  const resumes: (() => void)[] = [];
  const { w, push } = world({
    stopTimeoutMs: 30,
    stopRemote: () => (hang ? new Promise<void>((r) => resumes.push(() => { w.remote = false; r(); })) : Promise.resolve(void (w.remote = false))),
  });
  await push.turnOn();
  hang = true;
  assert.notEqual(await soon(push.beforeSignOut()), 'hang');
  assert.deepEqual([w.row], [null]);
  assert.equal(await soon(push.verify()), false);
  hang = false;
  // 늦게 끝난 끄기가 그사이 다시 켠 기기 알림을 끄면 다시 등록한다
  assert.equal(await soon(push.turnOn()), true);
  resumes.forEach((r) => r());
  await new Promise((r) => setTimeout(r, 20));
  await push.verify();
  assert.deepEqual([w.remote, w.row?.user, await push.isOn()], [true, A, true]);
});

test('재설치 확인 중 키체인 저장이 실패해도 로그아웃과 끄기가 서버에서 해제한다', async () => {
  for (const act of ['beforeSignOut', 'turnOff'] as const) {
    const { w, push, restart } = world();
    await push.turnOn();
    w.installed = false;
    w.saveFails = true;
    await restart()[act]().catch(() => undefined);
    assert.deepEqual([w.row, w.remote, w.installed], [null, false, false], act);
  }
});

test('끄기가 키체인과 서버 모두 실패하면 자동으로 다시 등록하지 않고 다음에 끈다', async () => {
  for (const reopen of [false, true]) {
    let mark: string | null = null;
    const { w, push, restart } = world({ loadOff: async () => mark, saveOff: async (v) => { mark = v; } });
    await push.turnOn();
    w.saveFails = true;
    w.online = false;
    await push.turnOff().catch(() => undefined);
    w.online = true;
    w.now += PUSH_REFRESH_MS + 1;
    const next = reopen ? restart() : push;
    const before = w.tokens;
    await next.housekeep().catch(() => undefined);
    await next.verify().catch(() => undefined);
    assert.equal(w.tokens, before);
    w.saveFails = false;
    await next.housekeep();
    w.now += PUSH_REFRESH_MS + 1;
    await next.housekeep();
    assert.deepEqual([w.row, w.remote, w.tokens, await next.isOn()], [null, false, before, false]);
    assert.equal(await next.turnOn(), true);
    w.now += PUSH_REFRESH_MS + 1;
    await next.housekeep();
    assert.equal(w.tokens, before + 2);
  }
});

/** 끄기 기록 저장소를 흉내 낸다. fails에 있는 값(null = 지우기)의 저장은 한 번씩 실패한다 */
function offStore(fails: Array<'clear' | 'set'>) {
  const o = { raw: null as string | null, fails };
  const deps: Partial<PushDeps> = {
    loadOff: async () => o.raw,
    saveOff: async (raw) => {
      const i = o.fails.indexOf(raw === null ? 'clear' : 'set');
      if (i >= 0) {
        o.fails.splice(i, 1);
        throw new Error('storage');
      }
      o.raw = raw;
    },
  };
  return { o, deps };
}

test('끄기를 마치지 못한 회원은 켜진 것으로 보이지 않는다', async () => {
  const { deps } = offStore([]);
  const { w, push, restart } = world(deps);
  await push.turnOn();
  w.saveFails = true;
  await assert.rejects(push.turnOff());
  assert.deepEqual([w.row, await push.isOn(), await restart().isOn()], [null, false, false]);
});

test('끄기 기록을 지우지 못해도 다시 켜면 앱을 다시 열어도 켜져 있다', async () => {
  const { o, deps } = offStore(['clear']);
  const { w, push, restart } = world(deps);
  await push.turnOn();
  await push.turnOff();
  assert.notEqual(o.raw, null);
  assert.deepEqual([await push.turnOn(), o.raw], [true, null]);
  const again = restart();
  await again.housekeep();
  assert.deepEqual([await again.isOn(), w.row?.user, w.remote], [true, A, true]);
});

test('끄기 기록을 계속 지우지 못하면 켜지 않은 것으로 되돌린다', async () => {
  const { deps } = offStore(['clear', 'clear', 'clear']);
  const { w, push } = world(deps);
  await push.turnOn();
  await push.turnOff();
  assert.equal(await push.turnOn(), false);
  assert.deepEqual([await push.isOn(), w.row, w.remote], [false, null, false]);
});

test('늦은 끄기가 오프라인에서 끝나도 다음 복귀 때 다시 등록한다', async () => {
  for (const offline of ['session', 'network'] as const) {
    let end: () => void = () => undefined;
    let hang = false;
    const { w, push } = world({
      stopTimeoutMs: 10,
      stopRemote: () => {
        if (!hang) return Promise.resolve();
        return new Promise<void>((done) => {
          end = () => {
            w.remote = false;
            done();
          };
        });
      },
    });
    await push.turnOn();
    hang = true;
    const out = push.beforeSignOut();
    await out;
    hang = false;
    await push.housekeep();
    assert.equal(w.remote, true);
    if (offline === 'session') w.uid = undefined;
    else w.online = false;
    end();
    await new Promise((r) => setTimeout(r, 30));
    w.uid = A;
    w.online = true;
    assert.deepEqual([w.remote, await push.isOn()], [false, false], offline);
    w.now += PUSH_RETRY_MS;
    await push.housekeep();
    assert.deepEqual([w.remote, w.row?.user, await push.isOn()], [true, A, true], offline);
  }
});

test('켜지 못한 이유를 구분하고, 켜지지 않은 동안에도 끌 수 있다', async () => {
  for (const [over, reason] of [
    [{ getToken: async () => Promise.reject(new Error('x')), isOffline: () => true }, 'offline'],
    [{ getToken: async () => Promise.reject(new Error('x')) }, 'token'],
    [{ register: async () => ({ ok: true, value: false }) }, 'not_ready'],
    [{ register: async () => ({ ok: false, error: 'not_ready' }) }, 'not_ready'],
    [{ register: async () => ({ ok: false, error: 'network' }) }, 'offline'],
    [{ register: async () => ({ ok: false, error: 'auth' }) }, 'other'],
  ] as Array<[Partial<PushDeps>, string]>) {
    const { push } = world(over);
    assert.equal(await push.turnOn().catch(() => false), false);
    assert.equal(push.lastFailure(), reason);
  }
  const { push } = world();
  assert.equal(await push.isWanted(), false);
  await push.turnOn();
  assert.deepEqual([push.lastFailure(), await push.isWanted()], [null, true]);
  let ready = true;
  const closed = world({ registered: async () => ({ ok: true, value: ready }), register: async () => ({ ok: true, value: ready }) });
  await closed.push.turnOn();
  ready = false;
  assert.equal(await closed.push.verify(), false);
  assert.deepEqual([await closed.push.isOn(), await closed.push.isWanted()], [false, true]);
  await closed.push.turnOff();
  assert.equal(await closed.push.isWanted(), false);
});
