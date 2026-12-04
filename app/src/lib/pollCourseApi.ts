import { authDeps } from './auth';
import type { PollCourse } from './courseSaver';
import { classifyCourseError, SET_COURSE_DATE_RPC, type CourseRpcErrorKind, type CourseStop, type Transport } from './course';
import { CALL_TIMEOUT_MS, withTimeout } from './friends';
import { describePlacesFailure, placesClient, withPlacesAuth, type PlacesFailure } from './placesClient';
import { hasCarStore } from './carPreferenceStore';
import { anchorRequest, DRAFT_PLACE_COLUMNS, decidedCategory, draftBounds, draftPool, draftRequest, draftTransport, linkCourse, mergeDraft, unconfirmedPlaces, type CourseDraft, type LinkOutcome } from './pollCourse';
import { ownCourseId } from './ownCourses';
import { ownCoursesReady } from './ownCoursesStore';
import { courseOfPoll, courseRowStops, POLL_COURSE_COLUMNS, pollsClient, sameCourse, unsentCourse, usedByOther, withPollsAuth, type OwnerPoll, type PollOption } from './polls';
import { againIfLost } from './receivedPlans';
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

/** 내 약속. 확인하지 못했으면 null */
async function myPolls(): Promise<OwnerPoll[] | null> {
  const r = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
  return r.ok ? r.polls : null;
}

/** 이 투표에 붙였거나 이 투표에서 저장한 코스. null = 없음, undefined = 확인하지 못함. unsent 면 다시 짜서 아직 보내지 않은 코스를 먼저 찾는다 */
export async function findPollCourse(p: OwnerPoll, o: PollOption, unsent = false): Promise<PollCourse | null | undefined> {
  if (!supabase) return undefined;
  await ownCoursesReady();
  const paired = p.linkedCourseId !== undefined;
  // 짝을 기록하는 서버에서는 아직 보내지 않은 새 코스만 기기의 기억으로 찾는다
  const own = paired && !(unsent && p.courseId) ? null : ownCourseId(p.id);
  const guess = !paired && p.courseId === undefined && own === null;
  const ids = [p.courseId, p.linkedCourseId, own].filter((x): x is string => Boolean(x));
  if (!guess && ids.length === 0) return null;
  const [found, polls] = await Promise.all([
    guess ? regionRows(p) : rows(supabase.from('courses').select(POLL_COURSE_COLUMNS).in('id', ids)),
    own === p.courseId || (paired && own === null) || (p.courseId && !unsent) ? [] : myPolls(),
  ]);
  if (!found || !polls) return undefined;
  const made = (unsent ? unsentCourse(found, p, o, polls) : null) ?? courseOfPoll(found, p, o, polls);
  return made ?? (p.courseId ? undefined : null);
}

/** 칸과 날짜가 모두 같은 코스. null = 없음, undefined = 확인하지 못함 */
export async function findSameCourse(p: OwnerPoll, stops: readonly CourseStop[], date: string | null): Promise<PollCourse | null | undefined> {
  const [found, polls] = await Promise.all([regionRows(p), myPolls(), ownCoursesReady()]);
  return found && polls ? sameCourse(found, p, stops, date, polls) : undefined;
}

/** 정한 곳 주변에서 짤 수 없는 서버를 이때까지 다시 묻지 않는다 (코스 짜기는 시간당 10회) */
let noAnchorUntil = 0;
const NO_ANCHOR_MS = 10 * 60_000;

/** 정한 곳이 든 하루 코스 초안. 실패하면 정한 곳 한 칸을 돌려준다. 차로 다닌다고 답했으면 자동차 코스로 짠다 */
export async function makeCourseDraft(p: OwnerPoll, o: PollOption, userId: string, date: string | null): Promise<CourseDraft | null> {
  const transport = draftTransport(await hasCarStore.load());
  const d = await planCourseDraft(p, o, userId, date, transport);
  return d ? { ...d, transport } : d;
}

async function planCourseDraft(p: OwnerPoll, o: PollOption, userId: string, date: string | null, transport: Transport): Promise<CourseDraft | null> {
  if (!supabase || o.lat === null || o.lng === null) return null;
  const b = draftBounds({ lat: o.lat, lng: o.lng });
  const near = await rows(
    supabase.from('places').select(DRAFT_PLACE_COLUMNS).eq('user_id', userId).gte('lat', b.south).lte('lat', b.north).gte('lng', b.west).lte('lng', b.east).order('created_at', { ascending: false }).limit(300),
  );
  const pool = draftPool(near, o, date);
  const category = decidedCategory(near, o);
  const around = Date.now() < noAnchorUntil ? null : anchorRequest(p, o, category, pool, date);
  if (around) {
    const r = await withPlacesAuth((t) => placesClient.course(around.placeIds, around.slots, transport, t, null, around.anchor), authDeps);
    if (r.ok && r.plan.anchorSlot) return mergeDraft(p, o, r.plan.stops, pool, null, r.plan);
    // anchor 를 모르는 서버: 후보가 있으면 anchor_slot 없이 답하고 없으면 BAD_REQUEST. 예전 방식으로 짠다
    if (!r.ok && r.error.code !== 'BAD_REQUEST') return mergeDraft(p, o, null, pool, draftFailed(r));
    noAnchorUntil = Date.now() + NO_ANCHOR_MS;
  }
  const req = draftRequest(p, o, category, pool, date);
  if (!req) return mergeDraft(p, o, null, pool, near === null ? '저장한 곳을 불러오지 못해 이곳만 담았어요. 이대로 보내도 돼요.' : null);
  const r = await withPlacesAuth((t) => placesClient.course(req.placeIds, req.slots, transport, t), authDeps);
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

/** 나만 저장한 코스를 이 약속의 코스로 기록한다. null = 짝을 기록하지 않는 서버 */
export async function pairCourse(pollId: string, courseId: string): Promise<{ ok: true; poll: OwnerPoll } | { ok: false } | null> {
  const r = await againIfLost(() => withPollsAuth((t) => pollsClient.link(pollId, courseId, t), authDeps));
  if (r.ok) return r;
  return r.error.code === 'BAD_REQUEST' || r.error.code === 'CONFIG_MISSING' ? null : { ok: false };
}

/** 새 코스로 바꾼 뒤 앞 코스의 날짜를 비운다. 코스는 남기고, 다른 약속에도 쓰는 코스는 그대로 둔다. 비우지 못했으면 false */
export async function clearReplaced(pollId: string, courseIds: readonly string[]): Promise<boolean> {
  if (courseIds.length === 0) return true;
  const polls = await myPolls();
  if (!polls) return false;
  const left = courseIds.filter((id) => !usedByOther(id, pollId, polls));
  // 시작했거나 다녀온 코스, 지운 코스는 서버가 거절하고 그대로 둔다
  return (await Promise.all(left.map((id) => setCourseDate(id, null)))).every((e) => e !== 'retry');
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
