/**
 * 문장 추천과 투표 — `polls` 함수 클라이언트와 순수 로직 (Node 테스트용)
 * API 문서: docs/api-contract.md "문장 추천과 투표 — `polls` 함수", 설계: docs/product/prompt-poll.md
 */
import { parseRetryAfter } from './analyzeClient.ts';
import type { CourseSlot, CourseStop } from './course.ts';
import { parseConnectRequests, type ConnectRequest } from './connect.ts';
import type { PollCourse } from './courseSaver.ts';
import { courseDateOptions, formatCourseDate } from './course.ts';
import { ownCourseId, pollIdOfOwnCourse } from './ownCourses.ts';
import { classify } from './placeKind.ts';
import { changeLine, planTime, whenLabel } from './planTime.ts';
import { parseInbox, parsePublicPlan, type Inbox, type PublicPlan } from './receivedPlans.ts';

export type PollKind = 'meal' | 'cafe' | 'sight' | 'bar';
export const POLL_KINDS: readonly PollKind[] = ['meal', 'cafe', 'sight', 'bar'];
export const POLL_KIND_LABEL: Record<PollKind, string> = { meal: '맛집', cafe: '카페', sight: '볼거리', bar: '술집' };

export interface Conditions {
  region: string | null;
  date: string | null;
  kind: PollKind | null;
  keyword: string | null;
}
export const EMPTY_CONDITIONS: Conditions = { region: null, date: null, kind: null, keyword: null };

export const PROMPT_MAX = 200;
export const REGION_MAX = 20;
export const KEYWORD_MAX = 15;
export const OPTIONS_MIN = 2;
export const OPTIONS_MAX = 5;

export interface Candidate {
  source: 'saved' | 'suggested';
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number | null;
  lng: number | null;
  naver_map_url: string;
  kakao_map_url: string;
  /** 고른 이유. 앱에서만 보여 준다 */
  reason: string;
  /** 직접 추가하거나 고친 장소. 집 주소일 수 있어 보내기 전에 확인한다 */
  manual: boolean;
  /** 고른 시·군·구나 시·도 밖의 후보 */
  outside?: true;
  /** 검색 결과가 서버 응답과 같음을 증명하는 서명. 투표를 만들 때 서버로 다시 보낸다 (저장 장소는 null) */
  sig: string | null;
}

/** 투표 제목에 들어갈 지역. 서버가 확인하고 서명한 값이므로 create 에 그대로 다시 보낸다 */
export interface SignedRegion {
  label: string;
  sig: string;
}

export interface PollOption {
  position: number;
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number | null;
  lng: number | null;
  naver_map_url: string;
  kakao_map_url: string;
  votes: number;
}

export interface OwnerPoll {
  id: string;
  title: string;
  shareUrl: string | null;
  region: string;
  date: string | null;
  kind: PollKind | null;
  createdAt: string | null;
  closesAt: string | null;
  purgeAt: string | null;
  closed: boolean;
  decided: number | null;
  hidden: boolean;
  /** 신고로 닫힌 링크를 다시 열 수 있는지 (한 번) */
  canReopen: boolean;
  /** 저장 장소를 지우거나 고쳐서 빠진 후보 수 */
  removed: number;
  voters: number;
  options: PollOption[];
  /** 지금 투표 링크에 보이는 코스. undefined = 코스를 붙일 수 없는 서버 */
  courseId?: string | null;
  /** 이 약속에서 만든 내 코스. 보이지 않는 코스도 있다. undefined = 짝을 기록하지 않는 서버 */
  linkedCourseId?: string | null;
  /** 정한 투표의 제목 ("성수 약속") */
  decidedTitle?: string | null;
  /** 지금 약속 날짜. undefined = 날짜를 저장할 수 없는 서버 */
  planDate?: string | null;
  /** 고를 수 있는 마지막 날 */
  planDateMax?: string | null;
  /** 지금 보낸 상태인 친구 연결. undefined = 친구에게 보낼 수 없는 서버 */
  sentPairIds?: string[];
  /** sentPairIds 가운데 약속을 담은 친구 연결. undefined = 담음 표시가 없는 서버 */
  savedPairIds?: string[];
  /** 투표 중에 보냈고 정한 뒤 다시 보내지 않은 친구 연결. null = 투표를 친구에게 보낼 수 없는 서버 */
  votePairIds?: string[] | null;
  /** 약속 시간 "HH:MM". undefined = 시간, 바로 약속, 취소를 모르는 서버 */
  planTime?: string | null;
  /** 투표 없이 만든 약속 */
  direct?: boolean;
  cancelledAt?: string | null;
  /** 취소할 때 정한 곳 */
  cancelledPosition?: number | null;
}

export type ParseReason = null | 'unclear' | 'limit' | 'failed' | 'off';
/** 문장에서 반영하지 못한 내용 */
export interface ParseExtra {
  dateMissed: boolean;
  /** 여러 날을 적어 첫날을 골랐다 */
  dateRange: boolean;
  ignored: string[];
}
export type KakaoState = 'ok' | 'partial' | 'fail' | 'off';

export type PollsErrorCode =
  | 'BAD_REQUEST' | 'AUTH_REQUIRED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFIRM_REQUIRED' | 'LIMIT_EXCEEDED' | 'CLOSED' | 'RATE_LIMITED'
  | 'OWN_POLL' | 'NOT_DECIDED' | 'NOT_REPLACEABLE'
  | 'CONFIG_MISSING' | 'NICKNAME_REQUIRED' | 'NOT_READY' | 'SEARCH_FAILED' | 'SERVICE_UNAVAILABLE'
  // 앱 쪽에서만 생기는 실패
  | 'NOT_DEPLOYED' | 'TIMEOUT' | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

export interface PollsFailure {
  ok: false;
  /** pollId = 담으려던 약속이 내 투표일 때 (OWN_POLL) */
  error: { code: PollsErrorCode; message: string; pollId?: string };
  retryAfterSeconds?: number;
}
type Ok<T> = { ok: true } & T;

const SERVER_CODES: ReadonlySet<string> = new Set([
  'BAD_REQUEST', 'AUTH_REQUIRED', 'FORBIDDEN', 'NOT_FOUND', 'CONFIRM_REQUIRED', 'LIMIT_EXCEEDED', 'CLOSED', 'RATE_LIMITED', 'CONFIG_MISSING', 'SEARCH_FAILED', 'SERVICE_UNAVAILABLE',
  'OWN_POLL', 'NOT_DECIDED', 'NOT_REPLACEABLE', 'NICKNAME_REQUIRED', 'NOT_READY',
]);

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isKind = (v: unknown): v is PollKind => typeof v === 'string' && (POLL_KINDS as readonly string[]).includes(v);
const mapUrl = (v: unknown, prefix: string): string | null => (typeof v === 'string' && v.startsWith(prefix) ? v : null);
const fail = (code: PollsErrorCode, message = ''): PollsFailure => ({ ok: false, error: { code, message } });

export function toConditions(raw: unknown): Conditions {
  const o = isObject(raw) ? raw : {};
  return { region: str(o.region), date: str(o.date), kind: isKind(o.kind) ? o.kind : null, keyword: str(o.keyword) };
}

/** 후보·투표 장소 공통 값. 이름이나 지도 링크가 없으면 null */
function toPlaceBase(raw: unknown) {
  if (!isObject(raw)) return null;
  const place_name = str(raw.place_name);
  const naver_map_url = mapUrl(raw.naver_map_url, 'https://map.naver.com/');
  const kakao_map_url = mapUrl(raw.kakao_map_url, 'https://map.kakao.com/');
  if (!place_name || !naver_map_url || !kakao_map_url) return null;
  let lat = num(raw.lat);
  let lng = num(raw.lng);
  if (lat === null || lng === null) lat = lng = null;
  return { place_id: str(raw.place_id), place_name, address: str(raw.address), category: str(raw.category), lat, lng, naver_map_url, kakao_map_url };
}

export function toCandidate(raw: unknown): Candidate | null {
  const base = toPlaceBase(raw);
  if (!base || !isObject(raw)) return null;
  const saved = raw.source === 'saved';
  // 저장 장소는 id로, 검색 결과는 좌표·서명과 함께 보내야 투표를 만들 수 있다
  const sig = saved ? null : str(raw.sig);
  if (saved ? base.place_id === null : base.lat === null || sig === null) return null;
  return { ...base, place_id: saved ? base.place_id : null, source: saved ? 'saved' : 'suggested', reason: str(raw.reason) ?? '', manual: raw.manual === true, ...(raw.outside === true ? { outside: true as const } : {}), sig };
}

