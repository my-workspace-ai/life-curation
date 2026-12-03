/**
 * 문장 추천과 투표 — `polls` 함수 클라이언트와 순수 로직 (Node 테스트용)
 * API 문서: docs/api-contract.md "문장 추천과 투표 — `polls` 함수", 설계: docs/product/prompt-poll.md
 */
import { parseRetryAfter } from './analyzeClient.ts';
import type { CourseSlot, CourseStop } from './course.ts';
import { courseDateOptions, formatCourseDate } from './course.ts';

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
  | 'CONFIG_MISSING' | 'SEARCH_FAILED' | 'SERVICE_UNAVAILABLE'
  // 앱 쪽에서만 생기는 실패
  | 'NOT_DEPLOYED' | 'TIMEOUT' | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

export interface PollsFailure {
  ok: false;
  error: { code: PollsErrorCode; message: string };
  retryAfterSeconds?: number;
}
type Ok<T> = { ok: true } & T;

const SERVER_CODES: ReadonlySet<string> = new Set([
  'BAD_REQUEST', 'AUTH_REQUIRED', 'FORBIDDEN', 'NOT_FOUND', 'CONFIRM_REQUIRED', 'LIMIT_EXCEEDED', 'CLOSED', 'RATE_LIMITED', 'CONFIG_MISSING', 'SEARCH_FAILED', 'SERVICE_UNAVAILABLE',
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
  return { ...base, place_id: saved ? base.place_id : null, source: saved ? 'saved' : 'suggested', reason: str(raw.reason) ?? '', manual: raw.manual === true, sig };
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
  };
}

