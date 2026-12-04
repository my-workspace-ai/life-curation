/**
 * 약속 알림 예약 (expo-notifications 로컬 알림). 판단은 planReminder.ts (순수 함수).
 * 권한은 날짜를 고른 뒤(planSaved) 한 번만 묻는다. 허용하지 않으면 예약하지 않는다.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';

import { authDeps } from './auth';
import { SET_COURSE_DATE_RPC } from './course';
import { CALL_TIMEOUT_MS, withTimeout } from './friends';
import { ensureNotificationPermission, readNotificationPermission } from './notifications';
import { learnOwnCourses, ownCoursesReady } from './ownCoursesStore';
import { readLater } from './planLater';
import { endedCourses, parseLinks, planLinks } from './planLinks';
import { buildPlanReminders, isCancelledCourse, missedPlaceIds, PLAN_REMINDER_ID_PREFIX, PLAN_REMINDER_SLOTS, planTimes, type PlanCourse, type PlanTimes } from './planReminder';
import { decidedPlaceIds, planEndsNote, POLL_COURSE_COLUMNS, pollsClient, pollsReady, withPollsAuth, type OwnerPoll } from './polls';
import { readVisits } from './pollVisits';
import { noInbox, readInbox, watchInbox } from './receivedApi';
import { cancelledCourseIds, changedPlans, receivedTimes, type Inbox } from './receivedPlans';
import { sessionFollower } from './sessionState';
import { readStoredSession, supabase } from './supabase';

export interface Plans {
  courses: PlanCourse[];
  polls: OwnerPoll[];
  visits: ReadonlyMap<string, string>;
  /** "다음에 갈게요"를 고른 코스와 날짜 */
  later: ReadonlySet<string>;
  /** 코스와 투표를 모두 읽었는지. 아니면 예약을 바꾸지 않는다 */
  complete: boolean;
  /** 다시 담아야 하는 바뀐 약속과 취소된 약속의 코스. 확인하지 못했으면 null 이고 예약을 바꾸지 않는다 */
  changed: ReadonlySet<string> | null;
  /** 약속 시간 (코스나 투표 id별) */
  times: PlanTimes;
}

const COURSES_MAX = 200;
const REFRESH_DELAY_MS = 1_000;
const CONFIRM_WAIT_MS = 3_000;

let queue: Promise<void> = Promise.resolve();
/** 로그아웃하거나 계정이 바뀔 때마다 올린다. 진행 중이던 예약은 세대가 다르면 멈춘다 */
let generation = 0;
/** 늦게 읽은 앞 목록으로 예약하지 않게 하는 순서 */
let readSeq = 0;
let appliedSeq = 0;
let currentUserId: string | null | undefined;

const courseOf = (row: Record<string, unknown>): PlanCourse[] =>
  typeof row.id === 'string'
    ? [{ id: row.id, date: typeof row.course_date === 'string' ? row.course_date : null, status: row.status === 'done' || row.status === 'active' ? row.status : 'planned', row }]
    : [];

async function readCourses(): Promise<PlanCourse[] | null> {
  if (!supabase) return null;
  const abort = new AbortController();
  const query = supabase.from('courses').select(POLL_COURSE_COLUMNS).order('created_at', { ascending: false }).limit(COURSES_MAX).abortSignal(abort.signal);
  const r = await withTimeout(query, CALL_TIMEOUT_MS, () => abort.abort()).catch(() => null);
  return r && !r.error && Array.isArray(r.data) ? (r.data as unknown as Array<Record<string, unknown>>).flatMap(courseOf) : null;
}

/** 내 투표. 투표를 쓸 수 없는 서버면 빈 배열(known 은 false), 확인하지 못했으면 null */
async function readMine(): Promise<{ polls: OwnerPoll[] | null; known: boolean }> {
  if (!(await pollsReady.check())) return { polls: [], known: false };
  const r = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
  return r.ok ? { polls: r.polls, known: true } : { polls: null, known: false };
}
const readPolls = async (): Promise<OwnerPoll[] | null> => (await readMine()).polls;

const linksKey = (userId: string): string => `lifecuration.plan.links.${userId}`;
/** 장소를 지우거나 고쳐 끝난 약속의 내 코스에서 날짜를 비운다. 비우지 못해도 이번 목록과 예약에서는 빼고 다음에 다시 비운다 */
async function clearEnded(courses: PlanCourse[], polls: readonly OwnerPoll[]): Promise<PlanCourse[]> {
  const userId = (await supabase?.auth.getSession().catch(() => null))?.data.session?.user.id;
  if (!supabase || !userId) return courses;
  const client = supabase;
  const before = parseLinks(await AsyncStorage.getItem(linksKey(userId)).catch(() => null));
  const ended = endedCourses(before, polls, courses, new Date());
  const left: string[] = [];
  for (const id of ended) {
    const r = await withTimeout(client.rpc(SET_COURSE_DATE_RPC, { p_course_id: id, p_date: null }), CALL_TIMEOUT_MS, () => undefined).catch(() => null);
    if (!r || r.error) left.push(id);
  }
  const next = JSON.stringify([...planLinks(polls), ...before.filter((l) => left.includes(l.courseId))]);
  if (next !== JSON.stringify(before)) await AsyncStorage.setItem(linksKey(userId), next).catch(() => undefined);
  return courses.map((c) => (ended.includes(c.id) ? { ...c, date: null } : c));
}

/** 장소를 지우거나 고치기 전 확인 창에 붙일 말. 약속이 없거나 제때 확인하지 못하면 null */
export async function readPlanEndsNote(placeIds: readonly string[]): Promise<string | null> {
  if (placeIds.length === 0) return null;
  const polls = await withTimeout(readPolls(), CONFIRM_WAIT_MS, () => undefined).catch(() => null);
  return planEndsNote(polls ?? [], placeIds);
}