export function toSignedRegion(raw: unknown): SignedRegion | null {
  const label = isObject(raw) ? str(raw.label) : null;
  const sig = isObject(raw) ? str(raw.sig) : null;
  return label && sig ? { label, sig } : null;
}

const list = <T>(raw: unknown, f: (x: unknown) => T | null): T[] => (Array.isArray(raw) ? raw.map(f).filter((x): x is T => x !== null) : []);

export function toOwnerPoll(raw: unknown): OwnerPoll | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const title = str(raw.title);
  const region = str(raw.region);
  if (!id || !title || !region) return null;
  const url = str(raw.share_url);
  return {
    id, title, region,
    shareUrl: url && /^(https:\/\/|http:\/\/localhost[:/])/.test(url) ? url : null,
    date: str(raw.date), kind: isKind(raw.kind) ? raw.kind : null, createdAt: str(raw.created_at), closesAt: str(raw.closes_at), purgeAt: str(raw.purge_at),
    closed: raw.closed === true, decided: num(raw.decided), hidden: raw.hidden === true, canReopen: raw.can_reopen === true, removed: num(raw.removed) ?? 0, voters: num(raw.voters) ?? 0,
    options: list(raw.options, (o) => {
      const base = toPlaceBase(o);
      const position = isObject(o) ? num(o.position) : null;
      return base && position !== null ? { ...base, position, votes: num((o as Obj).votes) ?? 0 } : null;
    }).sort((a, b) => a.position - b.position),
    ...('course_id' in raw ? { courseId: str(raw.course_id) } : {}),
    ...('linked_course_id' in raw ? { linkedCourseId: str(raw.linked_course_id) } : {}),
    ...('decided_title' in raw ? { decidedTitle: str(raw.decided_title) } : {}),
    ...('plan_date' in raw ? { planDate: str(raw.plan_date), planDateMax: str(raw.plan_date_max) } : {}),
    ...(Array.isArray(raw.sent_pair_ids) ? { sentPairIds: list(raw.sent_pair_ids, str) } : {}),
    ...(Array.isArray(raw.saved_pair_ids) ? { savedPairIds: list(raw.saved_pair_ids, str) } : {}),
    ...('plan_time' in raw ? { planTime: planTime(raw.plan_time), direct: raw.direct === true, cancelledAt: str(raw.cancelled_at), cancelledPosition: num(raw.cancelled_position) } : {}),
    votePairIds: Array.isArray(raw.vote_pair_ids) ? list(raw.vote_pair_ids, str) : null,
  };
}

/** 추천 카드의 한 줄 */
export const candidateLine = (c: Pick<Candidate, 'outside' | 'reason'>): string => [c.outside ? '조금 떨어진 곳' : null, c.reason].filter(Boolean).join(' · ');

/** create 요청 options: 저장 장소는 id만 (이름·주소는 서버가 DB에서 복사) */
export function optionsPayload(cs: readonly Candidate[]): Obj[] {
  return cs.map((c) => c.place_id !== null
    ? { place_id: c.place_id }
    : { place_name: c.place_name, address: c.address, category: c.category, lat: c.lat, lng: c.lng, sig: c.sig });
}

/** 바로 약속의 대상: 내 장소 한 곳이나 계획 상태의 내 코스 */
export type PlanTarget = { placeId: string } | { courseId: string };

// ---- 클라이언트 ----
export const POLLS_TIMEOUT_MS = 20_000;

