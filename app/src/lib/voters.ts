/**
 * 앱에서 투표할 때 쓰는 식별자 — 순수 로직 (Node 테스트용). 기기 저장소는 votersStore.ts.
 * 투표와 회원(로그인하지 않았으면 guest)마다 무작위 값 하나를 두어 로그아웃하거나 회원이 바뀌어도 섞이지 않는다.
 * 서버는 이 값과 회원을 연결하지 않는다. 고른 곳은 저장하지 않는다.
 */
interface Voter {
  id: string;
  voted: boolean;
  at: number;
}
export interface VoterStore {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
}

export const GUEST = 'guest';
const PREFIX = 'lc.voters.';
/** 투표는 만든 지 104일 안에 지워진다 */
const KEEP_MS = 120 * 86_400_000;
const MAX = 200;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parse(raw: string | null): Record<string, Voter> {
  const out: Record<string, Voter> = {};
  try {
    const v: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return out;
    for (const [token, x] of Object.entries(v as Record<string, Partial<Voter> | null>)) {
      if (TOKEN_RE.test(token) && typeof x?.id === 'string' && UUID_RE.test(x.id)) out[token] = { id: x.id, voted: x.voted === true, at: typeof x.at === 'number' ? x.at : 0 };
    }
  } catch {
    // 읽을 수 없는 값은 버린다
  }
  return out;
}

/** ok 가 false 면 읽지 못한 것이다. 저장된 값이 없는 것(ok, id null)과 다르다 */
export type VoterFound = { ok: boolean; id: string | null };

/** 이 화면이 사용할 식별자: 저장된 값, 없으면 이 화면의 값, 그것도 없으면 새 값 */
export function pickVoter(current: { id: string } | null, found: VoterFound, fresh: () => string): { id: string; stored: boolean } {
  return { id: found.id ?? current?.id ?? fresh(), stored: found.id !== null };
}

export function createVoters(store: VoterStore, now: () => number = Date.now) {
  let queue: Promise<unknown> = Promise.resolve();
  const read = async (owner: string) => parse(await store.getItem(PREFIX + owner));
  const write = (owner: string, all: Record<string, Voter>) => {
    const kept = Object.entries(all).filter(([, v]) => now() - v.at < KEEP_MS).sort((a, b) => b[1].at - a[1].at).slice(0, MAX);
    return store.setItem(PREFIX + owner, JSON.stringify(Object.fromEntries(kept)));
  };
  /** 앞의 저장이 끝난 뒤에 읽고 쓴다. 읽지 못했으면 다른 투표의 값을 덮어쓰지 않게 쓰지 않는다 */
  const inOrder = <T>(run: () => Promise<T>, failed: T): Promise<T> => {
    const done = queue.then(run).catch(() => failed);
    queue = done;
    return done;
  };
  return {
    find(owner: string, token: string): Promise<VoterFound> {
      return inOrder<VoterFound>(async () => ({ ok: true, id: (await read(owner))[token]?.id ?? null }), { ok: false, id: null });
    },
    /** 저장된 값이 없을 때만 저장한다. 저장된 값을 돌려주고, 읽거나 저장하지 못하면 실패다 */
    claim(owner: string, token: string, id: string): Promise<VoterFound> {
      return inOrder<VoterFound>(async () => {
        const all = await read(owner);
        const kept = all[token] ?? { id, voted: false, at: 0 };
        await write(owner, { ...all, [token]: { ...kept, at: now() } });
        return { ok: true, id: kept.id };
      }, { ok: false, id: null });
    },
    /** 저장된 값이 이 식별자일 때만 투표했는지 남긴다 */
    mark(owner: string, token: string, id: string, voted: boolean): Promise<boolean> {
      return inOrder(async () => {
        const all = await read(owner);
        if (all[token]?.id !== id) return false;
        await write(owner, { ...all, [token]: { id, voted, at: now() } });
        return true;
      }, false);
    },
    /** 이 투표의 guest 값을 회원으로 한 번 옮긴다. 회원 값이 있으면 옮기지 않는다 */
    move(token: string, owner: string): Promise<boolean> {
      return inOrder(async () => {
        const [from, to] = [await read(GUEST), await read(owner)];
        if (!from[token] || to[token]) return false;
        await write(owner, { ...to, [token]: { ...from[token], at: now() } });
        delete from[token];
        await write(GUEST, from);
        return true;
      }, false);
    },
    async voted(owner: string): Promise<Set<string>> {
      return read(owner).then((all) => new Set(Object.keys(all).filter((t) => all[t].voted)), () => new Set<string>());
    },
  };
}
