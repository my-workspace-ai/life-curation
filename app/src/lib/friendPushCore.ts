/**
 * 저녁 겹침 알림의 기기 등록 상태 — 순수 로직 (Node 테스트용). 기기와 서버 연결은 friendPush.ts.
 * - 등록을 요청하기 전에 기기 키와 회원을 저장한다. 응답을 잃거나 앱이 꺼져도 나중에 그 키로 해제한다
 * - 회원이 바뀌면 키를 버리고 새로 만든다. 버린 키는 해제가 확인될 때까지 다시 시도하며 그 전에는 새 회원을 등록하지 않는다
 * - 설정에서 직접 켠 회원만 등록한다. 켜짐은 서버가 등록을 확인한 경우뿐이다
 */
export interface StaleKey {
  key: string;
  /** 이 시각 전에는 해제해도 늦게 도착한 등록 요청이 되살릴 수 있어 한 번 더 해제한다 */
  until: number;
  released: boolean;
}

export interface PushState {
  key: string | null;
  /** 이 기기 키로 등록을 요청한 회원. 응답을 받기 전에도 남긴다 */
  owner: string | null;
  /** 서버가 owner의 등록을 확인했다 */
  confirmed: boolean;
  /** 마지막으로 등록을 요청한 시각 */
  at: number;
  /** 이 기기에서 직접 켠 회원 */
  on: string[];
  stale: StaleKey[];
}

export const EMPTY_PUSH_STATE: PushState = { key: null, owner: null, confirmed: false, at: 0, on: [], stale: [] };
/** 확인한 등록을 새로 고치는 간격과 확인하지 못한 등록을 다시 시도하는 간격 */
export const PUSH_REFRESH_MS = 24 * 3_600_000;
export const PUSH_RETRY_MS = 10 * 60_000;
/** 토큰 요청의 제한 시간. 넘으면 줄을 비우고 다음 시도에 맡긴다 */
export const TOKEN_TIMEOUT_MS = 10_000;
/** 기기 알림 끄기의 제한 시간. 넘으면 기다리지 않고 나머지를 이어서 한다 */
export const STOP_TIMEOUT_MS = 3_000;
/** 요청 제한 시간(10초)이 지나도 서버가 처리할 수 있는 여유 */
export const IN_FLIGHT_MS = 60_000;
const KEY_RE = /^[0-9a-f]{64}$/;
const MAX_LIST = 10;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const key = (v: unknown): string | null => (typeof v === 'string' && KEY_RE.test(v) ? v : null);

export function parsePushState(raw: string | null): PushState {
  try {
    const v: unknown = raw === null ? null : JSON.parse(raw);
    if (!isObject(v)) return EMPTY_PUSH_STATE;
    const k = key(v.key);
    const owner = k && typeof v.owner === 'string' && v.owner !== '' ? v.owner : null;
    return {
      key: k,
      owner,
      confirmed: owner !== null && v.confirmed === true,
      at: num(v.at),
      on: Array.isArray(v.on) ? v.on.filter((x): x is string => typeof x === 'string' && x !== '').slice(-MAX_LIST) : [],
      stale: (Array.isArray(v.stale) ? v.stale : [])
        .flatMap((x): StaleKey[] => {
          const s = isObject(x) ? key(x.key) : null;
          return s ? [{ key: s, until: num((x as Record<string, unknown>).until), released: (x as Record<string, unknown>).released === true }] : [];
        })
        .slice(-MAX_LIST),
    };
  } catch {
    return EMPTY_PUSH_STATE;
  }
}

/** 회원이 바뀌거나 끌 때 지금 키를 버린다. 요청한 지 1분이 지나지 않았거나 응답을 받지 못했으면 나중에 한 번 더 해제한다 */
export function retire(s: PushState, now: number): PushState {
  if (!s.owner || !s.key) return s;
  return {
    ...s, key: null, owner: null, confirmed: false, at: 0,
    stale: [...s.stale, { key: s.key, until: Math.max(s.at, s.confirmed ? 0 : now) + IN_FLIGHT_MS, released: false }].slice(-MAX_LIST),
  };
}

/** 앱 시작·복귀 때 등록을 요청할지 */
export function registerDue(s: PushState, userId: string, now: number): boolean {
  if (!s.on.includes(userId)) return false;
  if (s.at === 0 || now < s.at) return true;
  return now - s.at >= (s.owner === userId && s.confirmed ? PUSH_REFRESH_MS : PUSH_RETRY_MS);
}