export interface PollsConfig {
  supabaseUrl: string | null | undefined;
  anonKey: string | null | undefined;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

export function createPollsClient(config: PollsConfig) {
  async function call(body: Obj, token: string | null, needsToken = true): Promise<Ok<{ body: Obj }> | PollsFailure> {
    if (!config.supabaseUrl || !config.anonKey) return fail('CONFIG_MISSING');
    if (needsToken && !token) return fail('AUTH_REQUIRED');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? POLLS_TIMEOUT_MS);
    try {
      const res = await config.fetch(`${config.supabaseUrl.replace(/\/+$/, '')}/functions/v1/polls`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), apikey: config.anonKey },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const json: unknown = await res.json().catch(() => null);
      if (isObject(json) && json.ok === true) return { ok: true, body: json };
      if (isObject(json) && isObject(json.error) && typeof json.error.code === 'string' && SERVER_CODES.has(json.error.code)) {
        const f = fail(json.error.code as PollsErrorCode, typeof json.error.message === 'string' ? json.error.message : '');
        const own = str(json.error.pollId);
        if (own) f.error.pollId = own;
        const retry = parseRetryAfter(res.headers.get('retry-after'));
        return retry === undefined ? f : { ...f, retryAfterSeconds: retry };
      }
      return fail(res.status === 404 ? 'NOT_DEPLOYED' : 'INVALID_RESPONSE');
    } catch {
      return fail(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }
  const onePoll = async (body: Obj, token: string | null): Promise<Ok<{ poll: OwnerPoll }> | PollsFailure> => {
    const r = await call(body, token);
    if (!r.ok) return r;
    const poll = toOwnerPoll(r.body.poll);
    return poll ? { ok: true, poll } : fail('INVALID_RESPONSE');
  };
  const onePlan = async (body: Obj): Promise<Ok<{ plan: PublicPlan }> | PollsFailure> => {
    const r = await call(body, null, false);
    if (!r.ok) return r;
    const plan = parsePublicPlan(r.body.poll);
    return plan ? { ok: true, plan } : fail('INVALID_RESPONSE');
  };
  return {
    /** 투표까지 보낼 수 있는 상태인지 (로그인 불필요) */
    async status(): Promise<Ok<{ ready: boolean }> | PollsFailure> {
      const r = await call({ action: 'status' }, null, false);
      return r.ok ? { ok: true, ready: r.body.ready === true } : r;
    },
    async parse(text: string, token: string | null): Promise<Ok<{ conditions: Conditions; understood: boolean; reason: ParseReason } & ParseExtra> | PollsFailure> {
      const r = await call({ action: 'parse', text }, token);
      if (!r.ok) return r;
      const reason = r.body.reason;
      return {
        ok: true, conditions: toConditions(r.body.conditions), understood: r.body.understood === true,
        reason: reason === 'unclear' || reason === 'limit' || reason === 'failed' || reason === 'off' ? reason : null,
        dateMissed: r.body.dateMissed === true, dateRange: r.body.dateRange === true, ignored: list(r.body.ignored, str),
      };
    },
    async recommend(conditions: Conditions, token: string | null): Promise<Ok<{ candidates: Candidate[]; spares: Candidate[]; kakao: KakaoState; area: string | null; region: SignedRegion }> | PollsFailure> {
      const r = await call({ action: 'recommend', conditions }, token);
      if (!r.ok) return r;
      const region = toSignedRegion(r.body.region);
      if (!Array.isArray(r.body.candidates) || !region) return fail('INVALID_RESPONSE');
      const k = r.body.kakao;
      return {
        ok: true, candidates: list(r.body.candidates, toCandidate), spares: list(r.body.spares, toCandidate),
        kakao: k === 'partial' || k === 'fail' || k === 'off' ? k : 'ok', area: str(r.body.area), region,
      };
    },
    create(conditions: Conditions, region: SignedRegion, cs: readonly Candidate[], confirmedPlaceIds: string[], requestId: string, token: string | null) {
      return onePoll({ action: 'create', conditions, region, options: optionsPayload(cs), confirmedPlaceIds, requestId }, token);
    },
    async mine(token: string | null): Promise<Ok<{ polls: OwnerPoll[] }> | PollsFailure> {
      const r = await call({ action: 'mine' }, token);
      if (!r.ok) return r;
      return Array.isArray(r.body.polls) ? { ok: true, polls: list(r.body.polls, toOwnerPoll) } : fail('INVALID_RESPONSE');
    },
    close(pollId: string, position: number | null, token: string | null) {
      return onePoll({ action: 'close', pollId, position }, token);
    },
    reopen(pollId: string, token: string | null) {
      return onePoll({ action: 'reopen', pollId }, token);
    },
    /** 투표 링크에 코스를 붙인다. null 이면 뗀다 */
    course(pollId: string, courseId: string | null, confirmedPlaceIds: readonly string[], token: string | null) {
      return onePoll({ action: 'course', pollId, courseId, confirmedPlaceIds }, token);
    },
    /** 나만 저장한 코스를 이 약속의 코스로 기록한다. 친구에게 보이지 않는다 */
    link(pollId: string, courseId: string | null, token: string | null) {
      return onePoll({ action: 'link', pollId, courseId }, token);
    },
    reset(pollId: string, token: string | null) {
      return onePoll({ action: 'reset', pollId }, token);
    },
    /** 정한 약속의 날짜를 저장한다. null 이면 비운다. time 을 주지 않으면 시간은 그대로다 */
    date(pollId: string, date: string | null, token: string | null, time?: string | null) {
      return onePoll(time === undefined ? { action: 'date', pollId, date } : { action: 'date', pollId, date, time }, token);
    },
    /** 투표 없이 정해진 약속을 만든다. 같은 requestId 로 다시 보내면 먼저 만든 약속을 돌려준다 */
    plan(target: PlanTarget, when: { date: string | null; time: string | null }, confirmedPlaceIds: readonly string[], requestId: string, token: string | null) {
      return onePoll({ action: 'plan', requestId, ...target, date: when.date, time: when.date === null ? null : when.time, confirmedPlaceIds }, token);
    },
    /** 정한 약속을 취소한다. 되돌릴 수 없다 */
    cancel(pollId: string, token: string | null) {
      return onePoll({ action: 'cancel', pollId }, token);
    },
    /** 연결된 친구의 앱으로 보낸다. 이미 보낸 친구를 다시 보내도 바뀌지 않는다 */
    async send(pollId: string, pairIds: readonly string[], token: string | null): Promise<Ok<{ sent: string[] }> | PollsFailure> {
      const r = await call({ action: 'send', pollId, pairIds }, token);
      return r.ok ? (Array.isArray(r.body.sent) ? { ok: true, sent: list(r.body.sent, str) } : fail('INVALID_RESPONSE')) : r;
    },
    async unsend(pollId: string, pairIds: readonly string[], token: string | null): Promise<{ ok: true } | PollsFailure> {
      const r = await call({ action: 'unsend', pollId, pairIds }, token);
      return r.ok ? { ok: true } : r;
    },
    /** 받은 약속. seen 이면 본 것으로 기록한다 (받은 약속 화면에서만) */
    async received(seen: boolean, token: string | null): Promise<Ok<{ inbox: Inbox }> | PollsFailure> {
      const r = await call(seen ? { action: 'received', seen: true } : { action: 'received' }, token);
      if (!r.ok) return r;
      const inbox = parseInbox(r.body);
      return inbox ? { ok: true, inbox } : fail('INVALID_RESPONSE');
    },
    /** 링크의 약속을 내 코스로 담는다. 같은 링크를 다시 담으면 먼저 담은 코스를 돌려준다. notify 는 담으면 보낸 친구에게 보인다는 안내를 보여 준 때만 true */
    async receive(linkToken: string, replace: boolean, token: string | null, notify = false): Promise<Ok<{ courseId: string; created: boolean }> | PollsFailure> {
      const r = await call({ action: 'receive', token: linkToken, ...(replace ? { replace: true } : {}), ...(notify ? { notify: true } : {}) }, token);
      if (!r.ok) return r;
      const courseId = str(r.body.courseId);
      return courseId ? { ok: true, courseId, created: r.body.created === true } : fail('INVALID_RESPONSE');
    },
    /** 링크로 담은 약속을 보낸 사람에게 연결을 요청한다. 다시 보내도 하나만 남는다 */
    async connectRequest(linkToken: string, nickname: string, token: string | null): Promise<{ ok: true } | PollsFailure> {
      const r = await call({ action: 'connect_request', token: linkToken, nickname }, token);
      return r.ok ? { ok: true } : r;
    },
    async connectRequests(token: string | null): Promise<Ok<{ requests: ConnectRequest[] }> | PollsFailure> {
      const r = await call({ action: 'connect_requests' }, token);
      if (!r.ok) return r;
      const requests = parseConnectRequests(r.body.requests);
      return requests ? { ok: true, requests } : fail('INVALID_RESPONSE');
    },
    /** nickname 은 아직 이름을 정하지 않았을 때만 보낸다. pairId = 수락해 연결된 친구 */
    async connectAnswer(requestId: string, accept: boolean, nickname: string | null, token: string | null): Promise<Ok<{ pairId: string | null }> | PollsFailure> {
      const r = await call({ action: 'connect_answer', requestId, accept, ...(nickname === null ? {} : { nickname }) }, token);
      return r.ok ? { ok: true, pairId: str(r.body.pair_id) } : r;
    },
    async dismiss(shareId: string, token: string | null): Promise<{ ok: true } | PollsFailure> {
      const r = await call({ action: 'dismiss', shareId }, token);
      return r.ok ? { ok: true } : r;
    },
    /** 링크에 보이는 투표나 약속 (로그인 불필요). voterId 로 내 선택을 알아본다 */
    view(linkToken: string, voterId: string = newRequestId()) {
      return onePlan({ action: 'view', token: linkToken, voterId });
    },
    /** 투표한다 (로그인 불필요). 같은 voterId 로 다시 보내면 앞의 선택을 바꾼다 */
    vote(linkToken: string, voterId: string, positions: readonly number[]) {
      return onePlan({ action: 'vote', token: linkToken, voterId, positions: [...positions].sort((a, b) => a - b) });
    },
    async remove(pollId: string, token: string | null): Promise<{ ok: true } | PollsFailure> {
      const r = await call({ action: 'delete', pollId }, token);
      return r.ok ? { ok: true } : r;
    },
  };
}

export const pollsClient = createPollsClient({
  // EXPO_PUBLIC_* 는 빌드 시 인라인되므로 process.env.X 형태로 직접 접근한다
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
  anonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
  fetch: (input, init) => fetch(input, init),
});

export interface PollsAuthDeps {
  getAccessToken: () => Promise<string | null>;
  refreshAccessToken: () => Promise<string | null>;
}

/** 현재 토큰으로 호출하고 세션이 만료됐으면 갱신해 한 번 더 호출한다 */
export async function withPollsAuth<T extends { ok: true }>(run: (token: string | null) => Promise<T | PollsFailure>, deps: PollsAuthDeps): Promise<T | PollsFailure> {
  const token = await deps.getAccessToken().catch(() => null);
  const first = await run(token);
  if (first.ok || !token || first.error.code !== 'AUTH_REQUIRED') return first;
  const refreshed = await deps.refreshAccessToken().catch(() => null);
  return refreshed ? run(refreshed) : first;
}

// ---- 오류 문구 ----
const FAILURE: Record<PollsErrorCode, { title: string; message: string }> = {
  BAD_REQUEST: { title: '입력한 내용을 확인해 주세요', message: '조건을 바꿔 다시 시도해 주세요.' },
  AUTH_REQUIRED: { title: '로그인이 필요해요', message: '카카오로 다시 로그인하면 이어서 볼 수 있어요.' },
  FORBIDDEN: { title: '쓸 수 없는 기능이에요', message: '앱을 업데이트한 뒤 다시 시도해 주세요.' },
  NOT_FOUND: { title: '찾을 수 없어요', message: '투표 기간이 지났거나 장소가 삭제됐을 수 있어요.' },
  CONFIRM_REQUIRED: { title: '공개해도 되는지 확인해 주세요', message: '직접 추가하거나 고친 장소가 들어 있어 후보를 다시 불러왔어요. 확인한 뒤 보내 주세요.' },
  LIMIT_EXCEEDED: { title: '투표를 더 만들 수 없어요', message: '하루에 10개, 모두 30개까지 만들 수 있어요. 내일 다시 만들거나 지난 투표를 지워 주세요.' },
  OWN_POLL: { title: '내가 만든 투표예요', message: '투표와 약속에서 볼 수 있어요.' },
  NOT_DECIDED: { title: '아직 갈 곳을 정하지 않았어요', message: '갈 곳을 정한 뒤에 다시 시도해 주세요.' },
  NOT_REPLACEABLE: { title: '다시 담을 수 없어요', message: '이미 시작했거나 후기를 쓴 약속이에요.' },
  CLOSED: { title: '마감된 투표예요', message: '새 투표를 만들어 주세요.' },
  RATE_LIMITED: { title: '요청이 너무 많아요', message: '잠시 후 다시 시도해 주세요.' },
  CONFIG_MISSING: { title: '추천과 투표를 준비하고 있어요', message: '서버 설정이 끝나면 쓸 수 있어요.' },
  NICKNAME_REQUIRED: { title: '이름을 정해 주세요', message: '친구에게 보일 이름을 정하고 다시 눌러 주세요.' },
  NOT_READY: { title: '아직 쓸 수 없어요', message: '서버 업데이트가 끝나면 쓸 수 있어요.' },
  SEARCH_FAILED: { title: '장소를 찾지 못했어요', message: '잠시 후 다시 시도해 주세요.' },
  SERVICE_UNAVAILABLE: { title: '잠시 후 다시 시도해 주세요', message: '서버에 일시적인 문제가 있어요.' },
  NOT_DEPLOYED: { title: '아직 쓸 수 없어요', message: '서버 업데이트가 끝나면 쓸 수 있어요.' },
  TIMEOUT: { title: '응답이 너무 늦어요', message: '잠시 후 다시 시도해 주세요.' },
  NETWORK_ERROR: { title: '서버에 연결하지 못했어요', message: '인터넷 연결을 확인해 주세요.' },
  INVALID_RESPONSE: { title: '서버 응답을 이해하지 못했어요', message: '앱을 업데이트한 뒤 다시 시도해 주세요.' },
};

export function describePollsFailure(f: PollsFailure): { title: string; message: string } {
  const d = FAILURE[f.error.code];
  const own = f.error.message.trim();
  return (f.error.code === 'BAD_REQUEST' || f.error.code === 'RATE_LIMITED') && own !== '' ? { ...d, message: own } : d;
}

/** 칩 위에 보여 줄 안내: 이해하지 못한 이유, 빠진 지역, 읽지 못한 날짜, 추천에 반영하지 않는 말 */
export function parseNotice(understood: boolean, reason: ParseReason, c: Conditions, extra: ParseExtra = { dateMissed: false, dateRange: false, ignored: [] }): string | null {
  if (reason === 'limit') return '오늘은 문장으로 더 찾을 수 없어요. 아래에서 직접 골라 주세요.';
  if (reason === 'failed' || reason === 'off') return '지금은 문장을 읽을 수 없어요. 아래에서 직접 골라 주세요.';
  const out: string[] = [];
  if (!understood) out.push('무엇을 찾는지 이해하지 못했어요. 아래에서 직접 골라 주세요.');
  else if (c.region === null) out.push('어느 동네인지 알려 주세요.');
  if (extra.dateMissed) out.push('날짜를 읽지 못했거나 이미 지난 날짜예요. 아래에서 골라 주세요. 90일 뒤보다 먼 내년 날짜는 연도까지 적어 주세요.');
  if (extra.dateRange && c.date !== null) out.push(`여러 날을 적어 첫날(${formatCourseDate(c.date) ?? c.date})로 찾았어요. 다른 날이면 아래에서 골라 주세요.`);
  if (extra.ignored.length > 0) out.push(`추천에 반영하지 않은 말: ${extra.ignored.join(', ')}`);
  return out.length > 0 ? out.join(' ') : null;
}

/** 추천 받기를 눌렀을 때 문장에서 조건부터 찾아야 하는지. 이미 읽은 문장이면 조건으로 바로 추천받는다 */
export const needsParse = (text: string, parsed: string | null): boolean => {
  const t = text.trim();
  return t !== '' && t !== parsed?.trim();
};

/** 접힌 조건 줄에 보일 한 줄. 고른 조건이 하나도 없으면 null */
export function conditionSummary(c: Conditions, now: Date = new Date()): string | null {
  const region = c.region?.trim() || null;
  const keyword = c.keyword?.trim() || null;
  const rest = [c.kind ? POLL_KIND_LABEL[c.kind] : null, c.date ? formatCourseDate(c.date, now) ?? c.date : null, keyword].filter((v): v is string => v !== null);
  if (region === null && rest.length === 0) return null;
  return [region ?? '지역 미정', ...rest].join(' · ');
}

export const areaNotice = (area: string | null): string | null =>
  area === null ? null : `${area} 주변에서 찾았어요. 다른 곳이면 '부산 중구'처럼 시·도를 함께 적어 주세요.`;

// ---- 준비 상태 ----
/** 홈에 올 때마다 서버를 호출하지 않도록 준비됨은 5분, 안 됨은 30초 동안 다시 묻지 않는다 */
export const READY_TTL_MS = 5 * 60_000;
export const NOT_READY_TTL_MS = 30_000;
/** 버튼을 누른 뒤 준비 확인을 기다리는 시간 */
export const READY_WAIT_MS = 3_000;

/** 준비 상태를 잠시 기억한다. 연결 실패와 일시 장애는 준비 안 됨으로 판정하지 않고 마지막 상태를 사용한다 */
export function createReadyCache(status: () => Promise<Ok<{ ready: boolean }> | PollsFailure>, now: () => number = Date.now) {
  let ready = false;
  let at: number | null = null;
  const check = async (): Promise<boolean> => {
    if (at !== null && now() - at < (ready ? READY_TTL_MS : NOT_READY_TTL_MS)) return ready;
    const r = await status();
    if (r.ok) ready = r.ready;
    else if (r.error.code === 'TIMEOUT' || r.error.code === 'NETWORK_ERROR' || r.error.code === 'SERVICE_UNAVAILABLE') return ready;
    else ready = false;
    at = now();
    return ready;
  };
  return {
    last: () => ready,
    check,
    /** 확인을 기다린다. 늦어지면 마지막 상태 */
    soon: (ms: number = READY_WAIT_MS): Promise<boolean> =>
      new Promise((done) => {
        const timer = setTimeout(() => done(ready), ms);
        void check().catch(() => ready).then((v) => {
          clearTimeout(timer);
          done(v);
        });
      }),
  };
}

/** 앱 실행 중 마지막으로 확인한 준비 상태. 홈에 돌아올 때 카드가 깜빡이지 않게 한다 */
export const pollsReady = createReadyCache(() => pollsClient.status());

/** 다시 보내도 투표를 하나만 만들게 하는 요청 id. 추측을 막는 값이 아니므로 Math.random 으로 만든다 */
export function newRequestId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    return (ch === 'x' ? r : (r & 3) | 8).toString(16);
  });
}

