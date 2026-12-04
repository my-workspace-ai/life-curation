/**
 * 약속 알림 — 순수 함수 (Node 테스트용). 예약은 planReminderSync.ts, 홈의 약속 줄은 homeNext.ts.
 * 알림 글에 장소와 친구 이름을 넣지 않는다. 시각은 한국 시간. 설계: docs/product/connected-flow.md 9절
 */
import type { SavedCourse } from './course.ts';
import { COURSE_LINK_PREFIX } from './courseVisit.ts';
import { DAY_MS, dateDayNumber, dayNumberToDate, localDayNumber, parseIso } from './localDay.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import { timeMinutes } from './planTime.ts';
import { courseOfPoll, isCancelled, planDateOf, pollDone, type OwnerPoll } from './polls.ts';

export const PLAN_REMINDER_MAX = 10;
export const PLAN_REMINDER_ID_PREFIX = 'plan-reminder-';
/** 약속 하나에 전날, 당일, 다음 날 세 번. 빌드 8이 예약한 0~19도 이 안에 있어 함께 지운다 */
export const PLAN_REMINDER_SLOTS = PLAN_REMINDER_MAX * 3;
/** 지난 약속을 묻는 날 수 */
export const MISSED_DAYS = 3;
export const POLL_LINK_PREFIX = 'lifecuration://poll/';
const EVE = 18 * 60 + 30;
const MORNING = 10 * 60;
/** 이른 약속은 한 시간 전에 알리되 이보다 이르면 전날 알림만 남긴다 */
const EARLIEST = 7 * 60;
const NEXT_DAY = 11 * 60;
const TITLE = '약속';

export type PlanCourse = Pick<SavedCourse, 'id' | 'date' | 'status'> & { row?: unknown };

export interface Appointment {
  /** 1970-01-01 = 0 (한국) */
  day: number;
  kind: 'course' | 'poll';
  id: string;
}

/** 약속의 시간 (코스나 투표 id별) */
export type PlanTimes = ReadonlyMap<string, string>;
const NO_TIMES: PlanTimes = new Map();

/** 내 약속의 시간. 붙인 코스와 투표에서 만든 코스에도 같은 시간을 쓰고, 담은 코스의 시간(received)과 합친다 */
export function planTimes(courses: readonly PlanCourse[], polls: readonly OwnerPoll[], received: PlanTimes = NO_TIMES): Map<string, string> {
  const rows = courses.flatMap((c) => (c.row === undefined ? [] : [c.row]));
  const out = new Map(received);
  for (const p of polls) {
    const decided = p.options.find((o) => o.position === p.decided);
    if (!p.planTime || !decided) continue;
    out.set(p.id, p.planTime);
    const made = p.courseId ? courses.find((c) => c.id === p.courseId) : courses.find((c) => c.id === courseOfPoll(rows, p, decided, polls)?.id);
    // 코스의 날짜를 따로 바꿨으면 투표의 시간은 그 날짜의 것이 아니다
    if (made && made.date === planDateOf(p)) out.set(made.id, p.planTime);
  }
  return out;
}

/** 담은 약속을 보낸 사람이 취소한 코스 */
export const isCancelledCourse = (c: PlanCourse): boolean => Boolean((c.row as { received_cancelled_at?: unknown } | null | undefined)?.received_cancelled_at);

export interface PlanReminder {
  at: Date;
  title: string;
  body: string;
  url: string;
}

/**
 * 오늘(from 이 있으면 그날)부터의 약속 (가까운 순). 다녀온 코스는 뺀다.
 * 투표에서 만든 코스가 있으면 코스의 날짜를 따르고 약속 날짜는 보지 않는다.
 */
export function appointments(courses: readonly PlanCourse[], polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, now: Date, from: number = localDayNumber(now, KST_OFFSET_MINUTES)): Appointment[] {
  const out: Appointment[] = [];
  for (const c of courses) {
    const day = dateDayNumber(c.date);
    if (day !== null && day >= from && c.status !== 'done') out.push({ day, kind: 'course', id: c.id });
  }
  const rows = courses.flatMap((c) => (c.row === undefined ? [] : [c.row]));
  for (const p of polls) {
    const day = dateDayNumber(planDateOf(p));
    const decided = p.options.find((o) => o.position === p.decided);
    if (p.hidden || !decided || day === null || day < from || pollDone(p, visits)) continue;
    if (p.courseId || courseOfPoll(rows, p, decided, polls)) continue;
    out.push({ day, kind: 'poll', id: p.id });
  }
  return out.sort((a, b) => a.day - b.day || (a.kind === b.kind ? 0 : a.kind === 'course' ? -1 : 1));
}

/** id 는 코스나 투표 */
export const laterKey = (id: string, date: string): string => `${id}:${date.slice(0, 10)}`;