type Answer<T> = { ok: true; value: T } | { ok: false; error?: string };
/** 켜지 못한 이유. not_ready: 서버가 아직 저녁 알림을 보낼 수 없거나 이 기기를 등록하지 않았다 */
export type PushFailure = 'offline' | 'token' | 'not_ready' | 'other';

export interface PushDeps {
  load: () => Promise<string | null>;
  save: (raw: string) => Promise<void>;
  newKey: () => string;
  /** null = 로그아웃, undefined = 확인하지 못함(오프라인 등) */
  userId: () => Promise<string | null | undefined>;
  allowed: () => Promise<boolean>;
  getToken: () => Promise<string>;
  /** 토큰을 받지 못한 이유가 연결 실패인지 */
  isOffline?: (e: unknown) => boolean;
  /** 이 기기의 원격 알림 등록과 Expo 자동 등록을 끈다. 오프라인에서도 동작한다 */
  stopRemote: () => Promise<void>;
  /** 이 설치에서 이미 실행했는지. 앱을 지우면 사라지는 저장소에 둔다 (키체인은 다시 설치해도 남는다) */
  installed: () => Promise<boolean>;
  markInstalled: () => Promise<void>;
  /** 끄기를 마치지 못한 회원 목록. 키체인과 다른 저장소에 두어 키체인이 실패해도 남긴다 */
  loadOff?: () => Promise<string | null>;
  saveOff?: (raw: string | null) => Promise<void>;
  /** 테스트에서 줄인다 */
  tokenTimeoutMs?: number;
  stopTimeoutMs?: number;
  register: (token: string, deviceKey: string) => Promise<Answer<boolean>>;
  registered: (deviceKey: string) => Promise<Answer<boolean>>;
  /** 세션이 없어도 기기 키만으로 해제한다 */
  release: (deviceKey: string) => Promise<Answer<unknown>>;
  now: () => number;
}

