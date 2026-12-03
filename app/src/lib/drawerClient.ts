/**
 * 서랍 서버 호출 (supabase-js rpc). 판단은 drawer.ts (순수 함수), 명세는 docs/api-contract.md "서랍".
 */
import { applyHolds, DRAWER_HOLDS_RPC, needsDrawerStart, parseHolds, SET_LATER_RPC, START_DRAWER_RPC, TAKE_OUT_MAX, TAKE_OUT_RPC, type Hold } from './drawer';
import { clearHoldRows, readHoldRows, writeHoldRows } from './drawerHoldStorage';
import { placeFadeStage } from './fading';
import { selectPostsWithFallback, toSavedPosts, type SavedPost } from './myPosts';
import { sessionFollower } from './sessionState';
import { SUPABASE_URL, readStoredSession, supabase } from './supabase';

/**
 * 약속을 어디서 읽었는지. fresh = 방금 서버에서, saved = 기기에 저장한 마지막 결과, unknown = 모름.
 * fresh 가 아니면 새로 잡은 약속을 놓칠 수 있어 꺼내기·알림 예약·본 날 기록을 하지 않는다
 */
export type HoldSource = 'fresh' | 'saved' | 'unknown';

let generation = 0;
/** 로그아웃한 뒤에 늦게 온 응답을 기기에 저장하지 않게 저장과 삭제를 순서대로 한다 */
let storing: Promise<void> = Promise.resolve();

function store(work: () => Promise<void>): Promise<void> {
  storing = storing.then(work).catch((e) => console.log(`[drawer] hold storage error=${String(e)}`));
  return storing;
}

async function sessionUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

async function loadHolds(userId: string): Promise<{ holds: Map<string, Hold> | null; source: HoldSource }> {
  if (!supabase) return { holds: new Map(), source: 'fresh' };
  const started = generation;
  try {
    const { data, error } = await supabase.rpc(DRAWER_HOLDS_RPC);
    if (!error) {
      void store(async () => {
        if (started === generation && (await sessionUserId()) === userId && started === generation) await writeHoldRows(userId, data);
      });
      return { holds: parseHolds(data), source: 'fresh' };
    }
    console.log(`[drawer] holds error code=${error.code}`);
  } catch (e) {
    console.log(`[drawer] holds error=${String(e)}`);
  }
  await storing;
  const rows = await readHoldRows(userId);
  return rows === null ? { holds: null, source: 'unknown' } : { holds: parseHolds(rows), source: 'saved' };
}

// 로그아웃하거나, 앱을 열었을 때 세션이 끝나 있으면 지운다 (오프라인이라 비어 있는 세션은 로그아웃이 아니다)
supabase?.auth.onAuthStateChange(sessionFollower(readStoredSession, (event, session) => {
  if (event !== 'SIGNED_OUT' && !(event === 'INITIAL_SESSION' && !session)) return;
  generation += 1;
  void store(clearHoldRows);
}));

/** 서랍 열이 있는 서버의 응답인지 (마이그레이션 전이면 열을 빼고 조회한다) */
function hasDrawerColumns(rows: unknown): boolean {
  return Array.isArray(rows) && rows.some((r: { places?: unknown }) => Array.isArray(r?.places) && r.places.some((p) => p && typeof p === 'object' && 'drawer_on' in p));
}

/** seq: 목록을 읽기 시작한 순서. 늦게 온 이전 목록으로 알림을 예약하지 않도록 사용한다 (drawerNudgeSync.ts) */
export type LoadResult = { posts: SavedPost[]; holds: HoldSource; seq: number; error: null } | { posts: null; holds: HoldSource; seq: number; error: string };

let loadSeq = 0;

/**
 * 저장한 게시물과 장소를 읽고 약속을 합친다.
 * start 는 내 장소 목록에서만 사용하며 서랍을 아직 시작하지 않은 회원이면 시작한 뒤 다시 읽는다 (안내 카드를 바로 보여 줄 수 있는 화면)
 */
export async function loadSavedPosts(userId: string, { postId, start = false }: { postId?: string; start?: boolean } = {}): Promise<LoadResult> {
  const seq = ++loadSeq;
  if (!supabase) return { posts: [], holds: 'fresh', seq, error: null };
  const client = supabase;
  const read = () =>
    selectPostsWithFallback((select) => {
      const q = client.from('posts').select(select);
      return (postId ? q.eq('id', postId) : q.order('created_at', { ascending: false })).order('position', { referencedTable: 'places', ascending: true });
    });
  const [first, { holds, source }] = await Promise.all([read(), loadHolds(userId)]);
  if (first.error) return { posts: null, holds: source, seq, error: first.error.message };
  let rows = first.data;
  if (start && needsDrawerStart(toSavedPosts(rows, SUPABASE_URL), hasDrawerColumns(rows))) {
    const { error } = await client.rpc(START_DRAWER_RPC);
    if (error) console.log(`[drawer] start error code=${error.code}`);
    else {
      const again = await read();
      if (!again.error) rows = again.data;
    }
  }
  return { posts: applyHolds(toSavedPosts(rows, SUPABASE_URL), holds), holds: source, seq, error: null };
}

/** 장소를 서랍에서 꺼내거나 시듦을 처음부터 다시 센다. 성공하면 바뀐 행, 실패하면 null */
export async function takeOutPlaces(placeIds: readonly string[]): Promise<unknown[] | null> {
  if (!supabase || placeIds.length === 0) return null;
  const rows: unknown[] = [];
  for (let i = 0; i < placeIds.length; i += TAKE_OUT_MAX) {
    const { data, error } = await supabase.rpc(TAKE_OUT_RPC, { p_place_ids: placeIds.slice(i, i + TAKE_OUT_MAX) });
    if (error) {
      console.log(`[drawer] take out error code=${error.code}`);
      return null;
    }
    if (Array.isArray(data)) rows.push(...data);
  }
  return rows;
}

/** 나중에 갈 곳 표시를 바꾼다. 성공하면 바뀐 행, 실패하면 null */
export async function setPlaceLater(placeId: string, later: boolean): Promise<unknown[] | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc(SET_LATER_RPC, { p_place_id: placeId, p_later: later });
  if (error) {
    console.log(`[drawer] later error code=${error.code}`);
    return null;
  }
  return Array.isArray(data) ? data : [];
}

/** 이미 저장한 게시물을 다시 공유했을 때 이 게시물의 서랍 장소를 꺼낸다. 꺼낸 장소 수 (실패하면 0) */
export async function takeOutPost(postId: string): Promise<number> {
  try {
    if (!supabase) return 0;
    const userId = await sessionUserId();
    if (!userId) return 0;
    const { posts, holds } = await loadSavedPosts(userId, { postId });
    // 약속에 들어간 곳의 시듦을 다시 세지 않는다
    if (holds !== 'fresh') return 0;
    const now = new Date();
    const ids = (posts ?? []).flatMap((post) => post.places.flatMap((p) => (p.id && placeFadeStage(post, p, now) === 'drawer' ? [p.id] : [])));
    return (await takeOutPlaces(ids))?.length ?? 0;
  } catch (e) {
    console.log(`[drawer] take out post error=${String(e)}`);
    return 0;
  }
}
