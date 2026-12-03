/**
 * 약속 알림과 홈의 약속 한 줄 — 순수 함수 (Node 테스트용). 예약은 planReminderSync.ts.
 * 글에 장소와 친구 이름을 넣지 않는다. 시각은 한국 시간. 설계: docs/product/connected-flow.md 9절
 */
import type { SavedCourse } from './course.ts';
import { COURSE_LINK_PREFIX } from './courseVisit.ts';
import { DAY_MS, dateDayNumber, localDayNumber, parseIso } from './localDay.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import { courseOfPoll, planDateOf, pollDone, type OwnerPoll } from './polls.ts';

export const PLAN_REMINDER_MAX = 10;
export const PLAN_REMINDER_ID_PREFIX = 'plan-reminder-';
/** 약속 하나에 전날과 당일 두 번 */
export const PLAN_REMINDER_SLOTS = PLAN_REMINDER_MAX * 2;
export const POLL_LINK_PREFIX = 'lifecuration://poll/';
const EVE = 18 * 60 + 30;
const MORNING = 10 * 60;
const TITLE = '약속';

export type PlanCourse = Pick<SavedCourse, 'id' | 'date' | 'status'> & { row?: unknown };

export interface Appointment {
  /** 1970-01-01 = 0 (한국) */
  day: number;
  kind: 'course' | 'poll';
  id: string;
}

export interface PlanReminder {
  at: Date;
  title: string;
  body: string;
  url: string;
}

/**
 * 오늘부터의 약속 (가까운 순). 다녀온 코스는 뺀다.
 * 투표에서 만든 코스가 있으면 코스의 날짜를 따르고 약속 날짜는 보지 않는다.
 */
export function appointments(courses: readonly PlanCourse[], polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, now: Date): Appointment[] {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  const out: Appointment[] = [];
  for (const c of courses) {
    const day = dateDayNumber(c.date);
    if (day !== null && day >= today && c.status !== 'done') out.push({ day, kind: 'course', id: c.id });
  }
  const rows = courses.flatMap((c) => (c.row === undefined ? [] : [c.row]));
  for (const p of polls) {
    const day = dateDayNumber(planDateOf(p));
    const decided = p.options.find((o) => o.position === p.decided);
    if (p.hidden || !decided || day === null || day < today || pollDone(p, visits)) continue;
    if (p.courseId || courseOfPoll(rows, p, decided)) continue;
    out.push({ day, kind: 'poll', id: p.id });
  }
  return out.sort((a, b) => a.day - b.day || (a.kind === b.kind ? 0 : a.kind === 'course' ? -1 : 1));
}

const at = (day: number, minutes: number): Date => new Date(day * DAY_MS + (minutes - KST_OFFSET_MINUTES) * 60_000);
const linkOf = (a: Pick<Appointment, 'kind' | 'id'>): string => `${a.kind === 'course' ? COURSE_LINK_PREFIX : POLL_LINK_PREFIX}${a.id}`;

/** 예약할 알림 (가까운 순). 같은 시각에는 한 번만 알린다 */
export function buildPlanReminders(courses: readonly PlanCourse[], polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, now: Date): PlanReminder[] {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  const days: Array<{ day: number; list: PlanReminder[] }> = [];
  for (const a of appointments(courses, polls, visits, now)) {
    if (days.some((d) => d.day === a.day)) continue;
    const url = linkOf(a);
    days.push({
      day: a.day,
      list: [
        { at: at(a.day - 1, EVE), title: TITLE, body: '내일 약속이 있어요. 시들기 전에, 같이 가요.', url },
        { at: at(a.day, MORNING), title: TITLE, body: '오늘 약속이 있어요.', url },
      ],
    });
  }
  for (const p of polls) {
    if (p.hidden || p.decided !== null || p.options.length === 0) continue;
    const planned = dateDayNumber(planDateOf(p));
    const closes = parseIso(p.closesAt);
    if (planned !== null ? planned < today : closes === null) continue;
    const day = planned ?? localDayNumber(closes as Date, KST_OFFSET_MINUTES) + 1;
    days.push({
      day,
      list: [{ at: planned !== null ? at(day - 1, EVE) : at(day, MORNING), title: '투표', body: '아직 갈 곳을 정하지 않은 투표가 있어요.', url: `${POLL_LINK_PREFIX}${p.id}` }],
    });
  }
  const seen = new Set<number>();
  return days
    .map((d) => ({ ...d, list: d.list.filter((r) => r.at.getTime() > now.getTime()) }))
    .filter((d) => d.list.length > 0)
    .sort((a, b) => a.day - b.day)
    .slice(0, PLAN_REMINDER_MAX)
    .flatMap((d) => d.list)
    .filter((r) => !seen.has(r.at.getTime()) && Boolean(seen.add(r.at.getTime())))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 정할 차례 알림을 누르면 열 투표 화면. 코스 알림은 courseNotificationRouteOf 가 처리한다 */
export function pollNotificationRouteOf(data: unknown): string | null {
  const url = data && typeof data === 'object' ? (data as { url?: unknown }).url : null;
  if (typeof url !== 'string' || !url.startsWith(POLL_LINK_PREFIX)) return null;
  const id = url.slice(POLL_LINK_PREFIX.length);
  return UUID_RE.test(id) ? `/poll/${id}` : null;
}

/** 홈에 보여 줄 오늘이나 내일의 약속 하나. 장소와 친구 이름은 넣지 않는다 */
export function homePlan(courses: readonly PlanCourse[], polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, now: Date): { label: string; value: string; route: string } | null {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  const a = appointments(courses, polls, visits, now)[0];
  if (!a || a.day > today + 1) return null;
  return {
    label: a.day === today ? '오늘 약속' : '내일 약속',
    value: a.kind === 'course' ? '코스를 확인해 보세요. 시들기 전에, 같이 가요.' : '정한 곳을 확인해 보세요. 시들기 전에, 같이 가요.',
    route: `/${a.kind}/${a.id}`,
  };
}