/** 기기에 저장한 "다음에 갈게요" 목록. 읽을 수 없으면 비어 있다 */
export function parseLater(raw: string | null): Set<string> {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** 목록에 넣거나 뺀 값. 더 묻지 않는 지난 날짜는 지운다 */
export function withLater(raw: string | null, key: string, on: boolean, now: Date): string {
  const keep = [...parseLater(raw)].filter((k) => k !== key && (dateDayNumber(k.slice(k.lastIndexOf(':') + 1)) ?? -Infinity) >= localDayNumber(now, KST_OFFSET_MINUTES) - 30);
  return JSON.stringify(on ? [...keep, key] : keep);
}

/** 다녀왔는지 물을 약속: "다음에 갈게요"를 고른 약속과 투표에서 정한 곳에 이미 다녀온 코스는 뺀다 */
function unanswered(list: readonly Appointment[], courses: readonly PlanCourse[], polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, later: ReadonlySet<string>): Appointment[] {
  const rows = courses.flatMap((c) => (c.row === undefined ? [] : [c.row]));
  const visited = new Set(
    polls.flatMap((p) => {
      const decided = p.options.find((o) => o.position === p.decided);
      return decided && pollDone(p, visits) ? [p.courseId ?? courseOfPoll(rows, p, decided, polls)?.id ?? ''] : [];
    }),
  );
  return list.filter((a) => !later.has(laterKey(a.id, dayNumberToDate(a.day))) && (a.kind === 'poll' || !visited.has(a.id)));
}

/** 지난 약속까지 방문 시각을 읽을 저장 장소의 id */
export function missedPlaceIds(polls: readonly OwnerPoll[], now: Date): string[] {
  const from = localDayNumber(now, KST_OFFSET_MINUTES) - MISSED_DAYS;
  return polls.flatMap((p) => ((dateDayNumber(planDateOf(p)) ?? -Infinity) >= from ? (p.options.find((o) => o.position === p.decided)?.place_id ?? []) : []));
}

const at = (day: number, minutes: number): Date => new Date(day * DAY_MS + (minutes - KST_OFFSET_MINUTES) * 60_000);
const linkOf = (a: Pick<Appointment, 'kind' | 'id'>): string => `${a.kind === 'course' ? COURSE_LINK_PREFIX : POLL_LINK_PREFIX}${a.id}`;

/** 예약할 알림 (가까운 순). 같은 시각에는 한 번만 알린다 */
export function buildPlanReminders(courses: readonly PlanCourse[], polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, now: Date, later: ReadonlySet<string> = new Set(), times: PlanTimes = NO_TIMES): PlanReminder[] {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  const days: Array<{ day: number; list: PlanReminder[] }> = [];
  // 어제 약속은 다음 날 알림만 남아 있다
  const list = appointments(courses, polls, visits, now, today - 1);
  const asked = unanswered(list, courses, polls, visits, later);
  for (const a of list) {
    if (days.some((d) => d.day === a.day)) continue;
    const url = linkOf(a);
    const next = asked.find((x) => x.day === a.day);
    // 같은 날 여러 약속이면 가장 이른 시간
    const time = list.filter((x) => x.day === a.day).flatMap((x) => times.get(x.id) ?? []).sort()[0] ?? null;
    const morning = time === null ? MORNING : Math.min(MORNING, timeMinutes(time) - 60);
    const about = time === null ? '약속이 있어요' : `${time}에 약속이 있어요`;
    days.push({
      day: a.day,
      list: [
        { at: at(a.day - 1, EVE), title: TITLE, body: `내일 ${about}. 시들기 전에, 같이 가요.`, url },
        ...(morning >= EARLIEST ? [{ at: at(a.day, morning), title: TITLE, body: `오늘 ${about}.`, url }] : []),
        ...(next ? [{ at: at(a.day + 1, NEXT_DAY), title: TITLE, body: '어제 약속, 다녀왔나요?', url: linkOf(next) }] : []),
      ],
    });
  }
  for (const p of polls) {
    if (p.hidden || p.decided !== null || isCancelled(p) || p.options.length === 0) continue;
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

/** 홈에서 다녀왔는지 물을 지난 약속 하나 (가장 최근). 장소와 친구 이름은 넣지 않는다 */
export function homeMissed(courses: readonly PlanCourse[], polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, later: ReadonlySet<string>, now: Date): { label: string; route: string; id: string; date: string } | null {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  const past = appointments(courses, polls, visits, now, today - MISSED_DAYS).filter((a) => a.day < today);
  const days = unanswered(past, courses, polls, visits, later);
  const last = days[days.length - 1];
  const a = last && days.find((x) => x.day === last.day);
  return a ? { label: `${a.day === today - 1 ? '어제' : '지난'} 약속, 다녀왔나요?`, route: `/${a.kind}/${a.id}`, id: a.id, date: dayNumberToDate(a.day) } : null;
}