// ---- 홈 → 추천 화면 문장 넘기기 ----
// 외부 딥링크가 확인 없이 Claude를 호출하지 못하도록 주소 파라미터로 넘기지 않는다
const HANDOFF_TTL_MS = 5 * 60_000;
let handoff: { text: string; at: number } | null = null;

export function putHandoffPrompt(text: string, now: number = Date.now()): void {
  handoffPlaces = null;
  handoff = { text: text.trim().slice(0, PROMPT_MAX), at: now };
}

/** 홈에서 방금 넘긴 문장. 한 번 읽으면 비운다 */
export function takeHandoffPrompt(now: number = Date.now()): string | null {
  const h = handoff;
  handoff = null;
  return h && h.text !== '' && now - h.at < HANDOFF_TTL_MS ? h.text : null;
}

// ---- 둘 다 찜한 곳 → 추천 화면 ----
/** 주소 파라미터로 장소를 채우지 못하도록 앱 안에서만 id를 넘긴다. 내용은 추천 화면이 본인 장소에서 다시 읽는다 */
let handoffPlaces: { ids: string[]; kind: HandoffKind; friend: PlanFriend | null; at: number } | null = null;
/** overlap = 둘 다 찜한 곳, picked = 게시물이나 서랍에서 고른 내 장소 */
export type HandoffKind = 'overlap' | 'picked';
/** 친구 화면에서 시작했을 때의 그 친구 (연결 id) */
export interface PlanFriend {
  id: string;
  nickname: string;
}

export function putHandoffPlaces(ids: readonly string[], now: number = Date.now(), kind: HandoffKind = 'overlap', friend: PlanFriend | null = null): void {
  handoff = null;
  handoffPlaces = { ids: ids.slice(0, OPTIONS_MAX), kind, friend, at: now };
}

/** 방금 넘긴 장소 id. 한 번 읽으면 비운다 */
export function takeHandoff(now: number = Date.now()): { ids: string[]; kind: HandoffKind; friend: PlanFriend | null } {
  const h = handoffPlaces;
  handoffPlaces = null;
  return h && now - h.at < HANDOFF_TTL_MS ? { ids: h.ids, kind: h.kind, friend: h.friend } : { ids: [], kind: 'overlap', friend: null };
}
export const takeHandoffPlaces = (now?: number): string[] => takeHandoff(now).ids;

