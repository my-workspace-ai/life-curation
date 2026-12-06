/**
 * 받은 약속과 친구에게 보내기 — 순수 로직 (Node 테스트용). 호출은 polls.ts 의 클라이언트와 receivedApi.ts.
 * API 문서: docs/api-contract.md "내 약속에 담기", "친구에게 약속 보내기". 흐름: docs/product/connected-flow.md 10절
 */
import { SLOT_ORDER, type CourseSlot, type Transport } from './course.ts';
import { parseInviteCode, type FriendState } from './friends.ts';
import { changeLine, planTime, whenLabel } from './planTime.ts';
import { describePollsFailure, type OwnerPoll, type PollsFailure } from './polls.ts';

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = <T>(raw: unknown, f: (x: unknown) => T | null): T[] => (Array.isArray(raw) ? raw.map(f).filter((x): x is T => x !== null) : []);
const map = (v: unknown, prefix: string): string | null => (typeof v === 'string' && v.startsWith(prefix) ? v : null);

// ---- 링크 ----
/** 투표 페이지 (web/poll). 앱은 열 때만 사용한다 */
const POLL_PAGE = 'https://life-curation-poll.lifecuration.workers.dev/p/';
export const RECEIVED_LINK = 'lifecuration://poll/received';
const TOKEN_RE = /^[0-9a-f]{32}$/;

/** 링크의 token 파라미터. 모양이 다르면 null */
export function planToken(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && TOKEN_RE.test(v) ? v : null;
}

