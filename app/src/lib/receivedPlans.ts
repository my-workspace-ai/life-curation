/**
 * 받은 약속과 친구에게 보내기 — 순수 로직 (Node 테스트용). 호출은 polls.ts 의 클라이언트와 receivedApi.ts.
 * API 문서: docs/api-contract.md "내 약속에 담기", "친구에게 약속 보내기". 흐름: docs/product/connected-flow.md 10절
 */
import { formatCourseDate, SLOT_ORDER, type CourseSlot, type Transport } from './course.ts';
import type { FriendState } from './friends.ts';
import type { PollsFailure } from './polls.ts';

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

export interface PublicPlan {
  title: string;
  /** undefined = 담을 수 없는 서버 */
  date: string | null | undefined;
  transport: Transport;
  /** 정하지 않았으면 비어 있다 */
  stops: PublicStop[];
  decided: boolean;
  closed: boolean;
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
  };
}

// ---- 받은 약속 ----
interface PlanBase {
  token: string;
  title: string;
  date: string | null;
  placeName: string | null;
  stopCount: number;
  /** 담거나 본 뒤에 내용이 바뀌었다 */
  changed: boolean;
}

/** 내 코스로 담은 약속 */
export interface ReceivedPlan extends PlanBase {
  courseId: string;
  /** 지금 내용으로 다시 담을 수 있다 */
  replaceable: boolean;
}

/** 친구가 보낸 약속. courseId 가 있으면 이미 담았다 */
export interface SharedPlan extends PlanBase {
  shareId: string;
  pairId: string | null;
  nickname: string;
  courseId: string | null;
  isNew: boolean;
}

export interface Inbox {
  plans: ReceivedPlan[];
  /** null = 친구에게 보내기가 없는 서버 */
  shares: SharedPlan[] | null;
  newCount: number;
  next: SharedPlan | null;
}

function planBase(raw: Obj): PlanBase | null {
  const token = planToken(raw.token);
  return token ? { token, title: str(raw.title) ?? '약속', date: str(raw.date), placeName: str(raw.place_name), stopCount: num(raw.stop_count) ?? 0, changed: raw.changed === true } : null;
}

function toReceivedPlan(raw: unknown): ReceivedPlan | null {
  const base = isObject(raw) ? planBase(raw) : null;
  const courseId = isObject(raw) ? str(raw.course_id) : null;
  return base && courseId && isObject(raw) ? { ...base, courseId, replaceable: raw.replaceable === true } : null;
}

function toSharedPlan(raw: unknown): SharedPlan | null {
  const base = isObject(raw) ? planBase(raw) : null;
  const shareId = isObject(raw) ? str(raw.share_id) : null;
  if (!base || !shareId || !isObject(raw)) return null;
  return { ...base, shareId, pairId: str(raw.pair_id), nickname: str(raw.nickname) ?? '친구', courseId: str(raw.course_id), isNew: raw.is_new === true };
}

export function parseInbox(raw: unknown): Inbox | null {
  if (!isObject(raw) || !Array.isArray(raw.plans)) return null;
  const summary = isObject(raw.summary) ? raw.summary : {};
  return {
    plans: list(raw.plans, toReceivedPlan),
    shares: Array.isArray(raw.shares) ? list(raw.shares, toSharedPlan) : null,
    newCount: Math.max(0, Math.floor(num(summary.new_count) ?? 0)),
    next: toSharedPlan(summary.next),
  };
}

/** 아직 담지 않은, 친구가 보낸 약속 */
export const waitingShares = (box: Inbox | null): SharedPlan[] => (box?.shares ?? []).filter((s) => s.courseId === null);

/** 알림으로 열었을 때 바로 보여 줄 약속: 새 약속이 하나뿐이면 그 token */
export function onlyNew(box: Inbox): string | null {
  const fresh = waitingShares(box).filter((s) => s.isNew);
  return fresh.length === 1 ? fresh[0].token : null;
}

/** 이 약속을 보는 것으로 새 약속을 모두 본 것이 되는지. 다른 새 약속이 있으면 본 것으로 기록하지 않는다 */
export function seesAllNew(box: Inbox, token: string): boolean {
  const fresh = waitingShares(box).filter((s) => s.isNew);
  return fresh.length > 0 && fresh.every((s) => s.token === token);
}

const notPast = (date: string | null, now: Date): boolean => date === null || date >= new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