/** 추천 화면에서 넘겨받은 장소를 부르는 이름 */
export const handoffLabel = (kind: HandoffKind): string => (kind === 'overlap' ? '둘 다 찜한 곳' : '고른 곳');

export const PINNED_COLUMNS = 'id,place_name,address,category,lat,lng,naver_map_url,kakao_map_url,origin';

/** 본인 장소 행 → 후보 (장소 id별) */
function savedCandidates(rows: unknown): Map<string, Candidate> {
  const found = new Map<string, Candidate>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isObject(row)) continue;
    const q = encodeURIComponent(str(row.place_name) ?? '');
    const c = toCandidate({
      ...row, source: 'saved', place_id: row.id, manual: row.origin === 'user', reason: '같이 가려고 고른 곳이에요',
      naver_map_url: row.naver_map_url ?? `https://map.naver.com/p/search/${q}`, kakao_map_url: row.kakao_map_url ?? `https://map.kakao.com/link/search/${q}`,
    });
    if (c?.place_id) found.set(c.place_id, c);
  }
  return found;
}

/** 본인 장소 행 → 후보. 넘긴 순서를 지키고 지운 장소는 뺀다 */
export function pinnedCandidates(rows: unknown, ids: readonly string[]): Candidate[] {
  const found = savedCandidates(rows);
  const seen = new Set<string>();
  return ids.map((id) => found.get(id)).filter((c): c is Candidate => c !== undefined && !seen.has(samePlaceKey(c)) && Boolean(seen.add(samePlaceKey(c))));
}

export const savedIds = (p: Picks): string[] => [...p.picked, ...p.spares].map((c) => c.place_id).filter((v): v is string => v !== null);

/** 저장 장소 후보를 다시 읽은 내용으로 바꾸고 지워진 곳을 뺀다. gone은 후보에 있던 지워진 곳의 이름 */
export function syncSaved(p: Picks, rows: unknown): { picks: Picks; gone: string[] } {
  const found = savedCandidates(rows);
  const keep = (list: readonly Candidate[]) =>
    list.flatMap((c): Candidate[] => {
      if (c.place_id === null) return [c];
      const now = found.get(c.place_id);
      return now ? [{ ...now, reason: c.reason, ...(c.outside ? { outside: true as const } : {}) }] : [];
    });
  return {
    picks: { picked: keep(p.picked), spares: keep(p.spares) },
    gone: p.picked.filter((c) => c.place_id !== null && !found.has(c.place_id)).map((c) => c.place_name),
  };
}

/** 서버(create_poll)가 같은 후보로 거절하는 기준 */
const samePlaceKey = (c: Candidate): string => `${c.place_name.replace(/\s+/g, '').toLowerCase()}|${c.address ?? ''}`;

/** 넘겨받은 장소를 추천 결과 앞에 넣는다. 다섯 곳을 넘으면 예비로 보낸다 */
export function withPinned(pinned: readonly Candidate[], p: Picks): Picks {
  const ids = new Set(pinned.map((c) => c.place_id));
  const keys = new Set(pinned.map(samePlaceKey));
  const rest = (list: readonly Candidate[]) => list.filter((c) => !(c.place_id !== null && ids.has(c.place_id)) && !keys.has(samePlaceKey(c)));
  const all = [...pinned, ...rest(p.picked)];
  return { picked: all.slice(0, OPTIONS_MAX), spares: [...all.slice(OPTIONS_MAX), ...rest(p.spares)] };
}

// ---- 고르던 후보 ----
/** 뒤로 밀어 화면을 떠나도 쓰던 문장과 고르던 후보를 잃지 않게 앱이 켜져 있는 동안만 기억한다. 연결을 끊은 뒤 보이지 않도록 둘 다 찜한 곳이라는 표시는 넣지 않는다 */
export interface PollDraft {
  text: string;
  conditions: Conditions;
  /** 문장만 쓰고 아직 추천받지 않았으면 null */
  picks: Picks | null;
  area: string | null;
  region: SignedRegion | null;
  kakao: KakaoState;
  /** 같은 후보를 다시 보내도 투표가 하나만 생기게 하는 요청 id. 보낸 적이 없으면 null */
  requestId: string | null;
}
export const DRAFT_TTL_MS = 30 * 60_000;
let draft: { userId: string; value: PollDraft; at: number } | null = null;

export function keepPollDraft(userId: string, value: PollDraft, now: number = Date.now()): void {
  draft = { userId, value, at: now };
}

export function clearPollDraft(): void {
  draft = null;
}

/** 이 회원이 고르던 후보. 오래됐거나 다른 회원의 것이면 null */
export function readPollDraft(userId: string | null, now: number = Date.now()): PollDraft | null {
  return draft && draft.userId === userId && now - draft.at < DRAFT_TTL_MS ? draft.value : null;
}

// ---- 조건 칩 ----
/** 시·도가 달라도 이름이 같은 시·군·구. 칩에 시·도를 붙인다 */
const SHARED_NAMES: ReadonlySet<string> = new Set(['중구', '동구', '서구', '남구', '북구', '강서구', '고성군', '광주시']);