/** 붙여 넣은 글(공유 글 전체, 투표 링크, 앱 링크) → token. 없으면 null */
export function parsePlanLink(text: string): string | null {
  const found = /(?:\/p\/|poll\/received\?(?:[^\s#]*&)?token=)([0-9a-f]{32})(?![0-9a-z])/i.exec(text)?.[1] ?? text.trim();
  return planToken(found.toLowerCase());
}

/** 초대 코드 입력칸의 글: 약속이나 투표 링크면 그 token, 아니면 초대 코드 */
export function joinTarget(text: string): { plan: string } | { code: string } | null {
  const code = parseInviteCode(text);
  if (code) return { code };
  const plan = parsePlanLink(text);
  return plan ? { plan } : null;
}

export const pollPage = (token: string): string => `${POLL_PAGE}${token}`;
export const receivedRoute = (token: string): string => `/poll/received?token=${token}`;

/** 약속 알림의 data.url → 앱 경로. 받은 약속 화면만 연다 */
export function receivedNotificationRouteOf(data: unknown): string | null {
  const url = isObject(data) ? data.url : null;
  if (url === RECEIVED_LINK) return '/poll/received?open=new';
  if (typeof url !== 'string' || !url.startsWith(`${RECEIVED_LINK}?token=`)) return null;
  const token = planToken(url.slice(RECEIVED_LINK.length + '?token='.length));
  return token ? receivedRoute(token) : null;
}

/** 내가 만든 투표의 링크인지 */
export function ownPollOf<T extends { shareUrl: string | null }>(polls: readonly T[], token: string): T | null {
  return polls.find((p) => p.shareUrl?.endsWith(`/p/${token}`)) ?? null;
}

// ---- 링크에 보이는 약속 (공개 view) ----
export interface PublicStop {
  slot: CourseSlot | null;
  name: string;
  category: string | null;
  address: string | null;
  naver: string;
  kakao: string;
  legM: number | null;
}

/** 투표의 후보. 득표는 투표했거나 마감된 뒤에만 있다 */
export interface PublicOption {
  position: number;
  place_name: string;
  address: string | null;
  category: string | null;
  naver_map_url: string;
  kakao_map_url: string;
  votes: number | null;
}

export interface PublicPlan {
  title: string;
  /** undefined = 담을 수 없는 서버 */
  date: string | null | undefined;
  transport: Transport;
  /** 정하지 않았으면 비어 있다 */
  stops: PublicStop[];
  decided: boolean;
  closed: boolean;
  options: PublicOption[];
  myVotes: number[];
  /** 투표했거나 마감된 뒤에만 있다 */
  voters: number | null;
  removed: number;
  closesAt: string | null;
  time: string | null;
  /** 보낸 사람이 취소했다. 장소와 날짜는 오지 않는다 */
  cancelled: boolean;
}

function publicOption(raw: unknown): PublicOption | null {
  const stop = publicStop(raw);
  const position = isObject(raw) ? num(raw.position) : null;
  if (!stop || position === null || !isObject(raw)) return null;
  return { position, place_name: stop.name, address: stop.address, category: stop.category, naver_map_url: stop.naver, kakao_map_url: stop.kakao, votes: num(raw.votes) };
}

function publicStop(raw: unknown): PublicStop | null {
  if (!isObject(raw)) return null;
  const name = str(raw.place_name);
  const naver = map(raw.naver_map_url, 'https://map.naver.com/');
  const kakao = map(raw.kakao_map_url, 'https://map.kakao.com/');
  if (!name || !naver || !kakao) return null;
  const slot = (SLOT_ORDER as readonly unknown[]).includes(raw.slot) ? (raw.slot as CourseSlot) : null;
  return { slot, name, category: str(raw.category), address: str(raw.address), naver, kakao, legM: num(raw.leg_distance_m) };
}

export function parsePublicPlan(raw: unknown): PublicPlan | null {
  if (!isObject(raw)) return null;
  const title = str(raw.title);
  if (!title) return null;
  const course = isObject(raw.course) ? raw.course : null;
  const closed = raw.closed === true;
  const decidedAt = closed ? num(raw.decided) : null;
  const picked = Array.isArray(raw.options) && decidedAt !== null ? raw.options.find((o) => isObject(o) && o.position === decidedAt) : null;
  const one = publicStop(picked);
  const stops = decidedAt === null ? [] : course ? list(course.stops, publicStop) : one ? [one] : [];
  const transport = course?.transport;
  return {
    title: str(raw.decided_title) ?? title,
    date: 'plan_date' in raw ? str(raw.plan_date) : undefined,
    transport: transport === 'transit' || transport === 'car' ? transport : 'walk',
    stops, decided: decidedAt !== null && stops.length > 0, closed,
    options: list(raw.options, publicOption).sort((a, b) => a.position - b.position),
    myVotes: list(raw.my_votes, num), voters: num(raw.voters), removed: num(raw.removed) ?? 0, closesAt: str(raw.closes_at),
    time: planTime(raw.plan_time), cancelled: raw.cancelled === true,
  };
}

/** 다시 읽은 뒤에도 남아 있는 후보만 고른 것으로 본다 */
export const shownPicks = (picked: ReadonlySet<number>, options: readonly Pick<PublicOption, 'position'>[]): Set<number> => new Set(options.map((o) => o.position).filter((n) => picked.has(n)));

// ---- 받은 약속 ----
interface PlanBase {
  token: string;
  title: string;
  date: string | null;
  placeName: string | null;
  stopCount: number;
  /** 담거나 본 뒤에 내용이 바뀌었다 */
  changed: boolean;
  time: string | null;
  /** 마지막으로 담은 때의 날짜와 시간. undefined = 모르는 서버 */
  savedDate?: string | null;
  savedTime?: string | null;
}

/** 내 코스로 담은 약속 */
export interface ReceivedPlan extends PlanBase {
  courseId: string;
  /** 지금 내용으로 다시 담을 수 있다 */
  replaceable: boolean;
  /** 보낸 사람이 취소했다 */
  cancelled: boolean;
  /** 지금 링크의 날짜와 시간. undefined = 모르는 서버 */
  linkDate?: string | null;
  linkTime?: string | null;
  pairId: string | null;
  /** 나에게 보낸 친구의 이름. 링크로만 받았으면 null */
  nickname: string | null;
}

/** 취소된 약속. 목록에서 뺄 때까지 보인다 */
export interface CancelledPlan {
  cancelId: string;
  pairId: string | null;
  nickname: string | null;
  title: string;
  placeName: string | null;
  date: string | null;
  time: string | null;
  /** 내가 담은 코스 */
  courseId: string | null;
  isNew: boolean;
}

/** 친구가 보낸 약속. courseId 가 있으면 이미 담았다 */
export interface SharedPlan extends PlanBase {
  shareId: string;
  pairId: string | null;
  nickname: string;
  courseId: string | null;
  isNew: boolean;
  /** 담으면 보낸 친구에게 보인다. 투표로만 받은 약속은 보이지 않는다 */
  savedNotice?: boolean;
}

/** 친구가 보낸 투표. 투표 중이거나 마감했지만 정하지 않았다 */
export interface SharedVote {
  shareId: string;
  pairId: string | null;
  nickname: string;
  token: string;
  title: string;
  optionNames: string[];
  closesAt: string | null;
  closed: boolean;
  isNew: boolean;
  /** 이 기기에서 투표했다. 서버는 알지 못한다 */
  voted: boolean;
}

export interface Inbox {
  plans: ReceivedPlan[];
  /** null = 친구에게 보내기가 없는 서버 */
  shares: SharedPlan[] | null;
  /** null = 투표를 친구에게 보낼 수 없는 서버 */
  votes: SharedVote[] | null;
  newCount: number;
  next: SharedPlan | null;
  cancelled: CancelledPlan[];
  /** 담으면 보낸 친구에게 보이는 서버 */
  savedNotice?: boolean;
}

function planBase(raw: Obj): PlanBase | null {
  const token = planToken(raw.token);
  return token ? { token, title: str(raw.title) ?? '약속', date: str(raw.date), placeName: str(raw.place_name), stopCount: num(raw.stop_count) ?? 0, changed: raw.changed === true, time: planTime(raw.time), ...('saved_date' in raw ? { savedDate: str(raw.saved_date), savedTime: planTime(raw.saved_time) } : {}) } : null;
}

function toReceivedPlan(raw: unknown): ReceivedPlan | null {
  const base = isObject(raw) ? planBase(raw) : null;
  const courseId = isObject(raw) ? str(raw.course_id) : null;
  return base && courseId && isObject(raw) ? {
    ...base, courseId, replaceable: raw.replaceable === true, cancelled: raw.link === 'cancelled', pairId: str(raw.pair_id), nickname: str(raw.nickname),
    ...('link_date' in raw ? { linkDate: str(raw.link_date), linkTime: planTime(raw.link_time) } : {}),
  } : null;
}

function toCancelledPlan(raw: unknown): CancelledPlan | null {
  const cancelId = isObject(raw) ? str(raw.cancel_id) : null;
  if (!cancelId || !isObject(raw)) return null;
  return {
    cancelId, pairId: str(raw.pair_id), nickname: str(raw.nickname), title: str(raw.title) ?? '약속', placeName: str(raw.place_name),
    date: str(raw.date), time: planTime(raw.time), courseId: str(raw.course_id), isNew: raw.is_new === true,
  };
}

function toSharedPlan(raw: unknown): SharedPlan | null {
  const base = isObject(raw) ? planBase(raw) : null;
  const shareId = isObject(raw) ? str(raw.share_id) : null;
  if (!base || !shareId || !isObject(raw)) return null;
  return { ...base, shareId, pairId: str(raw.pair_id), nickname: str(raw.nickname) ?? '친구', courseId: str(raw.course_id), isNew: raw.is_new === true, ...(raw.saved_notice === true ? { savedNotice: true } : {}) };
}

function toSharedVote(raw: unknown): SharedVote | null {
  if (!isObject(raw)) return null;
  const token = planToken(raw.token);
  const shareId = str(raw.share_id);
  if (!token || !shareId) return null;
  return {
    shareId, token, pairId: str(raw.pair_id), nickname: str(raw.nickname) ?? '친구', title: str(raw.title) ?? '투표',
    optionNames: list(raw.option_names, str), closesAt: str(raw.closes_at), closed: raw.closed === true, isNew: raw.is_new === true, voted: false,
  };
}

/** 이 기기에서 투표한 것을 표시한다 */
export const withVoted = (box: Inbox, tokens: ReadonlySet<string>): Inbox => ({ ...box, votes: box.votes?.map((v) => ({ ...v, voted: tokens.has(v.token) })) ?? null });

export function parseInbox(raw: unknown): Inbox | null {
  if (!isObject(raw) || !Array.isArray(raw.plans)) return null;
  const summary = isObject(raw.summary) ? raw.summary : {};
  return {
    plans: list(raw.plans, toReceivedPlan),
    shares: Array.isArray(raw.shares) ? list(raw.shares, toSharedPlan) : null,
    votes: Array.isArray(raw.votes) ? list(raw.votes, toSharedVote) : null,
    newCount: Math.max(0, Math.floor(num(summary.new_count) ?? 0)),
    next: toSharedPlan(summary.next),
    cancelled: list(raw.cancelled, toCancelledPlan),
    savedNotice: raw.saved_notice === true,
  };
}

/** 아직 담지 않은, 친구가 보낸 약속 */
export const waitingShares = (box: Inbox | null): SharedPlan[] => (box?.shares ?? []).filter((s) => s.courseId === null);

const closesLater = (v: SharedVote, now: Date): boolean => !(Date.parse(v.closesAt ?? '') <= now.getTime());
/** 지금 투표할 수 있는, 친구가 보낸 투표 */
export const openVotes = (box: Inbox | null, now: Date = new Date()): SharedVote[] => (box?.votes ?? []).filter((v) => !v.closed && closesLater(v, now));
/** 이 기기에서 아직 투표하지 않은 열린 투표 */
const leftVotes = (box: Inbox, now: Date): SharedVote[] => openVotes(box, now).filter((v) => !v.voted);

/** 새 약속과 아직 투표하지 않은 새 투표 */
const freshItems = (box: Inbox, now: Date): Array<{ token: string }> => [...waitingShares(box), ...leftVotes(box, now)].filter((s) => s.isNew);

/** 알림으로 열었을 때 바로 보여 줄 약속이나 투표: 새 것이 하나뿐이면 그 token */
export function onlyNew(box: Inbox, now: Date = new Date()): string | null {
  const fresh = freshItems(box, now);
  return fresh.length === 1 ? fresh[0].token : null;
}

/** 이것을 보면 새 약속과 투표를 모두 본 것이 되는지. 다른 새 것이 있으면 본 것으로 기록하지 않는다 */
export function seesAllNew(box: Inbox, token: string, now: Date = new Date()): boolean {
  const fresh = freshItems(box, now);
  return fresh.length > 0 && fresh.every((s) => s.token === token);
}

const notPast = (date: string | null, now: Date): boolean => date === null || date >= new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

/** 홈의 받은 약속 줄과 받은 투표 줄. 약속은 담거나 뺄 때까지, 투표는 투표하거나 마감할 때까지 보인다. 친구 이름과 장소 이름은 넣지 않는다 */
export function homeReceived(box: Inbox | null, now: Date = new Date()): Array<{ label: string; hint: string; value: string; route: string }> {
  if (!box) return [];
  const all = '/poll/received';
  const out: ReturnType<typeof homeReceived> = [];
  // 100개까지만 오는 목록에 없는 새 약속도 집계한다
  const waiting = waitingShares(box).filter((s) => notPast(s.date, now));
  const plans = Math.max(waiting.length, box.newCount);
  if (plans > 0) {
    const fresh = box.newCount >= plans;
    const only = plans === 1 ? (waiting[0] ?? box.next) : null;
    out.push({
      label: '받은 약속', hint: '받은 약속을 열어요',
      value: !fresh ? `아직 담지 않은 약속이 ${plans}개 있어요.` : plans === 1 ? '친구가 약속을 보냈어요.' : `친구가 보낸 새 약속이 ${plans}개 있어요.`,
      route: only ? receivedRoute(only.token) : all,
    });
  }
  const votes = leftVotes(box, now);
  if (votes.length > 0) {
    const fresh = votes.every((v) => v.isNew);
    out.push({
      label: '받은 투표', hint: '받은 투표를 열어요',
      value: fresh && votes.length === 1 ? '친구가 투표를 보냈어요.' : `친구가 보낸 ${fresh ? '새 ' : ''}투표가 ${votes.length}개 있어요.`,
      route: votes.length === 1 ? receivedRoute(votes[0].token) : all,
    });
  }
  return out;
}

/** 취소된, 담은 약속의 코스. 예약 알림과 홈의 약속 줄에서 뺀다 */
export const cancelledCourseIds = (box: Inbox | null): Set<string> =>
  new Set([...(box?.plans ?? []).filter((p) => p.cancelled).map((p) => p.courseId), ...(box?.cancelled ?? []).flatMap((c) => c.courseId ?? [])]);

/** 이 코스에 담은 약속의 취소 표시 */
export const cancelledOfCourse = (box: Inbox | null, courseId: string): CancelledPlan | null => box?.cancelled.find((c) => c.courseId === courseId) ?? null;

/** "하린 님이 취소했어요" */
export const cancelledBy = (nickname: string | null): string => (nickname && nickname !== '친구' ? `${nickname} 님이 취소했어요` : '보낸 사람이 취소했어요');

/** 취소된 약속 한 줄: 날짜와 장소 */
export const cancelledLine = (c: Pick<CancelledPlan, 'date' | 'time' | 'placeName'>, now: Date = new Date()): string | null =>
  [whenLabel(c.date, c.time, now), c.placeName].filter(Boolean).join(' · ') || null;

/** 홈의 취소된 약속 줄. 아직 보지 않았고 지나지 않은 것만 */
export function homeCancelled(box: Inbox | null, now: Date = new Date()): { label: string; value: string; hint: string; route: string } | null {
  const fresh = (box?.cancelled ?? []).filter((c) => c.isNew && notPast(c.date, now));
  if (fresh.length === 0) return null;
  const only = fresh.length === 1 ? fresh[0] : null;
  return {
    label: '취소된 약속', hint: '취소된 약속을 봐요', route: '/poll/received',
    value: only ? [cancelledLine(only, now), cancelledBy(only.nickname)].filter(Boolean).join(' · ') : `취소된 약속이 ${fresh.length}개 있어요.`,
  };
}

/** 담은 약속의 바뀐 날짜와 시간. "12월 5일 (토) → 12월 12일 (토)" */
export const planChangeLine = (p: Pick<ReceivedPlan, 'savedDate' | 'savedTime' | 'linkDate' | 'linkTime'> | null, now: Date = new Date()): string | null =>
  p ? changeLine({ date: p.savedDate, time: p.savedTime }, { date: p.linkDate, time: p.linkTime }, now) : null;

/** 담은 코스의 약속 시간 (코스 id별) */
export const receivedTimes = (box: Inbox | null): Map<string, string> => new Map((box?.plans ?? []).flatMap((p) => (p.time && !p.cancelled ? [[p.courseId, p.time] as const] : [])));

/** 다시 담을 수 있는 바뀐 약속. 옛 날짜로 알리거나 홈에 보여 주지 않는다 */
export const changedPlans = (box: Inbox | null): ReceivedPlan[] => (box?.plans ?? []).filter((p) => p.changed && p.replaceable);

/** 홈의 바뀐 약속 줄. 지난 약속은 뺀다 (보낸 약속이면 지금 날짜, 링크로 담았으면 담은 날짜) */
export function homeChanged(box: Inbox | null, now: Date = new Date()): { value: string; route: string } | null {
  const list = changedPlans(box).filter((p) => {
    const share = box?.shares?.find((s) => s.token === p.token);
    return notPast(share ? share.date : p.linkDate !== undefined ? p.linkDate : p.date, now);
  });
  if (list.length === 0) return null;
  return list.length === 1
    ? { value: '담은 약속이 바뀌었어요. 확인하고 다시 담아 주세요.', route: receivedRoute(list[0].token) }
    : { value: `담은 약속 ${list.length}개가 바뀌었어요. 확인하고 다시 담아 주세요.`, route: '/poll/received' };
}

/** 투표 목록의 받은 약속 줄 */
export function receivedLine(box: Inbox, now: Date = new Date()): string {
  const waiting = waitingShares(box).length;
  const votes = leftVotes(box, now).length;
  if (box.cancelled.some((c) => c.isNew)) return '취소된 약속이 있어요';
  if (waiting + votes > 0) return [waiting > 0 ? `담지 않은 약속 ${waiting}개` : null, votes > 0 ? `투표하지 않은 투표 ${votes}개` : null].filter(Boolean).join(' · ');
  if (changedPlans(box).length > 0) return '바뀐 약속이 있어요';
  const kept = box.plans.filter((p) => !p.cancelled).length;
  return kept > 0 ? `담은 약속 ${kept}개` : '친구가 보낸 약속을 여기서 볼 수 있어요';
}

export const placeLine = (p: Pick<PlanBase, 'placeName' | 'stopCount'>): string | null =>
  p.placeName && p.stopCount > 1 ? `${p.placeName} 외 ${p.stopCount - 1}곳` : p.placeName;

/** 목록과 화면의 약속 이름: 장소 이름. 장소를 모르면 제목 */
export const planTitle = (p: Pick<PlanBase, 'title' | 'placeName' | 'stopCount'>): string => placeLine(p) ?? p.title;

/** 링크에 보이는 약속의 이름 */
export const publicTitle = (p: Pick<PublicPlan, 'title' | 'stops' | 'decided' | 'cancelled'>): string =>
  p.decided && !p.cancelled ? placeLine({ placeName: p.stops[0]?.name ?? null, stopCount: p.stops.length }) ?? p.title : p.title;

/** 날짜와 시간 한 줄. 이름에 장소가 있는 줄에 쓴다 */
export const whenLine = (p: Pick<PlanBase, 'date'> & { time?: string | null }, now: Date = new Date()): string => whenLabel(p.date, p.time, now) ?? '날짜는 아직 정하지 않았어요';

/** 목록의 한 줄: 날짜와 장소 */
export function planLine(p: Pick<PlanBase, 'date' | 'placeName' | 'stopCount'> & { time?: string | null }, now: Date = new Date()): string {
  return [whenLabel(p.date, p.time, now) ?? '날짜는 아직 정하지 않았어요', placeLine(p)].filter(Boolean).join(' · ');
}

/** 마감 시각 (한국). "12월 5일 (토) 23:59" */
export function closesLabel(iso: string | null): string | null {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + 9 * 3_600_000);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${'일월화수목금토'[d.getUTCDay()]}) ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** 받은 투표 한 줄 */
export function voteLine(v: SharedVote, now: Date = new Date()): string {
  if (v.closed || !closesLater(v, now)) return '투표가 끝났어요. 정해지면 약속으로 볼 수 있어요.';
  const until = closesLabel(v.closesAt);
  return [v.voted ? '투표했어요' : `후보 ${v.optionNames.length}곳`, until ? `${until}에 마감` : null].filter(Boolean).join(' · ');
}

/** 약속 날짜 (한국). 오늘, 내일, 지난 약속을 함께 알려 준다 */
export function planWhen(date: string | null, now: Date = new Date(), time: string | null = null): string {
  const label = whenLabel(date, time, now);
  if (date === null || label === null) return '날짜는 아직 정하지 않았어요';
  const day = (n: number) => new Date(now.getTime() + 9 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
  return date === day(0) ? `오늘 · ${label}` : date === day(1) ? `내일 · ${label}` : date < day(0) ? `지난 약속 · ${label}` : label;
}

const nameKey = (n: string | null): string => (n ?? '').replace(/\s+/g, '').toLowerCase();

/** 이 친구가 보낸 약속 중 이 장소의 것. 친구 화면에서 새로 가자고 하기 전에 보여 준다 */
export function shareOfPlace(box: Inbox | null, pairId: string, placeName: string, now: Date = new Date()): SharedPlan | null {
  return sharesOfPair(box, pairId, now).find((s) => nameKey(s.placeName) === nameKey(placeName)) ?? null;
}

/** 이 친구가 보낸 열린 투표. 투표했으면 뒤로 간다 */
export const votesOfPair = (box: Inbox | null, pairId: string, now: Date = new Date()): SharedVote[] =>
  openVotes(box, now).filter((v) => v.pairId === pairId).sort((a, b) => Number(a.voted) - Number(b.voted));

/** 이 친구가 보낸 열린 투표 가운데 이 장소가 후보인 것 */
export function voteOfPlace(box: Inbox | null, pairId: string, placeName: string, now: Date = new Date()): SharedVote | null {
  return votesOfPair(box, pairId, now).find((v) => v.optionNames.some((n) => nameKey(n) === nameKey(placeName))) ?? null;
}

/** 이 친구가 보낸 지나지 않은 약속 */
export function sharesOfPair(box: Inbox | null, pairId: string, now: Date = new Date()): SharedPlan[] {
  return (box?.shares ?? []).filter((s) => s.pairId === pairId && notPast(s.date, now));
}
export const shareRoute = (s: Pick<SharedPlan, 'courseId' | 'token'>): string => (s.courseId ? `/course/${s.courseId}` : receivedRoute(s.token));

/** 다시 담을 수 있는 바뀐 약속 */
export function changedPlan(box: Inbox | null, courseId: string): ReceivedPlan | null {
  return changedPlans(box).find((p) => p.courseId === courseId) ?? null;
}

// ---- 친구에게 보내기 ----
type Friend = FriendState['friends'][number];

type SendTarget = Pick<OwnerPoll, 'decided' | 'closed' | 'hidden' | 'shareUrl' | 'sentPairIds' | 'votePairIds'>;

/** 친구의 앱으로 보낼 수 있는지. 정하기 전이면 투표를 보낼 수 있는 서버에서 열려 있을 때만 */
export function canSendToApp(p: SendTarget): boolean {
  if (p.hidden || p.shareUrl === null || p.sentPairIds === undefined) return false;
  return p.decided !== null || (!p.closed && Array.isArray(p.votePairIds));
}

/** 지금 보낸 상태인 친구. 정하기 전에는 투표를, 정한 뒤에는 약속을 보낸 친구 */
export const sentIds = (p: Pick<OwnerPoll, 'decided' | 'sentPairIds' | 'votePairIds'>): string[] => (p.decided === null ? p.votePairIds : p.sentPairIds) ?? [];

/** 이 약속을 앱에서 볼 수 있는 친구. 정하기 전에 투표를 보낸 친구도 정한 뒤에는 약속으로 본다 */
export const reachedIds = (p: Pick<OwnerPoll, 'decided' | 'sentPairIds' | 'votePairIds'>): string[] => [...new Set([...(p.decided === null ? [] : p.sentPairIds ?? []), ...(p.votePairIds ?? [])])];

/** 방금 보낸 친구를 추가한다. 약속으로 보냈으면 투표만 보낸 친구에서 뺀다 */
export function withSent<P extends Pick<OwnerPoll, 'decided' | 'sentPairIds' | 'votePairIds'>>(p: P, ids: readonly string[]): P {
  const all = [...new Set([...sentIds(p), ...ids])];
  return p.decided === null ? { ...p, votePairIds: all } : { ...p, sentPairIds: all, votePairIds: p.votePairIds?.filter((id) => !ids.includes(id)) ?? null };
}

/** 보낼 친구의 순서: 새로 연결된 친구, 겹친 곳이 있는 친구, 최근에 연결한 친구 (friend_state 는 연결한 순서) */
export function sendOrder(friends: readonly Friend[]): Friend[] {
  return friends
    .map((f, i) => ({ f, i }))
    .sort((a, b) => Number(b.f.isNew) - Number(a.f.isNew) || Number(b.f.overlapCount > 0) - Number(a.f.overlapCount > 0) || b.i - a.i)
    .map((x) => x.f);
}

/** 처음 선택: 그 친구의 화면에서 시작했으면 그 친구(from)와 투표를 보낸 친구, 아니면 투표를 보낸 친구, 없으면 하나뿐인 친구. 이미 보낸 친구는 뺀다 */
export function preselected(friends: readonly Friend[], sent: readonly string[], voted: readonly string[] = [], from: string | null = null): string[] {
  const left = friends.filter((f) => !sent.includes(f.id));
  if (from !== null && left.some((f) => f.id === from)) return [...new Set([from, ...left.filter((f) => voted.includes(f.id)).map((f) => f.id)])];
  const before = left.filter((f) => voted.includes(f.id)).map((f) => f.id);
  if (before.length > 0) return before;
  return left.length === 1 && friends.length === 1 ? [left[0].id] : [];
}

/** 이름을 이만큼까지 모두 적는다 */
const NAMES_MAX = 3;
/** "민지 님에게 보냈어요", "민지 님, 하린 님에게 보냈어요" */
export function sentLine(friends: readonly Friend[], sent: readonly string[], what = ''): string | null {
  const who = whoLine(friends, sent);
  return who && `${who}에게 ${what ? `${what} 보냈어요` : '보냈어요'}`;
}

/** 보낸 상태 줄. 담은 친구는 따로 적는다. "하린 님에게 보냈어요", "이수아 님이 담았어요" */
export function sentLines(friends: readonly Friend[], sent: readonly string[], saved: readonly string[] | undefined, what = ''): string[] {
  const kept = sent.filter((id) => saved?.includes(id));
  const who = whoLine(friends, kept);
  return [sentLine(friends, sent.filter((id) => !kept.includes(id)), what), who && `${who}${who.endsWith('님') || who.endsWith('명') ? '이' : '가'} 담았어요`].filter((x): x is string => x !== null);
}

function whoLine(friends: readonly Friend[], sent: readonly string[]): string | null {
  if (sent.length === 0) return null;
  const names = sent.flatMap((id) => friends.find((f) => f.id === id)?.nickname ?? []).map((n) => `${n} 님`);
  const shown = names.slice(0, names.length > NAMES_MAX ? 1 : NAMES_MAX);
  const rest = sent.length - shown.length;
  return shown.length > 0 ? `${shown.join(', ')}${rest > 0 ? ` 외 ${rest}명` : ''}` : sent.length > 1 ? `친구 ${sent.length}명` : '친구';
}

type Sent = { ok: true; sent: string[] } | PollsFailure;
export type Delivery = { kind: 'sent'; sent: string[]; missed: boolean } | { kind: 'unsure' } | { kind: 'failed'; failure: PollsFailure };
export const isLost = (f: PollsFailure): boolean => f.error.code === 'TIMEOUT' || f.error.code === 'NETWORK_ERROR' || f.error.code === 'SERVICE_UNAVAILABLE' || f.error.code === 'INVALID_RESPONSE';

/**
 * 친구에게 보낸다. 이미 보낸 친구를 다시 보내도 서버는 바꾸지 않으므로 응답을 잃으면 한 번 더 보내고,
 * 그래도 모르면 지금 보낸 상태(check)를 확인한다. check 는 sent_pair_ids, 읽지 못하면 null
 */
export async function deliverPlan(pairIds: readonly string[], send: () => Promise<Sent>, check: () => Promise<readonly string[] | null>): Promise<Delivery> {
  let r = await send();
  if (!r.ok && isLost(r)) r = await send();
  if (r.ok) {
    const sent = r.sent;
    return { kind: 'sent', sent, missed: pairIds.some((id) => !sent.includes(id)) };
  }
  if (!isLost(r)) return { kind: 'failed', failure: r };
  const now = await check().catch(() => null);
  return now && pairIds.every((id) => now.includes(id)) ? { kind: 'sent', sent: [...pairIds], missed: false } : { kind: 'unsure' };
}

/** 응답을 잃었으면 한 번 더 부른다 (같은 요청을 다시 보내도 결과가 같은 동작) */
export async function againIfLost<T extends { ok: true }>(run: () => Promise<T | PollsFailure>): Promise<T | PollsFailure> {
  const r = await run();
  return !r.ok && isLost(r) ? run() : r;
}

/** 같은 화면의 다른 상태를 막는 안내 */
const PLAN_TITLE: Partial<Record<string, string>> = {
  NOT_FOUND: '볼 수 없는 약속이에요',
  NOT_DECIDED: '아직 갈 곳을 정하지 않았어요',
  NOT_REPLACEABLE: '다시 담을 수 없어요',
  LIMIT_EXCEEDED: '지금은 더 할 수 없어요',
  BAD_REQUEST: '처리하지 못했어요',
  CONFIG_MISSING: '아직 준비하고 있어요',
};

/** 약속 보내기와 담기의 오류. 서버가 이유를 알려 주면 그대로 보여 준다 */
export function describePlanFailure(f: PollsFailure, base: { title: string; message: string }): { title: string; message: string } {
  const title = PLAN_TITLE[f.error.code];
  return title ? { title, message: f.error.message.trim() || base.message } : base;
}

export const SEND_UNSURE = { title: '보냈는지 확인하지 못했어요', message: '인터넷 연결을 확인하고 다시 보내 주세요. 이미 보낸 친구에게 두 번 가지 않아요.' };

/** 친구에게 보내기의 오류. 서버의 개수 안내는 약속의 말이라 투표면 바꿔 적는다 */
export function describeSendFailure(f: PollsFailure, vote: boolean): { title: string; message: string } {
  if (vote && f.error.code === 'LIMIT_EXCEEDED') return { title: '투표를 더 보낼 수 없어요', message: '한 투표는 친구 10명까지, 같은 친구에게는 하루 5번까지 보낼 수 있어요.' };
  return describePlanFailure(f, { title: '친구에게 보내지 못했어요', message: '잠시 뒤 다시 보내 주세요.' });
}

/** 친구 화면에서 투표를 보낸 뒤의 할 일. 보냈는지 모르면 링크로 한 번 더 보내지 않게 알리기만 한다 */
export function afterDirectSend(r: Delivery): 'sent' | 'unsure' | 'link' {
  return r.kind === 'unsure' ? 'unsure' : r.kind === 'sent' && !r.missed ? 'sent' : 'link';
}

/** 같은 투표를 다시 보낼 수 있는지 */
export const canResendVote = (p: Pick<OwnerPoll, 'decided' | 'closed' | 'hidden' | 'shareUrl'>): boolean => p.decided === null && !p.closed && !p.hidden && p.shareUrl !== null;

/** 투표하기의 오류. 만든 사람에게 하는 안내 대신 투표하는 사람의 말로 알린다 */
export function describeVoteFailure(f: PollsFailure): { title: string; message: string } {
  const own = f.error.message.trim();
  switch (f.error.code) {
    case 'CLOSED': return { title: '투표가 끝났어요', message: '정해지면 여기서 약속으로 볼 수 있어요.' };
    case 'NOT_FOUND': return { title: '볼 수 없는 투표예요', message: '기간이 지났거나 만든 사람이 지운 투표예요.' };
    case 'LIMIT_EXCEEDED': return { title: '지금은 투표할 수 없어요', message: own || '투표한 사람이 너무 많아요.' };
    case 'BAD_REQUEST': return { title: '후보가 바뀌었어요', message: '다시 불러온 후보를 확인하고 투표해 주세요.' };
    default: return isLost(f) ? { title: '투표했는지 확인하지 못했어요', message: '인터넷 연결을 확인하고 다시 눌러 주세요. 두 번 투표되지 않아요.' } : describePollsFailure(f);
  }
}
