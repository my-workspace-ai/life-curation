/**
 * 홈의 "다음 할 일" 줄 — 순수 함수 (Node 테스트용). 설계: docs/product/connected-flow.md 12절
 * 친구 이름은 이미 아는 이름(연결한 친구, 나에게 보낸 사람)만 쓴다. 알림에는 여전히 이름과 장소를 넣지 않는다.
 */
import { homeFriendLine, type FriendState } from './friends.ts';
import { dayNumberToDate, localDayNumber } from './localDay.ts';
import type { SavedPost } from './myPosts.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import { splitDrawer } from './drawer.ts';
import { appointments, homeMissed, type Appointment, type PlanCourse, type PlanTimes } from './planReminder.ts';
import { whenLabel } from './planTime.ts';
import { courseOfPoll, type OwnerPoll } from './polls.ts';
import { filterPlaces, TIMING_STATUS_LABEL, type TimingStatus } from './postFilter.ts';
import { changedPlans, homeChanged, homeReceived, openVotes, placeLine, planChangeLine, planLine, reachedIds, receivedRoute, waitingShares, type Inbox } from './receivedPlans.ts';

export interface HomeLine {
  label: string;
  value: string;
  hint: string;
  route: string;
}

/** 홈에 보여 줄 약속 수 */
export const HOME_PLANS = 2;

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

const FRIEND = '친구';
/** "지민 님과", "지민 님 외 1명과". 이름을 모르면 null */
export function withNames(names: ReadonlyArray<string | null | undefined>): string | null {
  const known = [...new Set(names.filter((n): n is string => Boolean(n) && n !== FRIEND))];
  if (known.length === 0) return null;
  return known.length === 1 ? `${known[0]} 님과` : `${known[0]} 님 외 ${known.length - 1}명과`;
}

/** "로우키 성수 외 2곳" */
function placesLabel(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  return names.length === 1 ? names[0] : `${names[0]} 외 ${names.length - 1}곳`;
}

function courseLabel(row: unknown): string | null {
  if (!isObject(row)) return null;
  const stops = (Array.isArray(row.course_stops) ? row.course_stops.filter(isObject) : []).sort((a, b) => Number(a.position) - Number(b.position));
  return placesLabel(stops.flatMap((s) => text(s.place_name) ?? [])) ?? text(row.title);
}

const decidedOf = (p: OwnerPoll) => p.options.find((o) => o.position === p.decided) ?? null;

/** 이 약속을 만든 내 투표 */
function pollsOf(a: Pick<Appointment, 'kind' | 'id'>, courses: readonly PlanCourse[], polls: readonly OwnerPoll[]): OwnerPoll[] {
  if (a.kind === 'poll') return polls.filter((p) => p.id === a.id);
  const rows = courses.flatMap((c) => (c.row === undefined ? [] : [c.row]));
  return polls.filter((p) => {
    const decided = decidedOf(p);
    return p.courseId === a.id || (!p.courseId && decided !== null && courseOfPoll(rows, p, decided, polls)?.id === a.id);
  });
}

/** 이미 약속 줄로 보이는 투표. 아래에 한 번 더 보여 주지 않는다 */
export function shownPolls(list: ReadonlyArray<Pick<Appointment, 'kind' | 'id'>>, courses: readonly PlanCourse[], polls: readonly OwnerPoll[]): Set<string> {
  return new Set(list.flatMap((a) => pollsOf(a, courses, polls).map((p) => p.id)));
}

/** 오늘과 다가오는 약속 (가까운 순): 장소, 날짜, 함께 가는 친구 */
export function homeAppointments(
  courses: readonly PlanCourse[],
  polls: readonly OwnerPoll[],
  visits: ReadonlyMap<string, string>,
  inbox: Inbox | null,
  friends: FriendState | null,
  now: Date,
  times: PlanTimes = new Map(),
): { list: Appointment[]; lines: HomeLine[] } {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  const list = appointments(courses, polls, visits, now).slice(0, HOME_PLANS);
  const lines = list.map((a): HomeLine => {
    const { where, who } = planParts(a, courses, polls, inbox, friends);
    return {
      label: a.day === today ? '오늘 약속' : a.day === today + 1 ? '내일 약속' : '다가오는 약속',
      value: [where, whenLabel(dayNumberToDate(a.day), times.get(a.id), now), who].filter(Boolean).join(' · '),
      hint: '약속을 열어요',
      route: `/${a.kind}/${a.id}`,
    };
  });
  return { list, lines };
}

/** 약속의 장소와 함께 가는 친구. 이름을 아는 친구만 */
function planParts(a: Pick<Appointment, 'kind' | 'id'>, courses: readonly PlanCourse[], polls: readonly OwnerPoll[], inbox: Inbox | null, friends: FriendState | null): { where: string | null; who: string | null; pairIds: string[] } {
  const nameOf = new Map(friends?.friends.map((f) => [f.id, f.nickname]) ?? []);
  const mine = pollsOf(a, courses, polls);
  const row = a.kind === 'course' ? courses.find((c) => c.id === a.id)?.row : undefined;
  const where = a.kind === 'course' ? courseLabel(row) : mine[0] ? (decidedOf(mine[0])?.place_name ?? null) : null;
  const token = isObject(row) ? text(row.received_token) : null;
  const senders = token ? (inbox?.shares ?? []).filter((s) => s.token === token) : [];
  const sent = mine.flatMap(reachedIds);
  return {
    where,
    who: withNames([...senders.map((s) => s.nickname), ...sent.map((id) => nameOf.get(id))]),
    pairIds: [...new Set([...senders.flatMap((s) => s.pairId ?? []), ...sent])],
  };
}

