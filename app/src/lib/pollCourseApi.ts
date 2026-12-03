import { authDeps } from './auth';
import type { PollCourse } from './courseSaver';
import { classifyCourseError, SET_COURSE_DATE_RPC, type CourseRpcErrorKind, type CourseStop } from './course';
import { CALL_TIMEOUT_MS, withTimeout } from './friends';
import { describePlacesFailure, placesClient, withPlacesAuth, type PlacesFailure } from './placesClient';
import { anchorRequest, DRAFT_PLACE_COLUMNS, DRAFT_TRANSPORT, decidedCategory, draftBounds, draftPool, draftRequest, linkCourse, mergeDraft, unconfirmedPlaces, type CourseDraft, type LinkOutcome } from './pollCourse';
import { courseOfPoll, courseRowStops, POLL_COURSE_COLUMNS, pollsClient, sameCourse, toPollCourse, withPollsAuth, type OwnerPoll, type PollOption } from './polls';
import { confirmPublic } from './publicConfirm';
import { supabase } from './supabase';

type Rows = PromiseLike<{ data: unknown; error: unknown }>;

/** 행을 읽는다. 읽지 못하면 null */
async function rows(query: { abortSignal: (s: AbortSignal) => Rows }): Promise<unknown[] | null> {
  const abort = new AbortController();
  const r = await withTimeout(query.abortSignal(abort.signal), CALL_TIMEOUT_MS, () => abort.abort()).catch(() => null);
  return r && !r.error && Array.isArray(r.data) ? r.data : null;
}

const regionRows = (p: OwnerPoll): Promise<unknown[] | null> =>
  supabase ? rows(supabase.from('courses').select(POLL_COURSE_COLUMNS).eq('region_label', p.region).order('created_at', { ascending: false }).limit(50)) : Promise.resolve(null);

/** 이 투표에 붙였거나 이 투표에서 만든 코스. null = 없음, undefined = 확인하지 못함 */
export async function findPollCourse(p: OwnerPoll, o: PollOption): Promise<PollCourse | null | undefined> {
  if (!supabase) return undefined;
  if (p.courseId) {
    const found = await rows(supabase.from('courses').select(POLL_COURSE_COLUMNS).eq('id', p.courseId));
    return (found && toPollCourse(found[0])) ?? undefined;
  }
  const found = await regionRows(p);
  return found ? courseOfPoll(found, p, o) : undefined;
}

/** 칸과 날짜가 모두 같은 코스. null = 없음, undefined = 확인하지 못함 */
export async function findSameCourse(p: OwnerPoll, stops: readonly CourseStop[], date: string | null): Promise<PollCourse | null | undefined> {
  const found = await regionRows(p);
  return found ? sameCourse(found, p, stops, date) : undefined;
}

/** 정한 곳 주변에서 짤 수 없는 서버를 이때까지 다시 묻지 않는다 (코스 짜기는 시간당 10회) */
let noAnchorUntil = 0;
const NO_ANCHOR_MS = 10 * 60_000;

/** 정한 곳이 든 하루 코스 초안. 실패하면 정한 곳 한 칸을 돌려준다 */
export async function makeCourseDraft(p: OwnerPoll, o: PollOption, userId: string, date: string | null): Promise<CourseDraft | null> {
  if (!supabase || o.lat === null || o.lng === null) return null;
  const b = draftBounds({ lat: o.lat, lng: o.lng });
  const near = await rows(
    supabase.from('places').select(DRAFT_PLACE_COLUMNS).eq('user_id', userId).gte('lat', b.south).lte('lat', b.north).gte('lng', b.west).lte('lng', b.east).order('created_at', { ascending: false }).limit(300),
  );
  const pool = draftPool(near, o);
  const category = decidedCategory(near, o);
  const around = Date.now() < noAnchorUntil ? null : anchorRequest(p, o, category, pool, date);
  if (around) {
    const r = await withPlacesAuth((t) => placesClient.course(around.placeIds, around.slots, DRAFT_TRANSPORT, t, null, around.anchor), authDeps);
    if (r.ok && r.plan.anchorSlot) return mergeDraft(p, o, r.plan.stops, pool, null, r.plan);
    // anchor 를 모르는 서버: 후보가 있으면 anchor_slot 없이 답하고 없으면 BAD_REQUEST. 예전 방식으로 짠다
    if (!r.ok && r.error.code !== 'BAD_REQUEST') return mergeDraft(p, o, null, pool, draftFailed(r));
    noAnchorUntil = Date.now() + NO_ANCHOR_MS;
  }
  const req = draftRequest(p, o, category, pool);
  if (!req) return mergeDraft(p, o, null, pool, near === null ? '저장한 곳을 불러오지 못해 이곳만 담았어요. 이대로 보내도 돼요.' : null);
  const r = await withPlacesAuth((t) => placesClient.course(req.placeIds, req.slots, DRAFT_TRANSPORT, t), authDeps);
  if (r.ok) return mergeDraft(p, o, r.plan.stops, pool);
  return mergeDraft(p, o, null, pool, draftFailed(r));
}

const draftFailed = (r: PlacesFailure): string => `나머지를 짜지 못해 이곳만 담았어요. 이대로 보내도 돼요.\n${describePlacesFailure(r).message}`;

/** 저장한 코스의 날짜를 바꾼다. 투표에 붙인 코스면 약속 날짜도 함께 바뀐다 */
export async function setCourseDate(courseId: string, date: string | null): Promise<CourseRpcErrorKind | null> {
  if (!supabase) return 'retry';
  const abort = new AbortController();
  const r = await withTimeout(supabase.rpc(SET_COURSE_DATE_RPC, { p_course_id: courseId, p_date: date }).abortSignal(abort.signal), CALL_TIMEOUT_MS, () => abort.abort()).catch(() => null);
  return r === null ? 'retry' : r.error ? classifyCourseError(r.error) : null;
}

/** 투표 링크에 코스를 붙인다. 공개를 확인받아야 하는 장소가 있을 때만 이름을 보여 주고 묻는다 */
export function attachCourse(p: OwnerPoll, courseId: string): Promise<LinkOutcome> {
  return linkCourse((ids) => setPollCourse(p.id, courseId, ids), () => askPublic(p, courseId));
}

export const setPollCourse = (pollId: string, courseId: string | null, confirmed: readonly string[] = []) =>
  withPollsAuth((t) => pollsClient.course(pollId, courseId, confirmed, t), authDeps);

/** 직접 추가하거나 고친 장소의 이름을 보여 주고 묻는다. null = 돌아감, [] = 어떤 장소인지 읽지 못함 */
export async function askPublic(p: OwnerPoll, courseId: string): Promise<string[] | null> {
  if (!supabase) return [];
  const course = await rows(supabase.from('courses').select(POLL_COURSE_COLUMNS).eq('id', courseId));
  const stops = courseRowStops(course?.[0]);
  const origins = await rows(supabase.from('places').select('id,origin').in('id', stops.flatMap((s) => s.place_id ?? [])));
  const list = unconfirmedPlaces(stops, origins, p.options);
  if (list.length === 0) return [];
  return (await confirmPublic(list.map((x) => x.name))) ? list.map((x) => x.id) : null;
}
