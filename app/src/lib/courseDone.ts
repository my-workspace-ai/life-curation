/**
 * 코스를 다녀왔다고 하면 저장 장소도 다녀온 곳으로 남기고 되돌리기 — 순수 함수 (Node 테스트용).
 * 코스 칸에는 건너뛴 표시가 없어 저장 장소인 칸을 모두 남긴다. 설계: docs/product/expert-review.md 3절
 */
import { reviewProgress, type SavedCourse, type SavedCourseStop } from './course.ts';
import { canActivate, isActiveNow } from './courseVisit.ts';
import type { VisitOutcome } from './placeVisit.ts';

/** 이번에 남긴 곳: 장소 id → 서버가 남긴 방문 시각 */
export type VisitMarks = ReadonlyMap<string, string>;

/** 안 간 곳인 것을 읽고 남기려 했지만 결과를 모르는 곳: 장소 id → 시작 시각 */
export type VisitTries = ReadonlyMap<string, number>;
/** 기기와 서버의 시계 차이 */
const CLOCK_SLACK_MS = 5 * 60_000;

export interface PlaceRow {
  id: string;
  visitedAt: string | null;
  visitNote: string | null;
}

type SetVisit = (placeId: string, visited: boolean) => Promise<VisitOutcome>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const one = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

/** 저장 장소인 칸의 장소 id (한 번씩) */
export function stopPlaceIds(stops: readonly Pick<SavedCourseStop, 'place_id'>[]): string[] {
  return [...new Set(stops.flatMap((s) => s.place_id ?? []))];
}

export function toPlaceRows(data: unknown): PlaceRow[] {
  return (Array.isArray(data) ? data : []).flatMap((r) => (isObject(r) && typeof r.id === 'string' ? [{ id: r.id, visitedAt: text(r.visited_at), visitNote: text(r.visit_note) }] : []));
}

/** 장소별 후기를 마지막으로 쓴 시각 (course_stops + reviews 행) */
export function toReviewTimes(data: unknown): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of Array.isArray(data) ? data : []) {
    const review = isObject(r) ? one(r.reviews) : null;
    const id = isObject(r) ? text(r.place_id) : null;
    const at = Date.parse((isObject(review) && text(review.updated_at)) || '');
    if (id && Number.isFinite(at)) out.set(id, Math.max(at, out.get(id) ?? at));
  }
  return out;
}

/** 응답을 잃었지만 남은 곳: 시도를 시작한 뒤에 남았고 메모가 없다 */
export function claimedVisits(rows: readonly PlaceRow[], tried: VisitTries): Map<string, string> {
  return new Map(rows.flatMap((r) => {
    const since = tried.get(r.id);
    return since !== undefined && r.visitedAt !== null && r.visitNote === null && Date.parse(r.visitedAt) >= since - CLOCK_SLACK_MS ? [[r.id, r.visitedAt] as const] : [];
  }));
}

/** 남기기. 이미 다녀온 곳의 기록은 바꾸지 않는다. read 가 null 이면 읽지 못한 것이라 모두 실패다. before 는 앞선 시도의 tried */
export async function markVisits(
  ids: readonly string[],
  read: (ids: readonly string[]) => Promise<PlaceRow[] | null>,
  set: SetVisit,
  before: VisitTries = new Map(),
  now: () => number = Date.now,
): Promise<{ marks: Map<string, string>; failed: string[]; tried: Map<string, number> }> {
  if (ids.length === 0) return { marks: new Map(), failed: [], tried: new Map() };
  const started = now();
  const rows = await read(ids).catch(() => null);
  if (rows === null) return { marks: new Map(), failed: [...ids], tried: new Map(before) };
  const marks = claimedVisits(rows, before);
  const tried = new Map<string, number>();
  const failed: string[] = [];
  const targets = rows.filter((r) => r.visitedAt === null).map((r) => r.id);
  const results = await Promise.all(targets.map((id) => set(id, true)));
  targets.forEach((id, i) => {
    const r = results[i];
    if (r.ok) marks.set(id, r.visit.visitedAt ?? '');
    // 그 사이 지운 장소는 남길 것이 없다
    else if (r.kind !== 'not_found') {
      failed.push(id);
      tried.set(id, before.get(id) ?? started);
    }
  });
  return { marks, failed, tried };
}

/** 이번에 남긴 그대로인 곳만. 그 뒤에 기록이 바뀌었거나 후기를 쓴 곳은 뺀다 */
export function undoTargets(marks: VisitMarks, rows: readonly PlaceRow[], reviews: ReadonlyMap<string, number>): string[] {
  return rows.flatMap((r) => {
    const at = Date.parse(marks.get(r.id) ?? '');
    const same = r.visitedAt !== null && r.visitNote === null && Date.parse(r.visitedAt) === at;
    return same && !((reviews.get(r.id) ?? -Infinity) >= at) ? [r.id] : [];
  });
}

/** 되돌리기. failed 는 다시 시도할 곳, kept 는 그대로 둔 다녀온 곳의 수 */
export async function undoVisits(
  marks: VisitMarks,
  read: (ids: readonly string[]) => Promise<PlaceRow[] | null>,
  readReviews: (ids: readonly string[]) => Promise<Map<string, number> | null>,
  set: SetVisit,
): Promise<{ undone: string[]; failed: Map<string, string>; kept: number }> {
  const ids = [...marks.keys()];
  const [rows, reviews] = await Promise.all([read(ids).catch(() => null), readReviews(ids).catch(() => null)]);
  if (rows === null || reviews === null) return { undone: [], failed: new Map(marks), kept: 0 };
  const targets = undoTargets(marks, rows, reviews);
  const results = await Promise.all(targets.map((id) => set(id, false)));
  const undone: string[] = [];
  const failed = new Map<string, string>();
  targets.forEach((id, i) => {
    const r = results[i];
    if (r.ok) undone.push(id);
    else if (r.kind !== 'not_found') failed.set(id, marks.get(id) as string);
  });
  return { undone, failed, kept: rows.filter((r) => r.visitedAt !== null && !targets.includes(r.id)).length };
}

/** 코스 상세의 상태. 상태마다 주 버튼이 하나다 */
export type CourseStage =
  /** 다녀옴: 또 같이 갈 곳 */
  | 'done'
  /** 진행 중: 다녀왔어요 */
  | 'active'
  /** 후기를 모두 남김: 다녀왔어요 */
  | 'reviewed'
  /** 오늘 갈 수 있음: 오늘 이 코스로 가요 */
  | 'start'
  /** 날짜가 지남: 다녀왔어요 */
  | 'past'
  /** 날짜 전이거나 다음에 가기로 함: 주 버튼 없음 */
  | 'idle';

export function courseStage(course: Pick<SavedCourse, 'status' | 'activatedAt' | 'date' | 'stops'>, now: Date, today: string, later: boolean): CourseStage {
  if (course.status === 'done') return 'done';
  if (isActiveNow(course, now)) return 'active';
  const progress = reviewProgress(course);
  if (progress.total > 0 && progress.done === progress.total) return 'reviewed';
  if (canActivate(course, today)) return 'start';
  return course.date !== null && course.date < today && !later ? 'past' : 'idle';
}