/** 다녀왔는지 물을 지난 약속. friendId 는 겹친 곳이 남아 바로 열 수 있는 그 약속의 친구 (한 명일 때) */
export interface HomeMissedLine extends HomeLine {
  id: string;
  date: string;
  friendId: string | null;
}

export function homeMissedLine(
  courses: readonly PlanCourse[],
  polls: readonly OwnerPoll[],
  visits: ReadonlyMap<string, string>,
  later: ReadonlySet<string>,
  inbox: Inbox | null,
  friends: FriendState | null,
  now: Date,
): HomeMissedLine | null {
  const missed = homeMissed(courses, polls, visits, later, now);
  if (!missed) return null;
  const { where, who, pairIds } = planParts({ kind: missed.route.startsWith('/poll/') ? 'poll' : 'course', id: missed.id }, courses, polls, inbox, friends);
  const open = friends?.friends.filter((f) => pairIds.includes(f.id) && f.overlapCount > 0) ?? [];
  return {
    ...missed,
    value: [where, who].filter(Boolean).join(' · '),
    hint: '약속을 열어 다녀왔다고 남겨요',
    friendId: open.length === 1 && pairIds.length === 1 ? open[0].id : null,
  };
}

/** "둘 다 찜한 곳" 줄. 연결한 친구가 있으면 이름을 보여 준다 */
export function homeOverlapLine(state: FriendState | null, now: Date = new Date()): string {
  const line = homeFriendLine(state, now);
  const list = [...(state?.friends ?? [])].sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.overlapCount - a.overlapCount);
  const who = withNames(list.map((f) => f.nickname));
  const [first] = list;
  if (!first || who === null) return line;
  // 숨기는 중이거나 다른 안내가 있으면 그 글을 그대로 보여 준다
  if (first.isNew) return `${who} 연결됐어요. 둘 다 찜한 곳을 확인해 보세요.`;
  return line === FRIENDS_LINE ? `${who} 같이 갈 곳을 골라 보세요.` : line;
}
/** lib/friends.ts homeFriendLine 이 연결한 친구가 있을 때 주는 글 (테스트로 비교) */
const FRIENDS_LINE = '연결한 친구와 같이 갈 곳을 골라 보세요.';

/** 받은 약속과 투표 줄. 하나뿐이면 보낸 친구와 내용을 함께 보여 준다 */
export const homeReceivedLines = (inbox: Inbox | null, now: Date = new Date()): HomeLine[] => (inbox ? homeReceived(inbox, now).map((l) => withSender(l, inbox, now)) : []);

function withSender(line: HomeLine, inbox: Inbox, now: Date): HomeLine {
  const share = waitingShares(inbox).find((s) => receivedRoute(s.token) === line.route);
  if (share) return { ...line, value: [from(share.nickname), planLine(share, now)].filter(Boolean).join(' · ') };
  const vote = openVotes(inbox, now).find((v) => receivedRoute(v.token) === line.route);
  if (vote) return { ...line, value: [from(vote.nickname), placesLabel(vote.optionNames) ?? vote.title].filter(Boolean).join(' · ') };
  return line;
}
const from = (nickname: string): string | null => (nickname === FRIEND ? null : `${nickname} 님이 보냈어요`);

/** 바뀐 약속 한 줄. 앞뒤 날짜를 알면 함께, 모르면 지금 날짜를 알 때만 날짜를 보여 준다 */
export function homeChangedLine(inbox: Inbox | null, now: Date = new Date()): HomeLine | null {
  const line = homeChanged(inbox, now);
  if (!line || !inbox) return null;
  const plan = changedPlans(inbox).find((p) => receivedRoute(p.token) === line.route);
  const share = plan ? inbox.shares?.find((s) => s.token === plan.token) : undefined;
  const moved = planChangeLine(plan ?? null, now);
  const what = plan && (moved ? [moved, placeLine(share ?? plan)].filter(Boolean).join(' · ') : share ? planLine(share, now) : plan.placeName);
  const value = plan
    ? [what, withNames([share?.nickname ?? plan.nickname]), '확인하고 다시 담아 주세요'].filter(Boolean).join(' · ')
    : line.value;
  return { label: '바뀐 약속', value, hint: '바뀐 약속을 보고 다시 담아요', route: line.route };
}

/** 곧 끝나거나 곧 잊힐 곳. 누르면 내 장소가 그 조건으로 열려 같은 수가 보인다 */
export function homeTimingLines(posts: SavedPost[], now: Date): HomeLine[] {
  const { active } = splitDrawer(posts, now);
  return (['endingSoon', 'soonForgotten'] as const satisfies readonly TimingStatus[]).flatMap((timing): HomeLine[] => {
    const hits = filterPlaces(active, { timing, now });
    const where = placesLabel(hits.map((h) => h.place.place_name ?? '이름 없는 장소'));
    return where ? [{ label: TIMING_STATUS_LABEL[timing], value: where, hint: '내 장소에서 이곳들만 봐요', route: `/my?timing=${timing}` }] : [];
  });
}