/** 지역 칩: 저장한 장소 주소의 시·군·구를 많은 순으로 (같으면 이름순) */
export function regionChoices(addresses: readonly (string | null | undefined)[], max = 6): string[] {
  const count = new Map<string, number>();
  for (const a of addresses) {
    const parts = (a ?? '').normalize('NFC').trim().split(/\s+/);
    const name = parts.slice(1, 3).filter((t) => t.length >= 2 && /[시군구]$/.test(t)).pop();
    if (!name) continue;
    const token = SHARED_NAMES.has(name) ? `${parts[0].replace(/(특별자치시|특별자치도|특별시|광역시|도)$/, '')} ${name}` : name;
    count.set(token, (count.get(token) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko')).slice(0, max).map(([t]) => t);
}

/** 날짜 칩: 코스와 같은 선택지 + 문장에서 찾은 날짜. suggest 면 날짜를 정하지 않았을 때 다가오는 토요일을 고를 수 있게 추가한다 */
export function dateChoices(selected: string | null, now: Date = new Date(), max: string | null = null, suggest = false): Array<{ value: string; label: string }> {
  // 서버와 같은 한국 날짜로 계산한다
  const kst = new Date(now.getTime() + 9 * 3600_000);
  const today = new Date(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  const base = courseDateOptions(today).map((o) => ({ value: o.value ?? '', label: o.label }));
  const saturday = suggest ? defaultPlanDate(now, max) : null;
  if (saturday !== null && !base.some((o) => o.value === saturday)) base.push({ value: saturday, label: '다음 토요일' });
  if (selected && !base.some((o) => o.value === selected)) base.push({ value: selected, label: formatCourseDate(selected, now) ?? selected });
  return max === null ? base : base.filter((o) => o.value <= max || o.value === selected);
}

// ---- 후보 다루기 ----
export interface Picks {
  picked: Candidate[];
  spares: Candidate[];
}

/** 뺀 후보는 예비 맨 뒤로 */
export function removePick(p: Picks, index: number): Picks {
  const c = p.picked[index];
  return c ? { picked: p.picked.filter((_, i) => i !== index), spares: [...p.spares, c] } : p;
}

/** 예비 맨 앞과 바꾸고 뺀 곳은 예비 맨 뒤로 보낸다. 예비가 없으면 그대로 */
export function swapPick(p: Picks, index: number): Picks {
  const [next, ...rest] = p.spares;
  const c = p.picked[index];
  return c && next ? { picked: p.picked.map((x, i) => (i === index ? next : x)), spares: [...rest, c] } : p;
}

export function addPick(p: Picks): Picks {
  const [next, ...rest] = p.spares;
  return next && p.picked.length < OPTIONS_MAX ? { picked: [...p.picked, next], spares: rest } : p;
}

/** 다시 해석한 조건을 합친다: 문장에 없는 값은 직접 고른 값을 유지한다 */
export function mergeConditions(prev: Conditions, next: Conditions): Conditions {
  return { region: next.region ?? prev.region, date: next.date ?? prev.date, kind: next.kind ?? prev.kind, keyword: next.keyword ?? prev.keyword };
}

export const manualNames = (cs: readonly Candidate[]): string[] => cs.filter((c) => c.manual).map((c) => c.place_name);

// ---- 결과 ----
/** 약속 날짜. 날짜를 저장할 수 없는 서버면 투표 날짜 */
export const planDateOf = (p: Pick<OwnerPoll, 'date' | 'planDate'>): string | null => (p.planDate !== undefined ? p.planDate : p.date);
/** 정한 뒤에는 처음 날짜가 든 투표 제목 대신 약속 제목을 보여 준다 */
export const pollTitle = (p: Pick<OwnerPoll, 'title' | 'decidedTitle'>): string => p.decidedTitle ?? p.title;

/** 화면에 보여 줄 이름. 정했으면 장소 이름, 코스를 붙였으면 첫 장소의 코스. 보내는 글에는 pollTitle 을 쓴다 */
export function planName(p: Pick<OwnerPoll, 'title' | 'decidedTitle' | 'options' | 'decided' | 'courseId' | 'cancelledAt' | 'cancelledPosition'>): string {
  const o = cancelledOption(p) ?? p.options.find((x) => x.position === p.decided);
  return o ? (p.courseId ? `${o.place_name} 코스` : o.place_name) : pollTitle(p);
}

type Cancelled = Pick<OwnerPoll, 'cancelledAt'>;
export const isCancelled = (p: Cancelled): boolean => Boolean(p.cancelledAt);
/** 취소할 때 정했던 곳 */
export const cancelledOption = (p: Pick<OwnerPoll, 'cancelledAt' | 'cancelledPosition' | 'options'>): PollOption | null => (isCancelled(p) ? p.options.find((o) => o.position === p.cancelledPosition) ?? null : null);
/** 약속을 취소할 수 있는지: 정했고 약속 날짜가 지나지 않았다. 신고로 숨긴 약속은 서버가 받지 않는다 */
export const canCancel = (p: Pick<OwnerPoll, 'decided' | 'hidden' | 'planTime' | 'planDate' | 'cancelledAt'>, now: Date = new Date()): boolean =>
  p.planTime !== undefined && p.decided !== null && !p.hidden && !isCancelled(p) && (!p.planDate || upcomingDate(p.planDate, now) !== null);
/** 시간, 바로 약속, 취소를 아는 서버인지. null = 확인하지 못함 */
export const knowsPlans = (polls: readonly OwnerPoll[]): boolean | null => (polls.length === 0 ? null : polls.some((p) => p.planTime !== undefined));

/** 링크가 열려 있는 기간 */
export const linkPeriod = (p?: Pick<OwnerPoll, 'planDate'>): string =>
  p && p.planDate === undefined ? '링크는 만든 지 14일이 지나면 열리지 않아요.' : '장소와 날짜를 정한 약속은 날짜 3일 뒤까지, 나머지는 만든 지 14일까지 링크가 열려요.';

/** 가장 많이 고른 후보들 (0표면 빈 배열) */
export function leaders(options: readonly PollOption[]): PollOption[] {
  const top = Math.max(0, ...options.map((o) => o.votes));
  return top === 0 ? [] : options.filter((o) => o.votes === top);
}

/** 투표 화면의 버튼. 주 버튼이 하나만 되게 한다. top = 맨 위에 둘 1위, tied = 동률 1위 */
export function pollActions(p: Pick<OwnerPoll, 'closed' | 'decided' | 'hidden' | 'voters' | 'options'> & Cancelled): { send: 'primary' | 'secondary' | null; decide: number | null; top: number | null; tied: number[] } {
  const first = p.decided === null && !isCancelled(p) ? leaders(p.options).map((o) => o.position) : [];
  const top = first.length === 1 ? first[0] : null;
  return { send: p.closed || p.hidden ? null : p.voters === 0 ? 'primary' : 'secondary', decide: top, top, tied: first.length > 1 ? first : [] };
}

export function pollStatus(p: Pick<OwnerPoll, 'closed' | 'decided' | 'hidden' | 'voters' | 'options'> & Cancelled): string {
  if (isCancelled(p)) return '취소한 약속이에요';
  if (p.hidden) return '신고를 받아 링크를 닫았어요';
  const decided = p.options.find((o) => o.position === p.decided);
  if (decided) return `여기로 정했어요: ${decided.place_name}`;
  const people = p.voters === 0 ? '아직 투표한 사람이 없어요' : `${p.voters}명이 투표했어요`;
  return p.closed ? `마감했어요 · ${people}` : people;
}

export function shareMessage(p: Pick<OwnerPoll, 'title' | 'shareUrl'>): string | null {
  return p.shareUrl ? `시들기 전에, 같이 가요 🌷\n\n${p.title}\n가고 싶은 곳을 모두 골라 주세요. 앱이나 로그인 없이 투표할 수 있어요.\n\n${p.shareUrl}` : null;
}

/** 결과 화면의 다음 할 일. 투표 알림이 없으므로 다시 볼 곳을 알려 준다 */
export function pollNextStep(p: Pick<OwnerPoll, 'closed' | 'decided' | 'hidden' | 'voters' | 'options'> & Cancelled): string | null {
  if (p.hidden || isCancelled(p)) return null;
  if (p.options.some((o) => o.position === p.decided)) return '친구에게 알리고 약속을 이어 가 보세요.';
  if (p.closed) return '아래에서 갈 곳을 정하면 친구들도 투표 링크에서 볼 수 있어요.';
  return p.voters === 0
    ? '투표 알림은 없으니 홈에서 다시 확인해 주세요.'
    : "다 모였으면 '여기로 정하기'를 눌러 주세요.";
}

/** 홈의 투표 줄. 장소 이름은 넣지 않는다 */
export function homePollLine(p: Pick<OwnerPoll, 'closed' | 'decided' | 'voters' | 'planDate' | 'planTime'>, now: Date = new Date()): string {
  const when = p.decided !== null && p.planDate ? whenLabel(p.planDate, p.planTime, now) : null;
  if (when) return `${when} 약속이에요. 이어서 확인해 보세요.`;
  if (p.decided !== null) return '갈 곳을 정했어요. 약속을 이어 가세요.';
  if (p.closed) return '투표가 끝났어요. 갈 곳을 정해 주세요.';
  return p.voters === 0 ? '아직 투표한 친구가 없어요.' : `${p.voters}명이 투표했어요.`;
}

/** 정한 곳을 친구에게 알리는 글. 투표 링크를 볼 수 없으면 지도 링크를 넣는다 */
export function decisionMessage(p: Pick<OwnerPoll, 'shareUrl' | 'hidden' | 'planDate' | 'planTime'>, o: Pick<PollOption, 'place_name' | 'kakao_map_url'>, date: string | null, now: Date = new Date()): string {
  const when = whenLabel(date, date !== null && date === p.planDate ? p.planTime : null, now);
  return ['시들기 전에, 같이 가요 🌷', '', '우리 여기로 가요.', o.place_name, ...(when ? [when] : []), '', p.hidden || p.shareUrl === null ? o.kakao_map_url : p.shareUrl].join('\n');
}

/** 보낸 뒤 바뀐 약속을 알리는 글. 앞의 날짜를 알면 함께 적는다 */
export function changedMessage(p: Pick<OwnerPoll, 'shareUrl' | 'hidden' | 'title' | 'decidedTitle'>, o: Pick<PollOption, 'place_name' | 'kakao_map_url'>, before: { date?: string | null; time?: string | null }, after: { date?: string | null; time?: string | null }, now: Date = new Date()): string {
  const when = changeLine(before, after, now) ?? whenLabel(after.date, after.time, now);
  return [`${pollTitle(p)}이 바뀌었어요.`, '', o.place_name, ...(when ? [when] : []), '', p.hidden || p.shareUrl === null ? o.kakao_map_url : p.shareUrl].join('\n');
}

/** 날짜 칩에 제안할 토요일(한국). 미리 고르지 않는다. 토요일 오후 6시가 지나면 고를 수 있을 때만 다음 토요일 */
export function defaultPlanDate(now: Date = new Date(), max: string | null = null): string {
  const kst = new Date(now.getTime() + 9 * 3600_000);
  const day = (n: number) => new Date(kst.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const saturday = (6 - kst.getUTCDay() + 7) % 7;
  const late = saturday === 0 && kst.getUTCHours() >= 18 && (max === null || day(7) <= max);
  return day(late ? 7 : saturday);
}

/** 약속 날짜로 쓸 값. 지난 날짜는 다시 고르게 한다 (한국 날짜) */
export function upcomingDate(date: string | null, now: Date = new Date()): string | null {
  const today = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  return date !== null && date >= today ? date : null;
}

const RECENT_MS = 7 * 86_400_000;

/** 아직 이어서 할 일이 있는 투표인지: 투표 중, 정하기 전, 약속 전(날짜가 없으면 만든 지 7일까지) */
export function pollInProgress(p: Pick<OwnerPoll, 'closed' | 'decided' | 'hidden' | 'date' | 'planDate' | 'createdAt' | 'options'> & Cancelled, now: Date = new Date()): boolean {
  if (p.hidden || isCancelled(p)) return false;
  if (!p.closed) return true;
  const date = planDateOf(p);
  if (date !== null) return upcomingDate(date, now) !== null;
  const t = p.createdAt === null ? NaN : Date.parse(p.createdAt);
  return Number.isFinite(t) && now.getTime() - t < RECENT_MS;
}

/** 정한 곳의 방문 시각을 읽을 places 열 */
export const VISIT_COLUMNS = 'id,visited_at';

/** 진행 중인 투표에서 정한 저장 장소의 id */
export function decidedPlaceIds(polls: readonly OwnerPoll[], now: Date = new Date()): string[] {
  const ids = polls.filter((p) => pollInProgress(p, now)).map((p) => p.options.find((o) => o.position === p.decided)?.place_id ?? null);
  return [...new Set(ids.filter((v): v is string => v !== null))];
}

/** 장소 id별 방문 시각 */
export function visitsOf(rows: unknown): Map<string, string> {
  return new Map(
    (Array.isArray(rows) ? rows : []).flatMap((r): Array<[string, string]> => {
      const id = isObject(r) ? str(r.id) : null;
      const at = isObject(r) ? str(r.visited_at) : null;
      return id && at ? [[id, at]] : [];
    }),
  );
}

/** 정한 곳에 다녀왔는지. 투표를 만들기 전에 다녀온 곳은 다시 가기로 한 것이라 아니다 */
export function pollDone(p: Pick<OwnerPoll, 'decided' | 'options' | 'createdAt'>, visits: ReadonlyMap<string, string>): boolean {
  const id = p.options.find((o) => o.position === p.decided)?.place_id ?? null;
  return id !== null && Date.parse(visits.get(id) ?? '') >= Date.parse(p.createdAt ?? '');
}

/** 홈에 보여 줄 투표: 이어서 할 일이 있는 가장 최근 것 */
export function homePoll(polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, now: Date = new Date()): OwnerPoll | null {
  return polls.find((p) => pollInProgress(p, now) && !pollDone(p, visits)) ?? null;
}

/** 장소를 지우거나 이름·주소를 고치기 전 확인 창에 붙일 말. 이 장소로 정한 약속이 없으면 null */
export function planEndsNote(polls: readonly OwnerPoll[], placeIds: readonly string[], now: Date = new Date()): string | null {
  const ends = polls.some((p) => pollInProgress(p, now) && p.options.some((o) => o.position === p.decided && o.place_id !== null && placeIds.includes(o.place_id)));
  return ends ? '이곳으로 정한 약속도 끝나고 받은 친구에게 취소된 약속으로 보여요.' : null;
}

/** 이 장소가 후보에 든 진행 중인 투표 (최근 것). 다른 곳으로 정해졌거나 다녀왔으면 아니다 */
export function pollOfPlace(polls: readonly OwnerPoll[], placeId: string, visits: ReadonlyMap<string, string>, now: Date = new Date()): OwnerPoll | null {
  return polls.find((p) => {
    const o = p.options.find((x) => x.place_id === placeId);
    return o !== undefined && pollInProgress(p, now) && !pollDone(p, visits) && (p.decided === null || p.decided === o.position);
  }) ?? null;
}

/** 코스로 만들지 않은 다가오는 약속. 코스 탭에 함께 보여 준다 */
export function loosePlans(polls: readonly OwnerPoll[], visits: ReadonlyMap<string, string>, courseRows: unknown, now: Date = new Date()): OwnerPoll[] {
  const day = (p: OwnerPoll) => planDateOf(p) ?? '9999';
  return polls
    .filter((p) => {
      const o = p.options.find((x) => x.position === p.decided);
      return o !== undefined && !p.courseId && pollInProgress(p, now) && !pollDone(p, visits) && courseOfPoll(courseRows, p, o, polls) === null;
    })
    .sort((a, b) => day(a).localeCompare(day(b)));
}

/** 이미 갈 약속이 있는 곳은 추천하지 않는다. keep 은 직접 고른 곳 */
export function withoutPlanned(p: Picks, polls: readonly OwnerPoll[], keep: readonly Candidate[] = [], now: Date = new Date()): Picks {
  const key = (x: { place_name: string; address: string | null }) => `${x.place_name.replace(/\s+/g, '').toLowerCase()}|${x.address ?? ''}`;
  const planned = polls.filter((x) => pollInProgress(x, now)).flatMap((x) => x.options.filter((o) => o.position === x.decided));
  const ids = new Set(planned.map((o) => o.place_id).filter((v) => v !== null));
  const keys = new Set(planned.map(key));
  const left = (list: readonly Candidate[]) => list.filter((c) => keep.some((k) => key(k) === key(c)) || !((c.place_id !== null && ids.has(c.place_id)) || keys.has(key(c))));
  const picked = left(p.picked);
  const spares = left(p.spares);
  const fill = Math.max(0, Math.min(p.picked.length, OPTIONS_MAX) - picked.length);
  return { picked: [...picked, ...spares.slice(0, fill)], spares: spares.slice(fill) };
}

/** 정해진 곳의 칸: 종류가 분명하면 그 칸(술집은 저녁), 아니면 투표에서 고른 종류 (서버 poll_stop_slot 과 같은 순서) */
function stopSlotOf(p: Pick<OwnerPoll, 'kind'>, category: string | null): CourseSlot {
  const own = classify(category ?? '');
  const kind = own === null || own === 'meal' ? p.kind : own;
  return kind === 'cafe' || kind === 'sight' ? kind : 'dinner';
}

/** 정해진 곳 → 코스 한 칸 (save_course 인자). 좌표가 없으면 null */
export function courseStopOf(p: Pick<OwnerPoll, 'kind'>, o: PollOption): CourseStop | null {
  if (o.lat === null || o.lng === null) return null;
  return {
    slot: stopSlotOf(p, o.category), source: o.place_id ? 'saved' : 'suggested', place_id: o.place_id, place_name: o.place_name, address: o.address, category: o.category,
    lat: o.lat, lng: o.lng, naver_map_url: o.naver_map_url, kakao_map_url: o.kakao_map_url, leg_distance_m: null,
  };
}

export const courseTitleOf = (p: Pick<OwnerPoll, 'region'>): string => `${p.region} 약속`;

/** 코스 행의 칸을 순서대로. 없으면 빈 배열 */
export function courseRowStops(row: unknown): Array<{ place_name: string; address: string | null; place_id: string | null }> {
  const raw = isObject(row) && Array.isArray(row.course_stops) ? row.course_stops.filter(isObject) : [];
  return [...raw]
    .sort((a, b) => (num(a.position) ?? 0) - (num(b.position) ?? 0))
    .flatMap((x) => {
      const place_name = str(x.place_name);
      return place_name ? [{ place_name, address: str(x.address), place_id: str(x.place_id) }] : [];
    });
}

/** 코스 행 → 이어서 보여 줄 값 */
export function toPollCourse(row: unknown): PollCourse | null {
  const id = isObject(row) ? str(row.id) : null;
  return id && isObject(row) ? { id, date: str(row.course_date), places: courseRowStops(row).map((x) => x.place_name), ...(str(row.status) && row.status !== 'planned' ? { fixed: true } : {}) } : null;
}

type RowStops = ReturnType<typeof courseRowStops>;

type CoursePoll = Pick<OwnerPoll, 'id' | 'courseId' | 'linkedCourseId' | 'region' | 'createdAt' | 'decided' | 'planDate' | 'date'>;
const idOf = (row: unknown): string | null => (isObject(row) ? str(row.id) : null);
const hasStop = (row: unknown, o: Pick<PollOption, 'place_name' | 'address'>): boolean => courseRowStops(row).some((x) => x.place_name === o.place_name && x.address === o.address);

/** 이 투표에서 만들었을 수 있는 코스 행인지. 링크에서 담은 코스는 다른 사람의 약속이라 이 투표에 붙일 수 없다 */
const fromPoll = (row: unknown, p: Pick<OwnerPoll, 'region' | 'createdAt'>): row is Obj =>
  isObject(row) && !str(row.received_token) && row.title === courseTitleOf(p) && Date.parse(str(row.created_at) ?? '') >= Date.parse(p.createdAt ?? '');

type Paired = Pick<OwnerPoll, 'id' | 'courseId' | 'linkedCourseId'>;
/** 다른 약속의 코스인지. 짝을 기록하지 않는 서버에서만 기기의 기억도 본다 */
const ownedByOther = (courseId: string | null, pollId: string, polls: readonly Paired[]): boolean =>
  courseId !== null && (polls.some((x) => x.id !== pollId && (x.courseId === courseId || x.linkedCourseId === courseId)) || (!polls.some((x) => x.linkedCourseId !== undefined) && (pollIdOfOwnCourse(courseId) ?? pollId) !== pollId));

/**
 * 이 약속의 코스. 짝을 기록하는 서버에서는 linkedCourseId 만 쓰고 null 이면 없다.
 * 짝을 기록하지 않는 서버에서는 붙인 코스(courseId)나 이 기기가 이 약속에서 저장한 코스만 믿는다. 코스 id를 모르는 서버(courseId === undefined)에서만 이름과 정한 곳으로 짐작하고 다른 약속의 것일 수 있으면 사용하지 않는다.
 * polls 는 내 약속 전체.
 */
export function courseOfPoll(rows: unknown, p: CoursePoll, o: Pick<PollOption, 'place_name' | 'address'>, polls: readonly OwnerPoll[] = []): PollCourse | null {
  const list: unknown[] = Array.isArray(rows) ? rows : [];
  if (p.linkedCourseId !== undefined) return p.linkedCourseId === null ? null : toPollCourse(list.find((r) => idOf(r) === p.linkedCourseId));
  if (p.courseId) return toPollCourse(list.find((r) => idOf(r) === p.courseId));
  const others = polls.filter((x) => x.id !== p.id);
  const own = ownCourseId(p.id);
  const row = list.find((r) => {
    if (ownedByOther(idOf(r), p.id, polls) || !hasStop(r, o)) return false;
    if (p.courseId === null || own !== null) return own !== null && idOf(r) === own;
    if (!fromPoll(r, p)) return false;
    const rivals = others.filter((x) => {
      const d = x.options.find((y) => y.position === x.decided);
      return x.courseId === undefined && d !== undefined && fromPoll(r, x) && hasStop(r, d);
    });
    const day = str(r.course_date);
    return rivals.length === 0 || (planDateOf(p) === day && rivals.every((x) => planDateOf(x) !== day));
  });
  return toPollCourse(row);
}

/** 새 코스를 붙이면 날짜를 비울 앞 코스 */
export function replacedCourses(p: Paired, courseId: string): string[] {
  const own = p.linkedCourseId !== undefined ? p.linkedCourseId : ownCourseId(p.id);
  return [...new Set([p.courseId, own])].filter((x): x is string => Boolean(x) && x !== courseId);
}

/** 이 코스를 쓰는 다른 약속이 있는지 */
export const usedByOther = (courseId: string, pollId: string, polls: readonly Paired[]): boolean => ownedByOther(courseId, pollId, polls);

/** 링크에 붙인 코스를 다시 짜서 저장만 한, 아직 보내지 않은 코스. 짝을 하나만 기록하는 서버도 모르므로 이 기기가 기억한다 */
export function unsentCourse(rows: unknown, p: CoursePoll, o: Pick<PollOption, 'place_name' | 'address'>, polls: readonly OwnerPoll[] = []): PollCourse | null {
  const list: unknown[] = Array.isArray(rows) ? rows : [];
  const own = ownCourseId(p.id);
  if (!p.courseId || own === null || own === p.courseId || ownedByOther(own, p.id, polls)) return null;
  const made = (id: string) => list.find((r) => idOf(r) === id);
  const row = made(own);
  const at = (r: unknown) => (isObject(r) ? Date.parse(str(r.created_at) ?? '') : NaN);
  return hasStop(row, o) && at(row) > at(made(p.courseId)) ? toPollCourse(row) : null;
}

/** 칸과 날짜가 모두 같은 코스. 응답을 잃은 저장을 다시 보내도 같은 코스가 두 개 생기지 않게 찾는다. 다른 약속의 코스는 사용하지 않는다 */
export function sameCourse(rows: unknown, p: Pick<OwnerPoll, 'id' | 'region' | 'createdAt'>, stops: readonly Pick<CourseStop, 'place_name' | 'address'>[], date: string | null, polls: readonly Paired[] = []): PollCourse | null {
  const list: unknown[] = Array.isArray(rows) ? rows : [];
  return toPollCourse(list.find((r) => {
    if (!fromPoll(r, p) || ownedByOther(idOf(r), p.id, polls) || str(r.course_date) !== date) return false;
    const found = courseRowStops(r);
    return found.length === stops.length && found.every((x, i) => x.place_name === stops[i].place_name && x.address === stops[i].address);
  }));
}

/** received_token 이 없는 서버에서도 읽을 수 있게 코스 열은 모두 읽는다 (본인 행만) */
export const POLL_COURSE_COLUMNS = '*,course_stops(position,place_id,place_name,address)';

/** 투표를 지운 뒤 친구에게 보내는 글 */
export function cancelMessage(p: Pick<OwnerPoll, 'title' | 'decidedTitle'>): string {
  return `${pollTitle(p)}\n\n이번 약속은 취소했어요. 다음에 다시 정해요.`;
}

/** 지우면 친구가 보던 것이 닫히는 투표인지 */
export const pollSeen = (p: Pick<OwnerPoll, 'decided' | 'voters' | 'hidden'>): boolean => !p.hidden && (p.decided !== null || p.voters > 0);

/** 코스를 친구에게 보내는 글. 장소 이름과 순서, 날짜, 투표 링크만 적는다 */
export function courseMessage(p: Pick<OwnerPoll, 'shareUrl' | 'planDate' | 'planTime'>, c: Pick<PollCourse, 'date' | 'places'>, now: Date = new Date()): string | null {
  if (p.shareUrl === null) return null;
  const when = whenLabel(c.date, c.date !== null && c.date === p.planDate ? p.planTime : null, now);
  return ['시들기 전에, 같이 가요 🌷', '', '우리 코스예요.', ...(c.places ?? []).map((n, i) => `${i + 1}. ${n}`), ...(when ? [when] : []), '', p.shareUrl].join('\n');
}

/** 코스 날짜의 상한. 여러 투표에 붙였으면 가장 이른 값이고 붙이지 않았거나 날짜를 모르는 서버면 null */
export function courseDateMax(polls: readonly OwnerPoll[], courseId: string): string | null {
  const days = polls.flatMap((p) => (p.courseId === courseId && p.planDateMax ? [p.planDateMax] : []));
  return days.length > 0 ? days.sort()[0] : null;
}

/** 이 코스를 만든 내 약속. 붙이지 않았거나 공유를 멈춘 것도 찾는다 */
export function planOfCourse(polls: readonly OwnerPoll[], c: { id: string; title: string; stops: ReadonlyArray<{ place_name: string; address: string | null }> }): OwnerPoll | null {
  const linked = pollOfCourse(polls, c.id);
  if (linked) return linked;
  return polls.find((p) => {
    if (p.linkedCourseId !== undefined) return p.linkedCourseId === c.id && !isCancelled(p);
    const o = p.options.find((x) => x.position === p.decided);
    if (o === undefined || isCancelled(p) || !c.stops.some((s) => s.place_name === o.place_name && s.address === o.address)) return false;
    const own = ownCourseId(p.id);
    if (p.courseId !== undefined || own !== null) return own === c.id;
    return courseTitleOf(p) === c.title && pollIdOfOwnCourse(c.id) === null;
  }) ?? null;
}

/** 이 코스를 보여 주는 내 투표 */
export function pollOfCourse(polls: readonly OwnerPoll[], courseId: string): OwnerPoll | null {
  return polls.find((p) => p.courseId === courseId) ?? null;
}