/** 홈의 받은 약속 줄: 새 약속, 없으면 담거나 빼지 않은 약속. 친구 이름과 장소 이름은 넣지 않는다 */
export function homeReceived(box: Inbox | null, now: Date = new Date()): { value: string; route: string } | null {
  if (!box) return null;
  if (box.newCount > 0) {
    return box.newCount === 1 && box.next
      ? { value: '친구가 약속을 보냈어요.', route: receivedRoute(box.next.token) }
      : { value: `친구가 보낸 새 약속이 ${box.newCount}개 있어요.`, route: '/poll/received' };
  }
  const left = waitingShares(box).filter((s) => notPast(s.date, now));
  if (left.length === 0) return null;
  return { value: `아직 담지 않은 약속이 ${left.length}개 있어요.`, route: left.length === 1 ? receivedRoute(left[0].token) : '/poll/received' };
}

/** 다시 담을 수 있는 바뀐 약속. 옛 날짜로 알리거나 홈에 보여 주지 않는다 */
export const changedPlans = (box: Inbox | null): ReceivedPlan[] => (box?.plans ?? []).filter((p) => p.changed && p.replaceable);

/** 홈의 바뀐 약속 줄. 지난 약속은 뺀다 (보낸 약속이면 지금 날짜, 링크로 담았으면 담은 날짜) */
export function homeChanged(box: Inbox | null, now: Date = new Date()): { value: string; route: string } | null {
  const list = changedPlans(box).filter((p) => {
    const share = box?.shares?.find((s) => s.token === p.token);
    return notPast(share ? share.date : p.date, now);
  });
  if (list.length === 0) return null;
  return list.length === 1
    ? { value: '담은 약속이 바뀌었어요. 확인하고 다시 담아 주세요.', route: receivedRoute(list[0].token) }
    : { value: `담은 약속 ${list.length}개가 바뀌었어요. 확인하고 다시 담아 주세요.`, route: '/poll/received' };
}

/** 투표 목록의 받은 약속 줄 */
export function receivedLine(box: Inbox): string {
  const waiting = waitingShares(box).length;
  if (waiting > 0) return `담지 않은 약속 ${waiting}개`;
  if (changedPlans(box).length > 0) return '바뀐 약속이 있어요';
  return box.plans.length > 0 ? `담은 약속 ${box.plans.length}개` : '친구가 보낸 약속을 여기서 볼 수 있어요';
}

/** 목록의 한 줄: 날짜와 장소 */
export function planLine(p: Pick<PlanBase, 'date' | 'placeName' | 'stopCount'>, now: Date = new Date()): string {
  const where = p.placeName ? (p.stopCount > 1 ? `${p.placeName} 외 ${p.stopCount - 1}곳` : p.placeName) : null;
  return [formatCourseDate(p.date, now) ?? '날짜는 아직 정하지 않았어요', where].filter(Boolean).join(' · ');
}

/** 약속 날짜 (한국). 오늘, 내일, 지난 약속을 함께 알려 준다 */
export function planWhen(date: string | null, now: Date = new Date()): string {
  const label = formatCourseDate(date, now);
  if (date === null || label === null) return '날짜는 아직 정하지 않았어요';
  const day = (n: number) => new Date(now.getTime() + 9 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
  return date === day(0) ? `오늘 · ${label}` : date === day(1) ? `내일 · ${label}` : date < day(0) ? `지난 약속 · ${label}` : label;
}

/** 이 친구가 보낸 약속 중 이 장소의 것. 친구 화면에서 새로 가자고 하기 전에 보여 준다 */
export function shareOfPlace(box: Inbox | null, pairId: string, placeName: string): SharedPlan | null {
  const key = (n: string | null) => (n ?? '').replace(/\s+/g, '').toLowerCase();
  return sharesOfPair(box, pairId).find((s) => key(s.placeName) === key(placeName)) ?? null;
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

/** 보낼 친구의 순서: 새로 연결된 친구, 겹친 곳이 있는 친구, 최근에 연결한 친구 (friend_state 는 연결한 순서) */
export function sendOrder(friends: readonly Friend[]): Friend[] {
  return friends
    .map((f, i) => ({ f, i }))
    .sort((a, b) => Number(b.f.isNew) - Number(a.f.isNew) || Number(b.f.overlapCount > 0) - Number(a.f.overlapCount > 0) || b.i - a.i)
    .map((x) => x.f);
}

/** 처음 선택: 아직 보내지 않은 친구가 한 명이면 그 친구 */
export function preselected(friends: readonly Friend[], sent: readonly string[]): string[] {
  const left = friends.filter((f) => !sent.includes(f.id));
  return left.length === 1 && friends.length === 1 ? [left[0].id] : [];
}

/** "민지님에게 보냈어요" */
export function sentLine(friends: readonly Friend[], sent: readonly string[]): string | null {
  if (sent.length === 0) return null;
  const name = friends.find((f) => f.id === sent[0])?.nickname;
  const who = name ? `${name}님` : '친구';
  return sent.length > 1 ? `${name ? `${who} 외 ${sent.length - 1}명` : `친구 ${sent.length}명`}에게 보냈어요` : `${who}에게 보냈어요`;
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
