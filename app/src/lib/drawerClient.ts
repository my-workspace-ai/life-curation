/**
 * 서랍 서버 호출 (supabase-js rpc). 판단은 drawer.ts (순수 함수), 명세는 docs/api-contract.md "서랍".
 */
import { applyHolds, DRAWER_HOLDS_RPC, needsDrawerStart, parseHolds, SET_LATER_RPC, START_DRAWER_RPC, TAKE_OUT_MAX, TAKE_OUT_RPC, type Hold } from './drawer';
import { placeFadeStage } from './fading';
import { selectPostsWithFallback, toSavedPosts, type SavedPost } from './myPosts';
import { SUPABASE_URL, supabase } from './supabase';

/** 약속 조회가 실패했을 때 쓸 마지막 결과. 실패한 동안 약속에 든 곳이 서랍으로 내려가 보이지 않게 한다 */
let lastHolds: { userId: string; holds: Map<string, Hold> } | null = null;

async function loadHolds(userId: string): Promise<Map<string, Hold>> {
  if (!supabase) return new Map();
  const { data, error } = await supabase.rpc(DRAWER_HOLDS_RPC);
  if (error) {
    console.log(`[drawer] holds error code=${error.code}`);
    return lastHolds?.userId === userId ? lastHolds.holds : new Map();
  }
  lastHolds = { userId, holds: parseHolds(data) };
  return lastHolds.holds;
}

/** 서랍 열이 있는 서버의 응답인지 (마이그레이션 전이면 열을 빼고 조회한다) */
function hasDrawerColumns(rows: unknown): boolean {
  return Array.isArray(rows) && rows.some((r: { places?: unknown }) => Array.isArray(r?.places) && r.places.some((p) => p && typeof p === 'object' && 'drawer_on' in p));
}

export type LoadResult = { posts: SavedPost[]; error: null } | { posts: null; error: string };

/** 저장한 게시물과 장소를 읽고 약속을 합친다. 서랍을 아직 시작하지 않은 회원이면 시작한 뒤 다시 읽는다 */
export async function loadSavedPosts(userId: string, postId?: string): Promise<LoadResult> {
  if (!supabase) return { posts: [], error: null };
  const client = supabase;
  const read = () =>
    selectPostsWithFallback((select) => {
      const q = client.from('posts').select(select);
      return (postId ? q.eq('id', postId) : q.order('created_at', { ascending: false })).order('position', { referencedTable: 'places', ascending: true });
    });
  const [first, holds] = await Promise.all([read(), loadHolds(userId)]);
  if (first.error) return { posts: null, error: first.error.message };
  let rows = first.data;
  if (needsDrawerStart(toSavedPosts(rows, SUPABASE_URL), hasDrawerColumns(rows))) {
    const { error } = await client.rpc(START_DRAWER_RPC);
    if (error) console.log(`[drawer] start error code=${error.code}`);
    else {
      const again = await read();
      if (!again.error) rows = again.data;
    }
  }
  return { posts: applyHolds(toSavedPosts(rows, SUPABASE_URL), holds), error: null };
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
    const { data } = await supabase.auth.getSession();
    const userId = data.session?.user.id;
    if (!userId) return 0;
    const { posts } = await loadSavedPosts(userId, postId);
    const now = new Date();
    const ids = (posts ?? []).flatMap((post) => post.places.flatMap((p) => (p.id && placeFadeStage(post, p, now) === 'drawer' ? [p.id] : [])));
    return (await takeOutPlaces(ids))?.length ?? 0;
  } catch (e) {
    console.log(`[drawer] take out post error=${String(e)}`);
    return 0;
  }
}