/** create 요청 options: 저장 장소는 id만 (이름·주소는 서버가 DB에서 복사) */
export function optionsPayload(cs: readonly Candidate[]): Obj[] {
  return cs.map((c) => c.place_id !== null
    ? { place_id: c.place_id }
    : { place_name: c.place_name, address: c.address, category: c.category, lat: c.lat, lng: c.lng, sig: c.sig });
}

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
    reset(pollId: string, token: string | null) {
      return onePoll({ action: 'reset', pollId }, token);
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
  AUTH_REQUIRED: { title: '로그인이 필요해요', message: '내 장소 화면에서 카카오로 다시 로그인해 주세요.' },
  FORBIDDEN: { title: '쓸 수 없는 기능이에요', message: '앱을 업데이트한 뒤 다시 시도해 주세요.' },
  NOT_FOUND: { title: '찾을 수 없어요', message: '투표 기간이 지났거나 장소가 삭제됐을 수 있어요.' },
  CONFIRM_REQUIRED: { title: '공개해도 되는지 확인해 주세요', message: '직접 추가하거나 고친 장소가 들어 있어 후보를 다시 불러왔어요. 확인한 뒤 보내 주세요.' },
  LIMIT_EXCEEDED: { title: '투표를 더 만들 수 없어요', message: '하루에 10개, 모두 30개까지 만들 수 있어요. 내일 다시 만들거나 지난 투표를 지워 주세요.' },
  CLOSED: { title: '마감된 투표예요', message: '새 투표를 만들어 주세요.' },
  RATE_LIMITED: { title: '요청이 너무 많아요', message: '잠시 후 다시 시도해 주세요.' },
  CONFIG_MISSING: { title: '추천과 투표를 준비하고 있어요', message: '서버 설정이 끝나면 쓸 수 있어요.' },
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
  if (extra.ignored.length > 0) out.push(`'${extra.ignored.join(', ')}'은(는) 추천에 반영하지 않았어요.`);
  return out.length > 0 ? out.join(' ') : null;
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
let handoffPlaces: { ids: string[]; at: number } | null = null;

export function putHandoffPlaces(ids: readonly string[], now: number = Date.now()): void {
  handoff = null;
  handoffPlaces = { ids: ids.slice(0, OPTIONS_MAX), at: now };
}

/** 방금 넘긴 장소 id. 한 번 읽으면 비운다 */
export function takeHandoffPlaces(now: number = Date.now()): string[] {
  const h = handoffPlaces;
  handoffPlaces = null;
  return h && now - h.at < HANDOFF_TTL_MS ? h.ids : [];
}

export const PINNED_COLUMNS = 'id,place_name,address,category,lat,lng,naver_map_url,kakao_map_url,origin';

/** 본인 장소 행 → 후보 (장소 id별) */
function savedCandidates(rows: unknown): Map<string, Candidate> {
  const found = new Map<string, Candidate>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isObject(row)) continue;
    const q = encodeURIComponent(str(row.place_name) ?? '');
    const c = toCandidate({
      ...row, source: 'saved', place_id: row.id, manual: row.origin !== 'ai', reason: '같이 가려고 고른 곳이에요',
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
      return now ? [{ ...now, reason: c.reason }] : [];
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

/** 날짜 칩: 코스와 같은 선택지 + 문장에서 찾은 날짜 */
export function dateChoices(selected: string | null, now: Date = new Date()): Array<{ value: string; label: string }> {
  // 서버와 같은 한국 날짜로 계산한다
  const kst = new Date(now.getTime() + 9 * 3600_000);
  const today = new Date(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  const base = courseDateOptions(today).map((o) => ({ value: o.value ?? '', label: o.label }));
  if (selected && !base.some((o) => o.value === selected)) base.push({ value: selected, label: formatCourseDate(selected, now) ?? selected });
  return base;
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
/** 가장 많이 고른 후보들 (0표면 빈 배열) */
export function leaders(options: readonly PollOption[]): PollOption[] {
  const top = Math.max(0, ...options.map((o) => o.votes));
  return top === 0 ? [] : options.filter((o) => o.votes === top);
}

export function pollStatus(p: Pick<OwnerPoll, 'closed' | 'decided' | 'hidden' | 'voters' | 'options'>): string {
  if (p.hidden) return '신고를 받아 링크를 닫았어요';
  const decided = p.options.find((o) => o.position === p.decided);
  if (decided) return `${decided.place_name}(으)로 정했어요`;
  const people = p.voters === 0 ? '아직 투표한 사람이 없어요' : `${p.voters}명이 투표했어요`;
  return p.closed ? `마감했어요 · ${people}` : people;
}

export function shareMessage(p: Pick<OwnerPoll, 'title' | 'shareUrl'>): string | null {
  return p.shareUrl ? `시들기 전에, 같이 가요 🌷\n\n${p.title}\n가고 싶은 곳을 모두 골라 주세요. 앱이나 로그인 없이 투표할 수 있어요.\n\n${p.shareUrl}` : null;
}

/** 결과 화면의 다음 할 일. 투표 알림이 없으므로 다시 볼 곳을 알려 준다 */
export function pollNextStep(p: Pick<OwnerPoll, 'closed' | 'decided' | 'hidden' | 'voters' | 'options'>): string | null {
  if (p.hidden) return null;
  if (p.options.some((o) => o.position === p.decided)) return '친구에게 알리고 약속을 이어 가 보세요.';
  if (p.closed) return '아래에서 갈 곳을 정하면 친구들도 투표 링크에서 볼 수 있어요.';
  return p.voters === 0
    ? '친구가 투표하면 여기에 표가 모여요. 투표 알림은 없으니 홈에서 다시 확인해 주세요.'
    : "다 모였으면 갈 곳의 '여기로 정하기'를 눌러 주세요.";
}

/** 홈의 투표 줄. 장소 이름은 넣지 않는다 */
export function homePollLine(p: Pick<OwnerPoll, 'closed' | 'decided' | 'voters'>): string {
  if (p.decided !== null) return '갈 곳을 정했어요. 약속을 이어 가세요.';
  if (p.closed) return '투표가 끝났어요. 갈 곳을 정해 주세요.';
  return p.voters === 0 ? '아직 투표한 친구가 없어요.' : `${p.voters}명이 투표했어요.`;
}

/** 정한 곳을 친구에게 알리는 글. 투표 링크를 볼 수 없으면 지도 링크를 넣는다 */
export function decisionMessage(p: Pick<OwnerPoll, 'shareUrl' | 'hidden'>, o: Pick<PollOption, 'place_name' | 'kakao_map_url'>, date: string | null, now: Date = new Date()): string {
  const when = formatCourseDate(date, now);
  return ['시들기 전에, 같이 가요 🌷', '', '우리 여기로 가요.', o.place_name, ...(when ? [when] : []), '', p.hidden || p.shareUrl === null ? o.kakao_map_url : p.shareUrl].join('\n');
}

/** 약속 날짜로 쓸 값. 지난 날짜는 다시 고르게 한다 (한국 날짜) */
export function upcomingDate(date: string | null, now: Date = new Date()): string | null {
  const today = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  return date !== null && date >= today ? date : null;
}

const RECENT_MS = 7 * 86_400_000;

/** 아직 이어서 할 일이 있는 투표인지: 투표 중, 정하기 전, 약속 전(날짜가 없으면 만든 지 7일까지) */
export function pollInProgress(p: Pick<OwnerPoll, 'closed' | 'decided' | 'hidden' | 'date' | 'createdAt' | 'options'>, now: Date = new Date()): boolean {
  if (p.hidden) return false;
  if (!p.closed) return true;
  if (p.date !== null) return upcomingDate(p.date, now) !== null;
  const t = p.createdAt === null ? NaN : Date.parse(p.createdAt);
  return Number.isFinite(t) && now.getTime() - t < RECENT_MS;
}

/** 이 장소가 후보에 든 진행 중인 투표 (최근 것). 다른 곳으로 정해졌으면 아니다 */
export function pollOfPlace(polls: readonly OwnerPoll[], placeId: string, now: Date = new Date()): OwnerPoll | null {
  return polls.find((p) => {
    const o = p.options.find((x) => x.place_id === placeId);
    return o !== undefined && pollInProgress(p, now) && (p.decided === null || p.decided === o.position);
  }) ?? null;
}

const CAFE = /카페|커피|디저트|베이커리|제과|찻집/;

/** 정해진 곳 → 코스 한 칸 (save_course 인자). 좌표가 없으면 null */
export function courseStopOf(p: Pick<OwnerPoll, 'kind'>, o: PollOption): CourseStop | null {
  if (o.lat === null || o.lng === null) return null;
  const slot: CourseSlot = p.kind === 'cafe' || (p.kind === null && CAFE.test(o.category ?? '')) ? 'cafe' : p.kind === 'sight' ? 'sight' : 'dinner';
  return {
    slot, source: o.place_id ? 'saved' : 'suggested', place_id: o.place_id, place_name: o.place_name, address: o.address, category: o.category,
    lat: o.lat, lng: o.lng, naver_map_url: o.naver_map_url, kakao_map_url: o.kakao_map_url, leg_distance_m: null,
  };
}

const courseTitleOf = (p: Pick<OwnerPoll, 'region'>): string => `${p.region} 약속`;

/** 이 투표에서 이미 만든 코스. 화면을 다시 열어도 코스를 하나 더 만들지 않게 찾는다 */
export function courseOfPoll(rows: unknown, p: Pick<OwnerPoll, 'region' | 'createdAt'>, o: PollOption): { id: string; date: string | null } | null {
  const since = p.createdAt === null ? NaN : Date.parse(p.createdAt);
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isObject(row)) continue;
    const id = str(row.id);
    const at = Date.parse(str(row.created_at) ?? '');
    const stops = Array.isArray(row.course_stops) ? row.course_stops.filter(isObject) : [];
    const same = stops.length === 1 && stops[0].place_name === o.place_name && str(stops[0].address) === o.address;
    if (id && row.title === courseTitleOf(p) && at >= since && same) return { id, date: str(row.course_date) };
  }
  return null;
}

export const POLL_COURSE_COLUMNS = 'id,title,course_date,created_at,course_stops(place_name,address)';

export function courseArgsOf(p: Pick<OwnerPoll, 'kind' | 'region' | 'date'>, o: PollOption): Record<string, unknown> | null {
  const stop = courseStopOf(p, o);
  return stop && { p_title: courseTitleOf(p), p_region_label: p.region, p_course_date: p.date, p_transport: 'walk', p_party_size: null, p_stops: [stop] };
}
