/**
 * 가 봤어요 + 한 줄 기록 — 순수 함수 (Node 테스트용)
 * 계약: docs/api-contract.md "가 봤어요 + 한 줄 기록" (rpc/set_place_visit)
 */
import type { SavedPlace, SavedPost } from './myPosts.ts';

/** 한 줄 기록 최대 길이 (코드 포인트 기준, 서버와 같음) */
export const VISIT_NOTE_MAX = 200;

/** 서버 함수 이름 */
export const SET_PLACE_VISIT_RPC = 'set_place_visit';

export interface VisitState {
  visitedAt: string | null;
  visitNote: string | null;
  /** 방문 기록을 바꾸면 서버가 다시 정하는 값. 서랍 열이 없는 서버면 없다 */
  drawerOn?: string | null;
  fadeFrom?: string | null;
}

/** 다녀온 곳인지 */
export function isVisited(place: Pick<SavedPlace, 'visitedAt'>): boolean {
  return typeof place.visitedAt === 'string' && place.visitedAt !== '';
}

/** 코드 포인트 수 (이모지·서로게이트 쌍을 한 글자로 센다) */
export function codePointLength(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

export type NoteCheck = { ok: true; note: string | null } | { ok: false; message: string };

/** 입력 검증: 앞뒤 공백을 빼고 빈 문자열이면 null(기록 없음), 200자를 넘으면 안내 */
export function checkVisitNote(input: string): NoteCheck {
  const note = input.trim();
  if (note === '') return { ok: true, note: null };
  if (codePointLength(note) > VISIT_NOTE_MAX) {
    return { ok: false, message: `한 줄 기록은 ${VISIT_NOTE_MAX}자까지 남길 수 있어요.` };
  }
  return { ok: true, note };
}

/**
 * 다녀온 날짜 표시 "12월 2일 다녀옴" (기기 시간대). 올해가 아니면 "2025년 12월 2일 다녀옴".
 * 읽을 수 없으면 "다녀옴".
 */
export function formatVisitedLabel(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '다녀옴';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '다녀옴';
  const day = `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return d.getFullYear() === now.getFullYear() ? `${day} 다녀옴` : `${d.getFullYear()}년 ${day} 다녀옴`;
}

/** 게시물 안 장소 하나의 방문 상태와 서랍 예정일을 바꾼 새 게시물 (낙관적 갱신·되돌리기용) */
export function withVisit(post: SavedPost, placeId: string, visit: VisitState): SavedPost {
  let changed = false;
  const places = post.places.map((p) => {
    if (p.id !== placeId) return p;
    changed = true;
    return { ...p, ...visit };
  });
  return changed ? { ...post, places } : post;
}

/** 장소의 현재 방문 상태 (되돌리기용 스냅샷) */
export function visitOf(place: Pick<SavedPlace, 'visitedAt' | 'visitNote' | 'drawerOn' | 'fadeFrom'>): VisitState {
  return {
    visitedAt: place.visitedAt ?? null,
    visitNote: place.visitNote ?? null,
    ...(place.drawerOn !== undefined ? { drawerOn: place.drawerOn } : {}),
    ...(place.fadeFrom !== undefined ? { fadeFrom: place.fadeFrom } : {}),
  };
}

const textOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** 서버 응답 전에 보여 줄 상태. 예정일은 비우고, 기록을 지우면 시듦을 지금부터 다시 센다. 정확한 값은 응답으로 채운다 */
export function optimisticVisit(before: VisitState, visited: boolean, note: string | null, now: Date = new Date()): VisitState {
  return {
    visitedAt: visited ? (before.visitedAt ?? now.toISOString()) : null,
    visitNote: visited ? note : null,
    drawerOn: null,
    ...(visited ? {} : { fadeFrom: now.toISOString() }),
  };
}

/** RPC 반환 행(public.places) → 방문 상태. 배열로 오면 첫 행. 읽을 수 없으면 null */
export function visitFromRow(data: unknown): VisitState | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  if (!('visited_at' in r)) return null;
  return {
    visitedAt: textOrNull(r.visited_at),
    visitNote: typeof r.visit_note === 'string' && r.visit_note.trim() !== '' ? r.visit_note : null,
    ...('drawer_on' in r ? { drawerOn: textOrNull(r.drawer_on) } : {}),
    ...('fade_from' in r ? { fadeFrom: textOrNull(r.fade_from) } : {}),
  };
}

/**
 * RPC 오류 분류.
 * - not_found: 장소가 없거나 내 것이 아님 (P0002 / NOT_FOUND) → 목록 다시 읽기
 * - bad_request: 입력이 상한을 넘음 (22023 / BAD_REQUEST) → 입력 안내
 * - unavailable: 서버에 함수가 아직 없음 (PGRST202, 42883) → 조용히 "곧 쓸 수 있어요"
 * - auth: 세션 만료·토큰 오류(PGRST301·PGRST302, JWT 오류) 또는 권한 없음(42501, 함수의 "로그인 필요") → 다시 로그인 안내.
 *   다시 시도해도 같은 결과라 retry 로 두지 않는다
 * - retry: 그 밖 (네트워크 등) → 다시 시도 안내
 */
export type VisitErrorKind = 'not_found' | 'bad_request' | 'unavailable' | 'auth' | 'retry';

/** 토큰·권한 오류 코드 (PostgREST JWT 오류, Postgres insufficient_privilege) */
const AUTH_ERROR_CODES = new Set(['PGRST301', 'PGRST302', '42501']);

export function classifyVisitError(error: unknown): VisitErrorKind {
  if (typeof error !== 'object' || error === null) return 'retry';
  const e = error as Record<string, unknown>;
  const code = typeof e.code === 'string' ? e.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (code === 'PGRST202' || code === '42883' || /could not find the function/i.test(message)) return 'unavailable';
  if (code === 'P0002' || /\bNOT_FOUND\b/.test(message)) return 'not_found';
  if (code === '22023' || /\bBAD_REQUEST\b/.test(message)) return 'bad_request';
  if (AUTH_ERROR_CODES.has(code) || /\bJWT\b|로그인 필요/i.test(message)) return 'auth';
  return 'retry';
}

/** 사용자에게 보여 줄 안내 (오류 코드·서버 원문은 보여 주지 않는다) */
export function describeVisitError(kind: VisitErrorKind): { title: string; message: string } {
  switch (kind) {
    case 'not_found':
      return { title: '이 장소를 찾지 못했어요', message: '목록을 새로 불러왔어요. 다시 확인해 주세요.' };
    case 'bad_request':
      return { title: '기록이 너무 길어요', message: `한 줄 기록은 ${VISIT_NOTE_MAX}자까지 남길 수 있어요.` };
    case 'unavailable':
      return { title: '가 봤어요는 곧 쓸 수 있어요', message: '준비가 끝나면 바로 남길 수 있어요.' };
    case 'auth':
      return { title: '다시 로그인해 주세요', message: '로그인이 만료돼 기록하지 못했어요. 내 장소에서 다시 로그인해 주세요.' };
    case 'retry':
      return { title: '기록하지 못했어요', message: '잠시 뒤 다시 시도해 주세요.' };
  }
}

type RpcResult = { data: unknown; error: { message: string; code?: string } | null };

export type VisitOutcome = { ok: true; visit: VisitState } | { ok: false; kind: VisitErrorKind };

/**
 * set_place_visit 호출. `rpc` 는 supabase.rpc 를 감싼 함수 (테스트에서는 가짜).
 * 응답 행을 읽지 못하면 요청한 상태(visited → 지금 시각)로 갈음한다.
 */
export async function setPlaceVisit(
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult>,
  placeId: string,
  visited: boolean,
  note: string | null,
  now: () => Date = () => new Date(),
): Promise<VisitOutcome> {
  let res: RpcResult;
  try {
    res = await rpc(SET_PLACE_VISIT_RPC, { p_place_id: placeId, p_visited: visited, p_note: visited ? note : null });
  } catch {
    return { ok: false, kind: 'retry' };
  }
  if (res.error) return { ok: false, kind: classifyVisitError(res.error) };
  const visit = visitFromRow(res.data);
  if (visit) return { ok: true, visit };
  return { ok: true, visit: visited ? { visitedAt: now().toISOString(), visitNote: note } : { visitedAt: null, visitNote: null } };
}