async function cancelAll(): Promise<void> {
  await Promise.all(Array.from({ length: PLAN_REMINDER_SLOTS }, (_, i) => Notifications.cancelScheduledNotificationAsync(`${PLAN_REMINDER_ID_PREFIX}${i}`).catch(() => {})));
}

const NONE = { changed: new Set<string>(), times: new Map<string, string>() };
/** 바뀌었거나 취소된 약속의 코스와 담은 약속의 시간. 담은 약속이 없으면 묻지 않는다 */
async function readReceived(courses: readonly PlanCourse[], given: Inbox | null): Promise<{ changed: ReadonlySet<string> | null; times: PlanTimes }> {
  const received = courses.some((c) => c.status === 'planned' && c.date !== null && typeof (c.row as { received_token?: unknown } | undefined)?.received_token === 'string');
  if (!received) return NONE;
  const r = given ? { ok: true as const, inbox: given } : await readInbox();
  if (!r.ok) return noInbox(r) ? NONE : { ...NONE, changed: null };
  return { changed: new Set([...changedPlans(r.inbox).map((p) => p.courseId), ...cancelledCourseIds(r.inbox)]), times: receivedTimes(r.inbox) };
}

/** 바뀐 약속은 다시 담을 때까지, 취소된 약속은 다시 알리지 않는다 */
export const steady = (p: Plans): PlanCourse[] => p.courses.filter((c) => !p.changed?.has(c.id) && !isCancelledCourse(c));

async function reschedule(p: Plans, seq: number, started: number): Promise<void> {
  if (started !== generation || seq < appliedSeq) return;
  appliedSeq = seq;
  const granted = (await readNotificationPermission()) === 'granted';
  await cancelAll();
  if (!granted) return;
  for (const [i, r] of buildPlanReminders(steady(p), p.polls, p.visits, new Date(), p.later, p.times).entries()) {
    if (started !== generation) break;
    await Notifications.scheduleNotificationAsync({
      identifier: `${PLAN_REMINDER_ID_PREFIX}${i}`,
      content: { title: r.title, body: r.body, data: { url: r.url } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: r.at },
    });
  }
  // 예약하는 도중에 로그아웃했으면 되돌린다
  if (started !== generation) await cancelAll();
}

function enqueue(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work).catch((e) => console.log(`[plan-reminder] error=${String(e)}`));
  return queue;
}

/** 코스와 투표를 읽고 알림을 다시 예약한다. 로그인을 확인하지 못하면 null */
export async function loadPlans(inbox: Promise<Inbox | null> = Promise.resolve(null)): Promise<Plans | null> {
  const started = generation;
  const seq = ++readSeq;
  if (!supabase || (await authDeps.getAccessToken().catch(() => null)) === null) return null;
  const [read, mine] = await Promise.all([readCourses(), readMine(), ownCoursesReady()]);
  if (started !== generation) return null;
  await learnOwnCourses(mine.polls ?? []);
  const { polls } = mine;
  const courses = read && polls && mine.known ? await clearEnded(read, polls) : read;
  if (started !== generation) return null;
  const [visits, later] = await Promise.all([readVisits([...new Set([...decidedPlaceIds(polls ?? []), ...missedPlaceIds(polls ?? [], new Date())])]), readLater()]);
  const { changed, times } = await readReceived(courses ?? [], await inbox.catch(() => null));
  if (started !== generation) return null;
  const plans: Plans = { courses: courses ?? [], polls: polls ?? [], visits, later, complete: courses !== null && polls !== null, changed, times: planTimes(courses ?? [], polls ?? [], times) };
  if (plans.complete && changed !== null) void enqueue(() => reschedule(plans, seq, started));
  return plans;
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** 날짜, 삭제, 다녀옴을 바꾼 뒤 부른다. 이어서 바꾸면 한 번만 읽는다 */
export function refreshPlanReminders(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void loadPlans().catch((e) => console.log(`[plan-reminder] refresh error=${String(e)}`));
  }, REFRESH_DELAY_MS);
}

/** 어느 화면에서든 바뀌거나 취소된 약속을 알게 되면 옛 예약을 바로 지운다 */
let seenChanged = '';
watchInbox((box) => {
  const key = [...changedPlans(box).map((p) => p.courseId), ...cancelledCourseIds(box)].sort().join();
  if (key === seenChanged) return;
  seenChanged = key;
  refreshPlanReminders();
});

/** 날짜를 정해 저장한 뒤. 알림 권한을 아직 묻지 않았으면 한 번 묻고 예약한다. 이어지는 화면이 이유와 함께 권하면(AlertOffer) ask 를 끈다 */
export async function planSaved(date: string | null, ask = true): Promise<void> {
  if (date !== null && ask) await ensureNotificationPermission();
  refreshPlanReminders();
}

// 로그아웃, 앱을 열었을 때 세션이 끝나 있는 경우, 다른 계정으로 로그인한 경우
supabase?.auth.onAuthStateChange(sessionFollower(readStoredSession, (event, session) => {
  const userId = session?.user.id ?? null;
  if (event !== 'SIGNED_OUT' && userId === currentUserId) return;
  const switched = currentUserId !== undefined;
  currentUserId = userId;
  if (userId !== null && !switched) return;
  generation += 1;
  seenChanged = '';
  void enqueue(cancelAll);
  // 보던 화면에서 로그인하면 홈을 거치지 않으므로 여기에서 다시 예약한다
  if (userId !== null) refreshPlanReminders();
}));