export function createFriendPush(deps: PushDeps) {
  /** 등록과 해제가 엇갈리지 않게 한 줄로 실행한다 */
  let chain: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => undefined);
    return next;
  };
  /** 로그아웃을 시작할 때마다 는다. 진행 중이던 등록은 토큰을 받아도 이어서 하지 않는다 */
  let signOuts = 0;
  let ready: Promise<void> | null = null;
  /** 다시 설치한 앱은 키체인에 남은 켜짐 기록으로 등록하지 않는다. 앞 설치의 등록은 해제한다 */
  const checkInstall = async () => {
    if (await deps.installed()) return;
    const s = parsePushState(await deps.load());
    if (s.owner || s.on.length > 0) {
      try {
        await deps.save(JSON.stringify({ ...retire(s, deps.now()), on: [] }));
      } catch (e) {
        await releaseNow(s);
        throw e;
      }
    }
    await deps.markInstalled();
  };
  const load = async () => {
    ready ??= checkInstall();
    try {
      await ready;
    } catch (e) {
      ready = null;
      throw e;
    }
    return parsePushState(await deps.load());
  };
  /** 다시 시도할 기록을 남기지 못할 때 지금 키를 한 번 해제한다 */
  const releaseNow = async (s: PushState): Promise<void> => {
    if (s.owner && s.key) await deps.release(s.key).catch(() => undefined);
  };
  /** 키체인 저장이 실패해 준비하지 못했으면 남아 있는 기록으로 해제한다 */
  const releaseStored = async (): Promise<void> => {
    try {
      await releaseNow(parsePushState(await deps.load()));
    } catch {
      // 읽지 못하면 해제할 키를 알 수 없다
    }
  };

  /** 응답이 없으면 제한 시간까지만 기다린다. 늦게 끝난 끄기가 그사이 다시 켠 기기 알림을 껐으면 다시 등록한다 */
  const stop = async (): Promise<void> => {
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopping = deps.stopRemote().then(
      () => {
        if (!late) return;
        void inOrder(async () => {
          const uid = await deps.userId();
          const s = await load();
          if (!s.owner || uid === null || (uid !== undefined && uid !== s.owner)) return;
          // 오프라인이거나 다시 등록하지 못해도 다음 시작·복귀 때 등록하고 그 전에는 꺼진 것으로 표시한다
          await save({ ...s, confirmed: false, at: 0 });
          if (uid) await register();
        }).catch(() => undefined);
      },
      () => undefined,
    );
    const limit = new Promise<void>((done) => {
      timer = setTimeout(() => {
        late = true;
        done();
      }, deps.stopTimeoutMs ?? Math.min(STOP_TIMEOUT_MS, deps.tokenTimeoutMs ?? STOP_TIMEOUT_MS));
    });
    await Promise.race([stopping, limit]);
    clearTimeout(timer);
  };

  /** 끄기를 마치지 못한 회원. 저장소가 실패해도 앱이 켜져 있는 동안은 기억한다 */
  let off: Set<string> | null = null;
  /** 저장소의 목록이 off와 다를 수 있다 (저장 실패) */
  let offStale = false;
  const pendingOff = async (): Promise<Set<string>> => {
    if (off) return off;
    let list: unknown = [];
    try {
      list = JSON.parse((await deps.loadOff?.()) ?? '[]');
    } catch {
      // 읽지 못하면 다음에 다시 읽도록 기억하지 않는다
      return new Set();
    }
    off = new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
    return off;
  };
  /** 저장소에도 남겼으면 true */
  const setOff = async (uid: string, pending: boolean): Promise<boolean> => {
    const set = new Set(await pendingOff());
    if (off && !offStale && set.has(uid) === pending) return true;
    // 읽지 못했으면 다른 회원의 끄기 기록이 있을 수 있어 덮어쓰지 않는다
    if (!off && !pending) return false;
    if (pending) set.add(uid);
    else set.delete(uid);
    off = set;
    try {
      await deps.saveOff?.(set.size === 0 ? null : JSON.stringify([...set].slice(-MAX_LIST)));
      offStale = false;
    } catch {
      offStale = true;
    }
    return !offStale;
  };

  const save = async (s: PushState): Promise<PushState> => {
    await deps.save(JSON.stringify(s));
    return s;
  };

  /** 버린 키를 해제한다. 한 번이라도 해제하지 못한 키가 남으면 blocked */
  const flush = async (s: PushState): Promise<{ s: PushState; blocked: boolean }> => {
    const next: StaleKey[] = [];
    for (const x of s.stale) {
      if (x.released && deps.now() < x.until) {
        next.push(x);
        continue;
      }
      const ok = (await deps.release(x.key)).ok;
      if (!ok) next.push(x);
      else if (deps.now() < x.until) next.push({ ...x, released: true });
    }
    const changed = JSON.stringify(next) !== JSON.stringify(s.stale);
    const out = changed ? await save({ ...s, stale: next }) : s;
    return { s: out, blocked: next.some((x) => !x.released) };
  };

  /** 저장한 뒤 서버 해제를 먼저 요청하고 기기의 원격 알림을 끈다. 오프라인이면 다음 연결 때 다시 시도한다 */
  const drop = async (s: PushState): Promise<PushState> => {
    const out = retire(s, deps.now());
    let stopped: Promise<void> | null = null;
    try {
      await save(out);
      const flushed = flush(out);
      stopped = stop();
      return (await flushed).s;
    } catch (e) {
      const released = releaseNow(s);
      stopped ??= stop();
      await released;
      throw e;
    } finally {
      await stopped;
    }
  };

  /** 응답이 없는 토큰 요청이 뒤의 해제를 막지 않게 한다. 늦게 온 응답이 기기 알림을 다시 켰으면 끈다 */
  const getToken = async (): Promise<string> => {
    const token = deps.getToken();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let late = false;
    void token
      .then(() =>
        late
          ? inOrder(async () => {
              const uid = await deps.userId();
              if (uid === undefined) return;
              const s = await load();
              if (!s.owner || s.owner !== uid) await stop();
            })
          : undefined,
      )
      .catch(() => undefined);
    try {
      return await Promise.race([
        token,
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => {
            late = true;
            fail(new Error('token timeout'));
          }, deps.tokenTimeoutMs ?? TOKEN_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  let failure: PushFailure | null = null;
  const register = async (): Promise<boolean> => {
    failure = 'other';
    const begun = signOuts;
    const uid = await deps.userId();
    let s = await load();
    if (!uid || !s.on.includes(uid) || (await pendingOff()).has(uid) || !(await deps.allowed())) return false;
    if (s.owner && s.owner !== uid) s = await drop(s);
    const flushed = await flush(s);
    s = flushed.s;
    if (flushed.blocked) {
      failure = 'offline';
      return false;
    }
    const deviceKey = s.key ?? deps.newKey();
    s = await save({ ...s, key: deviceKey, owner: uid, confirmed: s.owner === uid && s.confirmed, at: deps.now() });
    let token: string;
    try {
      token = await getToken();
    } catch (e) {
      failure = deps.isOffline?.(e) ? 'offline' : 'token';
      throw e;
    }
    if (begun !== signOuts || (await deps.userId()) !== uid) {
      await drop(s);
      return false;
    }
    const r = await deps.register(token, deviceKey);
    if (begun !== signOuts || (await deps.userId()) !== uid) {
      await drop({ ...s, confirmed: false });
      return false;
    }
    if (!r.ok) {
      // 서버가 처리했을 수도 있어 켜진 것으로 보이지 않게 두고 다시 시도한다
      failure = r.error === 'network' ? 'offline' : r.error === 'not_ready' ? 'not_ready' : 'other';
      await save({ ...s, confirmed: false });
      return false;
    }
    failure = r.value ? null : 'not_ready';
    await save({ ...s, confirmed: r.value });
    return r.value;
  };

  const isOn = async (): Promise<boolean> => {
    const [s, uid, allowed] = [await load(), await deps.userId(), await deps.allowed()];
    return Boolean(uid) && allowed && s.on.includes(uid!) && s.owner === uid && s.confirmed && !(await pendingOff()).has(uid!);
  };

  return {
    isOn,
    /** 직접 켠 회원인지. 서버가 준비되지 않아 켜지지 않은 동안에도 끌 수 있게 한다 */
    isWanted: async (): Promise<boolean> => {
      const [s, uid] = [await load(), await deps.userId()];
      return Boolean(uid) && s.on.includes(uid!) && !(await pendingOff()).has(uid!);
    },
    /** 마지막으로 켜지 못한 이유 */
    lastFailure: () => failure,
    /** 서버에 실제로 등록돼 있는지 확인한 값 */
    verify: () =>
      inOrder(async () => {
        if (!(await isOn())) return false;
        const s = await load();
        const r = await deps.registered(s.key!);
        if (!r.ok || r.value) return true;
        await save({ ...s, confirmed: false });
        return register();
      }),
    /** 설정에서 켠다. 등록을 확인하지 못하면 켜지 않은 것으로 되돌린다 */
    turnOn: () =>
      inOrder(async () => {
        failure = 'other';
        const uid = await deps.userId();
        if (!uid) return false;
        const s = await load();
        await save({ ...s, on: [...s.on.filter((x) => x !== uid), uid].slice(-MAX_LIST) });
        // 끄기 기록을 지우지 못하면 앱을 다시 열 때 꺼지므로 켜지 않은 것으로 되돌린다
        const cleared = await setOff(uid, false);
        let ok = false;
        try {
          ok = cleared && (await register());
        } finally {
          if (!ok) {
            const now = await load();
            await drop({ ...now, on: now.on.filter((x) => x !== uid) });
          }
        }
        return ok;
      }),
    turnOff: () =>
      inOrder(async () => {
        try {
          const uid = await deps.userId();
          // 키체인 저장이 실패해도 자동으로 다시 등록하지 않게 먼저 기록한다
          if (uid) await setOff(uid, true);
          const s = await load();
          await drop({ ...s, on: s.on.filter((x) => x !== uid) });
          if (uid) await setOff(uid, false);
        } catch (e) {
          await releaseStored();
          throw e;
        } finally {
          await stop();
        }
      }),
    /** 로그아웃하기 직전. 기기 알림은 앞의 요청을 기다리지 않고 바로 끈다. 다시 로그인하면 이어서 쓰도록 직접 켠 기록은 남긴다 */
    beforeSignOut: async () => {
      signOuts += 1;
      const stopped = stop();
      await Promise.all([
        stopped,
        inOrder(async () => {
          try {
            const s = await load();
            if (s.owner) await drop(s);
          } catch (e) {
            await releaseStored();
            throw e;
          } finally {
            // 앞의 등록이 그사이 다시 켰을 수 있다
            await stop();
          }
        }),
      ]);
    },
    /** 앱 시작·복귀·로그인 때 남은 해제와 필요한 등록만 한다 */
    housekeep: () =>
      inOrder(async () => {
        const uid = await deps.userId();
        if (uid === undefined) return;
        let s = await load();
        if (s.owner && s.owner !== uid) s = await drop(s);
        if (uid && (await pendingOff()).has(uid)) {
          s = await drop({ ...s, on: s.on.filter((x) => x !== uid) });
          await setOff(uid, false);
        }
        s = (await flush(s)).s;
        if (uid && registerDue(s, uid, deps.now())) await register();
      }),
  };
}
