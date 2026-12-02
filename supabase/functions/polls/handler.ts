// polls 핸들러 본체 (문장 추천·투표). Deno 의존 없음 → Node에서 테스트 가능.
// API 문서: docs/api-contract.md "문장 추천과 투표 — polls 함수". 마이그레이션: 20261202200000_prompt_polls.sql
// 회원 액션은 사용자 토큰으로 RPC·PostgREST(RLS)를 호출한다. service_role은 공개 액션(view·vote·report)의 전용 RPC와 create_poll(서명을 확인한 값만 넣는다)을 호출할 때만 사용한다.
// 로그에는 추천 문장·지역·장소 이름·링크 토큰·브라우저 식별자를 남기지 않는다.
import { AUTH_TIMEOUT_MS, INVALID_TOKEN_CODES, isUuid, userTokenCandidate, verifyUser } from "../_shared/auth.ts";
import { tasteEventRow } from "../_shared/events.ts";
import { hashBucket, ipBucket, kstWindows } from "../_shared/guard.ts";
import type { AnalyzeStore } from "../_shared/guard.ts";
import type { JwksSource } from "../_shared/jwt.ts";
import { buildMapLinks } from "../_shared/maps.ts";
import { KIND_LABEL, PROMPT_MAX_CHARS, ignoredWords, isPollKind, mentionsDate, mentionsDateRange, normalizeInput, parseConditions, parsePrompt } from "../_shared/pollPrompt.ts";
import { areaLabel, buildCandidates, findCenter, findSuggestions, pickSaved, titleRegion, toSavedRow } from "../_shared/pollRecommend.ts";
import type { Candidate, SavedRow } from "../_shared/pollRecommend.ts";
import { authHeaders, normalizeSupabaseUrl } from "../_shared/supabase.ts";
import { charLength, errorName, redact, safeDetail, truncate } from "../_shared/types.ts";
import type { FetchLike } from "../_shared/types.ts";

export type PollsErrorCode =
  | "BAD_REQUEST" | "AUTH_REQUIRED" | "FORBIDDEN" | "NOT_FOUND" | "CONFIRM_REQUIRED" | "LIMIT_EXCEEDED" | "CLOSED"
  | "RATE_LIMITED" | "CONFIG_MISSING" | "SEARCH_FAILED" | "SERVICE_UNAVAILABLE";

export const POLLS_ERROR_STATUS: Record<PollsErrorCode, number> = {
  BAD_REQUEST: 400, AUTH_REQUIRED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFIRM_REQUIRED: 409, LIMIT_EXCEEDED: 409, CLOSED: 409,
  RATE_LIMITED: 429, CONFIG_MISSING: 500, SEARCH_FAILED: 502, SERVICE_UNAVAILABLE: 503,
};

export const RECOMMEND_LIMITS = { perHour: 20, perDay: 60 };
export const VIEW_PER_IP_HOUR = 240;
export const WRITE_PER_IP_HOUR = 60;
export const BODY_MAX_BYTES = 8 * 1024;
const RPC_TIMEOUT_MS = 8_000;
const SAVED_ROWS_MAX = 1000;
const SAVED_COLUMNS = "id,place_name,address,category,recommended_menu,lat,lng,created_at,visited_at,ends_on,origin";
const TOKEN_RE = /^[0-9a-f]{32}$/;

export interface ReadyCache {
  at: number;
  ready: boolean;
}
/** 준비됨은 길게, 안 됨은 짧게 기억하는 기간 */
const READY_TTL_MS = 5 * 60_000;
const NOT_READY_TTL_MS = 30_000;

export interface PollsDeps {
  fetch: FetchLike;
  supabaseUrl?: string | undefined;
  supabaseAnonKey?: string | undefined;
  /** 공개 액션의 전용 RPC와 create_poll을 호출할 때만 사용한다 */
  serviceRoleKey?: string | undefined;
  jwks?: JwksSource | null;
  kakaoRestApiKey?: string | undefined;
  anthropicApiKey?: string | undefined;
  /** 투표 페이지 주소 (예: https://life-curation-poll.example.workers.dev). 없으면 status가 ready: false이고 parse·recommend·create·공개 액션은 CONFIG_MISSING */
  webBaseUrl?: string | undefined;
  /** ANALYZE_IP_SALT. IP·브라우저 해시와 추천 후보 서명의 키. 없으면 webBaseUrl이 없을 때와 같다 */
  ipSalt?: string | undefined;
  store?: AnalyzeStore | null;
  /** DB 준비 확인 결과의 단기 캐시 (함수 인스턴스마다 하나) */
  readyCache?: ReadyCache;
  now?: () => Date;
  log?: (line: string) => void;
}

const HEADERS: Record<string, string> = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "retry-after",
  "Access-Control-Max-Age": "86400",
  "Cache-Control": "no-store",
  Vary: "Origin",
  "X-Robots-Tag": "noindex, nofollow",
};

class PollsFailure extends Error {
  code: PollsErrorCode;
  detail: string | undefined;
  headers: Record<string, string>;
  constructor(code: PollsErrorCode, message: string, detail?: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = "PollsFailure";
    this.code = code;
    this.detail = detail;
    this.headers = headers;
  }
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, "Content-Type": "application/json; charset=utf-8", ...extra } });

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const RETRY = "잠시 후 다시 시도해 주세요";

/** 투표 페이지 주소. https 이거나 로컬(http://localhost·127.0.0.1)만 */
export function normalizeWebBase(raw: string | undefined): string | null {
  const u = normalizeSupabaseUrl(raw);
  if (!u) return null;
  const p = new URL(u);
  return p.protocol === "https:" || p.hostname === "localhost" || p.hostname === "127.0.0.1" ? u : null;
}

/** 환경변수가 모두 있는지. 하나라도 없으면 마지막 단계에서 실패하므로 첫 단계에서 확인한다 */
const isConfigured = (d: PollsDeps): boolean => normalizeWebBase(d.webBaseUrl) !== null && !!d.serviceRoleKey && !!d.ipSalt;

const isLocalOrigin = (o: string) => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o);

/** 브라우저에서 호출할 수 있는 출처. 투표 페이지만 허용하고 투표 페이지가 로컬이면(개발) 다른 로컬 주소도 허용 */
function allowedOrigin(origin: string | null, webBaseUrl: string | undefined): string | null {
  const base = normalizeWebBase(webBaseUrl);
  if (!origin || !base) return null;
  const own = new URL(base).origin;
  return origin === own || (isLocalOrigin(own) && isLocalOrigin(origin)) ? origin : null;
}

/** 공개 액션의 IP: 앞단이 붙이는 cf-connecting-ip, 없으면 XFF 마지막 항목(앞 항목은 호출한 쪽이 위조할 수 있다) */
export function publicIp(req: Request): string | null {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  return cf || req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() || null;
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

/** "성수 맛집, 12월 5일 (토) 어디로 갈까요?" */
export function pollTitle(region: string, date: string | null, kind: string | null): string {
  const what = isPollKind(kind) ? ` ${KIND_LABEL[kind]}` : "";
  const m = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const when = m ? `, ${Number(m[2])}월 ${Number(m[3])}일 (${WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()]})` : "";
  return `${region}${what}${when} 어디로 갈까요?`;
}

// ---------------------------------------------------------------- 응답 모양 (필요한 값만 포함)

const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const positions = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : []);

function toOption(raw: unknown, owner: boolean): Obj | null {
  if (!isObject(raw) || typeof raw.position !== "number" || typeof raw.place_name !== "string") return null;
  const address = strOrNull(raw.address);
  const lat = numOrNull(raw.lat);
  const lng = numOrNull(raw.lng);
  return {
    position: raw.position, place_name: raw.place_name, address, category: strOrNull(raw.category), lat, lng,
    ...buildMapLinks(raw.place_name, address, lat, lng), votes: numOrNull(raw.votes),
    ...(owner ? { place_id: strOrNull(raw.place_id) } : {}),
  };
}

const toOptions = (raw: unknown, owner: boolean) => (Array.isArray(raw) ? raw : []).map((o) => toOption(o, owner)).filter((o): o is Obj => o !== null);

export function toPublicPoll(raw: unknown): Obj | null {
  if (!isObject(raw) || typeof raw.region !== "string") return null;
  const date = strOrNull(raw.date);
  return {
    title: pollTitle(raw.region, date, strOrNull(raw.kind)), date, closes_at: strOrNull(raw.closes_at), closed: raw.closed === true,
    decided: numOrNull(raw.decided), my_votes: positions(raw.my_votes), removed: numOrNull(raw.removed) ?? 0, voters: numOrNull(raw.voters), options: toOptions(raw.options, false),
  };
}

export function toOwnerPoll(raw: unknown, webBase: string | null): Obj | null {
  if (!isObject(raw) || typeof raw.region !== "string" || typeof raw.id !== "string" || typeof raw.token !== "string") return null;
  const date = strOrNull(raw.date);
  const kind = strOrNull(raw.kind);
  return {
    id: raw.id, title: pollTitle(raw.region, date, kind), share_url: webBase ? `${webBase}/p/${raw.token}` : null,
    region: raw.region, date, kind, created_at: strOrNull(raw.created_at), closes_at: strOrNull(raw.closes_at), purge_at: strOrNull(raw.purge_at),
    closed: raw.closed === true, decided: numOrNull(raw.decided), hidden: raw.hidden === true,
    can_reopen: raw.can_reopen === true, removed: numOrNull(raw.removed) ?? 0, voters: numOrNull(raw.voters) ?? 0,
    options: toOptions(raw.options, true),
  };
}

// ---------------------------------------------------------------- Supabase 호출

const TOKEN_ERRORS: ReadonlySet<string> = new Set([...INVALID_TOKEN_CODES, "PGRST301", "PGRST302", "PGRST303"]);
const RPC_CODES: readonly PollsErrorCode[] = ["NOT_FOUND", "BAD_REQUEST", "LIMIT_EXCEEDED", "CONFIRM_REQUIRED", "CLOSED", "AUTH_REQUIRED"];
const RPC_MESSAGES: Partial<Record<PollsErrorCode, string>> = {
  NOT_FOUND: "투표나 장소를 찾을 수 없어요. 기간이 지났거나 삭제됐을 수 있어요",
  BAD_REQUEST: "요청 형식이 올바르지 않습니다",
  LIMIT_EXCEEDED: "더 이상 받을 수 없어요. 인원이나 개수 한도에 닿았어요",
  CONFIRM_REQUIRED: "직접 추가한 장소가 있어요. 링크로 공개해도 되는지 확인해 주세요",
  CLOSED: "마감된 투표예요",
  AUTH_REQUIRED: "로그인이 필요합니다",
};

export function rpcErrorCode(status: number, text: string): PollsErrorCode {
  let b: Obj = {};
  try {
    const p = JSON.parse(text);
    if (isObject(p)) b = p;
  } catch { /* JSON이 아니면 상태만 확인한다 */ }
  const known = RPC_CODES.find((c) => b.message === c);
  if (known) return known;
  if ((status === 401 || status === 403) && [b.code, b.error_code].some((c) => typeof c === "string" && TOKEN_ERRORS.has(c))) return "AUTH_REQUIRED";
  // 길이·문자 check 제약, 형식 오류, 숫자 범위
  if (["23514", "23502", "22023", "22P02", "22003"].includes(String(b.code))) return "BAD_REQUEST";
  return "SERVICE_UNAVAILABLE";
}

interface Ctx {
  deps: PollsDeps;
  log: (l: string) => void;
  now: Date;
  url: string;
  secrets: Array<string | undefined>;
  body: Obj;
}

async function rest(ctx: Ctx, what: string, path: string, headers: Record<string, string>, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await ctx.deps.fetch(`${ctx.url}/rest/v1/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (e) {
    throw new PollsFailure("SERVICE_UNAVAILABLE", RETRY, `${what} 호출 실패 (${errorName(e)})`);
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    const code = rpcErrorCode(res.status, text);
    // 제약 위반 본문에는 행 내용(장소 이름 등)이 섞일 수 있어 오류 코드만 남긴다
    const pg = /"code"\s*:\s*"([A-Za-z0-9_]{1,20})"/.exec(text)?.[1] ?? "";
    throw new PollsFailure(code, RPC_MESSAGES[code] ?? RETRY, `${what} HTTP ${res.status} ${pg}`);
  }
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new PollsFailure("SERVICE_UNAVAILABLE", RETRY, `${what} 응답 JSON 파싱 실패`);
  }
}

/** 함수나 테이블이 없거나 권한이 없을 때의 코드. 일시 장애와 구분해 이 코드일 때만 준비 안 됨으로 판정한다 */
const DB_MISSING_RE = / (?:PGRST202|PGRST205|42883|42P01|42501)$/;

/** 환경변수와 DB(마이그레이션)가 모두 준비됐는지. DB가 답하지 않으면 SERVICE_UNAVAILABLE */
async function isReady(ctx: Ctx): Promise<boolean> {
  const { deps } = ctx;
  if (!isConfigured(deps)) return false;
  const cache = deps.readyCache;
  const now = ctx.now.getTime();
  if (cache && cache.at > 0 && now - cache.at < (cache.ready ? READY_TTL_MS : NOT_READY_TTL_MS)) return cache.ready;
  let ready: boolean;
  try {
    ready = (await rest(ctx, "polls_ready", "rpc/polls_ready", serviceHeaders(deps.serviceRoleKey as string), {})) === true;
  } catch (e) {
    if (!(e instanceof PollsFailure) || !DB_MISSING_RE.test(e.detail ?? "")) throw e;
    ready = false;
  }
  if (!ready) ctx.log("[polls] warn=DB 준비 안 됨");
  if (cache) Object.assign(cache, { at: now, ready });
  return ready;
}

/** 카운터를 1 사용한다. DB에 상한이 따로 있으므로 저장소가 없거나 오류면 통과시킨다 */
async function consume(ctx: Ctx, items: Array<{ key: string; limit: number; ttlSeconds: number; retryAfter: number }>): Promise<void> {
  if (!ctx.deps.store) return;
  let hit: number;
  try {
    hit = await ctx.deps.store.consumeQuota(items.map(({ key, limit, ttlSeconds }) => ({ key, limit, ttlSeconds })));
  } catch (e) {
    ctx.log(`[polls] quota=error detail=${JSON.stringify(safeDetail(e, ctx.secrets))}`);
    return;
  }
  const item = hit > 0 ? items[hit - 1] : undefined;
  if (!item) return;
  const wait = item.retryAfter > 3600 ? "내일" : `${Math.max(1, Math.ceil(item.retryAfter / 60))}분 뒤에`;
  throw new PollsFailure("RATE_LIMITED", `요청이 너무 많아요. ${wait} 다시 시도해 주세요`, undefined, { "Retry-After": String(item.retryAfter) });
}

// ---------------------------------------------------------------- 핸들러

export async function handlePolls(req: Request, deps: PollsDeps): Promise<Response> {
  const origin = allowedOrigin(req.headers.get("origin"), deps.webBaseUrl);
  const cors = (res: Response): Response => {
    if (origin) res.headers.set("Access-Control-Allow-Origin", origin);
    return res;
  };
  if (req.method === "OPTIONS") return cors(new Response(null, { status: 204, headers: HEADERS }));
  const log = deps.log ?? ((l: string) => console.log(l));
  const secrets = [deps.supabaseAnonKey, deps.serviceRoleKey, deps.kakaoRestApiKey, deps.anthropicApiKey, deps.ipSalt];
  try {
    return cors(await run(req, deps, log, secrets));
  } catch (e) {
    const f = e instanceof PollsFailure ? e : new PollsFailure("SERVICE_UNAVAILABLE", RETRY, errorName(e));
    log(`[polls] error=${f.code}${f.detail ? ` detail=${JSON.stringify(redact(f.detail, secrets))}` : ""}`);
    return cors(json({ ok: false, error: { code: f.code, message: f.message } }, POLLS_ERROR_STATUS[f.code], f.headers));
  }
}

const PUBLIC_ACTIONS = new Set(["view", "vote", "report"]);
const MEMBER_ACTIONS = new Set(["parse", "recommend", "create", "mine", "close", "reopen", "reset", "delete"]);

async function run(req: Request, deps: PollsDeps, log: (l: string) => void, secrets: Array<string | undefined>): Promise<Response> {
  if (req.method !== "POST") throw new PollsFailure("BAD_REQUEST", "POST만 지원합니다");
  const url = normalizeSupabaseUrl(deps.supabaseUrl);
  if (!url) throw new PollsFailure("CONFIG_MISSING", "서버 설정이 없습니다", "SUPABASE_URL 없음");
  if (Number(req.headers.get("content-length") ?? "0") > BODY_MAX_BYTES) throw new PollsFailure("BAD_REQUEST", "요청이 너무 큽니다");
  const text = await req.text();
  if (new TextEncoder().encode(text).length > BODY_MAX_BYTES) throw new PollsFailure("BAD_REQUEST", "요청이 너무 큽니다");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new PollsFailure("BAD_REQUEST", "요청 body가 올바른 JSON이 아닙니다");
  }
  if (!isObject(body)) throw new PollsFailure("BAD_REQUEST", "요청 body는 객체여야 합니다");
  const action = typeof body.action === "string" ? body.action : "";
  const ctx: Ctx = { deps, log, now: (deps.now ?? (() => new Date()))(), url, secrets, body };
  if (action === "status") return json({ ok: true, ready: await isReady(ctx) });
  if (PUBLIC_ACTIONS.has(action)) return await runPublic(ctx, action, req);
  if (!MEMBER_ACTIONS.has(action)) throw new PollsFailure("BAD_REQUEST", "알 수 없는 action입니다");

  const anonKey = deps.supabaseAnonKey;
  if (!anonKey) throw new PollsFailure("CONFIG_MISSING", "서버 설정이 없습니다", "SUPABASE_ANON_KEY 없음");
  const candidate = userTokenCandidate(req.headers.get("authorization"));
  if (!candidate) throw new PollsFailure("AUTH_REQUIRED", "로그인이 필요합니다");
  secrets.push(candidate.token);
  const v = await verifyUser(candidate, { supabaseUrl: url, anonKey, fetch: deps.fetch, timeoutMs: AUTH_TIMEOUT_MS, jwks: deps.jwks, nowMs: () => ctx.now.getTime() });
  if (v.status === "invalid") throw new PollsFailure("AUTH_REQUIRED", "로그인 세션이 만료되었거나 올바르지 않습니다", v.message);
  if (v.status === "unavailable") throw new PollsFailure("SERVICE_UNAVAILABLE", RETRY, v.message);
  // 익명 로그인 계정을 늘려 회원별 한도를 피하지 못하게 한다
  if (v.isAnonymous) throw new PollsFailure("AUTH_REQUIRED", "로그인이 필요합니다");
  // 비용이 드는 단계는 투표를 보낼 수 있을 때만 실행한다
  if ((action === "parse" || action === "recommend" || action === "create") && !(await isReady(ctx))) throw notReady();
  log(`[polls] action=${action} user=${v.userId}`);
  return await runMember(ctx, action, v.userId, authHeaders({ anonKey, token: candidate.token }));
}

const notReady = () => new PollsFailure("CONFIG_MISSING", "투표를 준비하고 있어요. 조금 뒤에 다시 시도해 주세요", "POLL_WEB_BASE_URL·ANALYZE_IP_SALT·SUPABASE_SERVICE_ROLE_KEY 또는 마이그레이션 없음");

// ---------------------------------------------------------------- 추천 후보·지역 서명
// 검색 결과 후보와 제목의 지역은 recommend가 서명한 값 그대로일 때만 투표에 넣는다 (자유 문구, 가짜 가게, 직접 추가한 장소의 공개 확인 우회 방지).
// 후보 서명에는 지역도 넣어 다른 지역에서 추천받은 후보를 섞지 못하게 한다. 저장 장소는 id만 받고 지역 서명을 확인한다.

const SIG_TTL_MS = 24 * 3600_000;
type Signable = Pick<Candidate, "place_name" | "address" | "category" | "lat" | "lng">;

const candidateScope = (userId: string, region: string, c: Signable) => `poll-candidate:v2:${userId}:${JSON.stringify([region, c.place_name, c.address, c.category, c.lat, c.lng])}`;
const regionScope = (userId: string, region: string) => `poll-region:v1:${userId}:${JSON.stringify(region)}`;

async function signature(salt: string, scope: string, now: Date): Promise<string> {
  const exp = Math.floor((now.getTime() + SIG_TTL_MS) / 1000);
  return `${exp}.${await hmacKey(salt, `${exp}:${scope}`)}`;
}

async function isSigned(salt: string, scope: string, sig: unknown, now: Date): Promise<boolean> {
  const m = typeof sig === "string" ? /^(\d{10})\.([0-9a-f]{32})$/.exec(sig) : null;
  if (!m || Number(m[1]) * 1000 < now.getTime()) return false;
  const want = await hmacKey(salt, `${m[1]}:${scope}`);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}

async function signCandidate(salt: string, userId: string, region: string, c: Candidate, now: Date): Promise<Candidate> {
  return c.source === "saved" ? c : { ...c, sig: await signature(salt, candidateScope(userId, region, c), now) };
}

async function verifiedOption(salt: string, userId: string, region: string, o: Obj, now: Date): Promise<Obj | null> {
  const c = { place_name: o.place_name, address: o.address ?? null, category: o.category ?? null, lat: o.lat, lng: o.lng };
  return (await isSigned(salt, candidateScope(userId, region, c as Signable), o.sig, now)) ? c : null;
}

async function verifiedRegion(salt: string, userId: string, raw: unknown, now: Date): Promise<string | null> {
  if (!isObject(raw) || typeof raw.label !== "string") return null;
  return (await isSigned(salt, regionScope(userId, raw.label), raw.sig, now)) ? raw.label : null;
}

function ownerResponse(ctx: Ctx, raw: unknown): Response {
  const poll = toOwnerPoll(raw, normalizeWebBase(ctx.deps.webBaseUrl));
  if (!poll) throw new PollsFailure("SERVICE_UNAVAILABLE", RETRY, "RPC 응답 모양이 다름");
  return json({ ok: true, poll });
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isUuid).slice(0, 5) : []);

function readConditions(ctx: Ctx) {
  const c = parseConditions(ctx.body.conditions, ctx.now);
  if (!c.ok) throw new PollsFailure("BAD_REQUEST", c.message);
  return c.conditions;
}

const STALE = "후보가 오래됐거나 바뀌었어요. 다시 추천받아 주세요";

async function runMember(ctx: Ctx, action: string, userId: string, headers: Record<string, string>): Promise<Response> {
  switch (action) {
    case "parse": {
      const raw = ctx.body.text;
      const text = typeof raw === "string" ? normalizeInput(raw) : "";
      if (text === "" || charLength(text) > PROMPT_MAX_CHARS) throw new PollsFailure("BAD_REQUEST", `문장은 1~${PROMPT_MAX_CHARS}자로 적어 주세요`);
      const started = Date.now();
      const r = await parsePrompt(userId, text, { apiKey: ctx.deps.anthropicApiKey, fetch: ctx.deps.fetch, store: ctx.deps.store, now: ctx.now });
      // 토큰 비용만 관리자 화면에 남긴다. outcome은 취향 문장과 같은 course_taste (요청 수에서는 제외하고 비용에만 포함)
      if (r.usage && ctx.deps.store?.insertEvent) {
        await ctx.deps.store.insertEvent(tasteEventRow(userId, r.usage, Date.now() - started))
          .catch((e: unknown) => ctx.log(`[polls] event=error detail=${JSON.stringify(safeDetail(e, ctx.secrets))}`));
      }
      ctx.log(`[polls] parse understood=${r.understood} reason=${r.reason ?? "-"}${r.detail ? ` detail=${JSON.stringify(truncate(r.detail, 120))}` : ""}`);
      return json({ ok: true, conditions: r.conditions, understood: r.understood, reason: r.reason, dateMissed: r.conditions.date === null && mentionsDate(text), dateRange: r.conditions.date !== null && mentionsDateRange(text), ignored: ignoredWords(text) });
    }
    case "recommend":
      return await recommend(ctx, userId, headers);
    case "create": {
      const { serviceRoleKey, ipSalt } = ctx.deps;
      if (!serviceRoleKey || !ipSalt) throw notReady();
      const requestId = ctx.body.requestId;
      if (!isUuid(requestId)) throw new PollsFailure("BAD_REQUEST", "requestId(uuid)가 필요합니다");
      // 제목에는 서명한 지역만 넣으므로 조건의 지역은 사용하지 않는다
      const c = readConditions(ctx);
      const opts = ctx.body.options;
      if (!Array.isArray(opts) || opts.length < 2 || opts.length > 5 || !opts.every(isObject)) throw new PollsFailure("BAD_REQUEST", "후보는 2~5곳이어야 합니다");
      const region = await verifiedRegion(ipSalt, userId, ctx.body.region, ctx.now);
      if (region === null) throw new PollsFailure("BAD_REQUEST", STALE);
      const p_options = await Promise.all(opts.map((o) => o.place_id != null ? Promise.resolve({ place_id: o.place_id }) : verifiedOption(ipSalt, userId, region, o, ctx.now)));
      if (p_options.includes(null)) throw new PollsFailure("BAD_REQUEST", STALE);
      const [raw] = await Promise.all([
        rest(ctx, "create_poll", "rpc/create_poll", serviceHeaders(serviceRoleKey), {
          p_user_id: userId, p_request_id: requestId, p_region: region, p_date: c.date, p_kind: c.kind, p_options, p_confirmed: ids(ctx.body.confirmedPlaceIds),
        }),
        purgeExpired(ctx),
      ]);
      return ownerResponse(ctx, raw);
    }
    case "mine": {
      const [raw] = await Promise.all([rest(ctx, "my_polls", "rpc/my_polls", headers, {}), purgeExpired(ctx)]);
      const base = normalizeWebBase(ctx.deps.webBaseUrl);
      return json({ ok: true, polls: (Array.isArray(raw) ? raw : []).map((p) => toOwnerPoll(p, base)).filter((p) => p !== null) });
    }
    default: {
      const id = ctx.body.pollId;
      if (!isUuid(id)) throw new PollsFailure("BAD_REQUEST", "pollId(uuid)가 필요합니다");
      if (action === "delete") {
        await rest(ctx, "delete_poll", "rpc/delete_poll", headers, { p_poll_id: id });
        return json({ ok: true });
      }
      if (action === "reopen" || action === "reset") {
        const rpc = action === "reopen" ? "reopen_poll" : "reset_poll_votes";
        return ownerResponse(ctx, await rest(ctx, rpc, `rpc/${rpc}`, headers, { p_poll_id: id }));
      }
      const pos = ctx.body.position ?? null;
      if (pos !== null && !(Number.isInteger(pos) && (pos as number) >= 0 && (pos as number) <= 4)) throw new PollsFailure("BAD_REQUEST", "position은 0~4 또는 null이어야 합니다");
      return ownerResponse(ctx, await rest(ctx, "close_poll", "rpc/close_poll", headers, { p_poll_id: id, p_position: pos }));
    }
  }
}

async function recommend(ctx: Ctx, userId: string, headers: Record<string, string>): Promise<Response> {
  const read = readConditions(ctx);
  if (read.region === null) throw new PollsFailure("BAD_REQUEST", "지역을 골라 주세요");
  const c = { ...read, region: read.region };
  const w = kstWindows(ctx.now);
  await consume(ctx, [
    { key: `poll-recommend:user:${userId}:d:${w.dayId}`, limit: RECOMMEND_LIMITS.perDay, ttlSeconds: 2 * 86400, retryAfter: w.untilNextDay },
    { key: `poll-recommend:user:${userId}:h:${w.hourId}`, limit: RECOMMEND_LIMITS.perHour, ttlSeconds: 2 * 3600, retryAfter: w.untilNextHour },
  ]);
  const apiKey = ctx.deps.kakaoRestApiKey;
  const params = new URLSearchParams({ select: SAVED_COLUMNS, user_id: `eq.${userId}`, order: "created_at.asc,id.asc", limit: String(SAVED_ROWS_MAX) });
  const [rawRows, located] = await Promise.all([
    rest(ctx, "places", `places?${params}`, headers),
    apiKey ? findCenter(c.region, { apiKey, fetch: ctx.deps.fetch }) : Promise.resolve({ center: null, failures: [] as string[] }),
  ]);
  if (!Array.isArray(rawRows)) throw new PollsFailure("SERVICE_UNAVAILABLE", RETRY, "places 응답이 배열이 아님");
  const all = rawRows.map((r) => ({ row: toSavedRow(r), visited: isObject(r) && typeof r.visited_at === "string" })).filter((x): x is { row: SavedRow; visited: boolean } => x.row !== null);
  // 같은 이름의 장소를 한 번이라도 다녀왔으면 가 보지 않은 곳으로 판정하지 않는다
  const visitedNames = new Set(all.filter((x) => x.visited).map((x) => x.row.place_name.replace(/\s+/g, "").toLowerCase()));
  const rows = all.filter((x) => !x.visited && !visitedNames.has(x.row.place_name.replace(/\s+/g, "").toLowerCase())).map((x) => x.row);
  const saved = pickSaved(rows, c, located.center, ctx.now);
  const found = apiKey && located.center
    ? await findSuggestions(c, located.center, { apiKey, fetch: ctx.deps.fetch })
    : { results: [], failures: [] as string[] };
  const failures = [...located.failures, ...found.failures];
  const kakao = !apiKey ? "off" : failures.length === 0 ? "ok" : located.center ? "partial" : "fail";
  const { candidates, spares } = buildCandidates(saved, found.results, c.region, ctx.now, all.map((x) => x.row.place_name));
  ctx.log(`[polls] recommend saved=${saved.length} candidates=${candidates.length} kakao=${kakao}${failures.length ? ` detail=${JSON.stringify(redact(failures.join(" / "), ctx.secrets))}` : ""}`);
  if (candidates.length === 0 && failures.length > 0) throw new PollsFailure("SEARCH_FAILED", "장소를 찾지 못했어요. 잠시 후 다시 시도해 주세요");
  const salt = ctx.deps.ipSalt as string; // isReady가 확인했다
  const label = titleRegion(c.region, located.center, saved);
  const region = { label, sig: await signature(salt, regionScope(userId, label), ctx.now) };
  const sign = (cs: Candidate[]) => Promise.all(cs.map((x) => signCandidate(salt, userId, label, x, ctx.now)));
  return json({ ok: true, candidates: await sign(candidates), spares: await sign(spares), kakao, area: areaLabel(c.region, located.center, saved), region });
}

// ---------------------------------------------------------------- 공개 액션

function serviceHeaders(key: string): Record<string, string> {
  // 새 sb_secret_ 키는 JWT가 아니므로 apikey 헤더만 보낸다
  return key.startsWith("sb_") ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` };
}

/** 삭제 시점이 지난 투표를 지운다. 지우기 전에도 열 수 없으므로 실패해도 응답에는 영향이 없다 */
async function purgeExpired(ctx: Ctx): Promise<void> {
  const key = ctx.deps.serviceRoleKey;
  if (!key) return;
  await rest(ctx, "purge_expired_polls", "rpc/purge_expired_polls", serviceHeaders(key), {}).catch((e: unknown) =>
    ctx.log(`[polls] purge=error detail=${JSON.stringify(safeDetail(e instanceof PollsFailure ? e.detail : errorName(e), ctx.secrets))}`));
}

async function hmacKey(salt: string, scope: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(scope)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

async function runPublic(ctx: Ctx, action: string, req: Request): Promise<Response> {
  const { deps, body } = ctx;
  // 다른 사이트가 방문자 브라우저로 투표·신고하지 못하게 한다 (브라우저가 아닌 호출은 Origin이 없다)
  const origin = req.headers.get("origin");
  if (origin !== null && allowedOrigin(origin, deps.webBaseUrl) === null) throw new PollsFailure("FORBIDDEN", "이 주소에서는 투표할 수 없어요");
  const serviceKey = deps.serviceRoleKey;
  if (!serviceKey) throw new PollsFailure("CONFIG_MISSING", "서버 설정이 없습니다", "SUPABASE_SERVICE_ROLE_KEY 없음");
  const token = body.token;
  if (typeof token !== "string" || !TOKEN_RE.test(token)) throw new PollsFailure("NOT_FOUND", RPC_MESSAGES.NOT_FOUND as string);
  if (!isUuid(body.voterId)) throw new PollsFailure("BAD_REQUEST", "voterId(uuid)가 필요합니다");
  const salt = deps.ipSalt;
  if (!salt || !isConfigured(deps)) throw new PollsFailure("CONFIG_MISSING", "서버 설정이 없습니다", "ANALYZE_IP_SALT 또는 POLL_WEB_BASE_URL 없음");

  const bucket = ipBucket(publicIp(req));
  const w = kstWindows(ctx.now);
  const write = action !== "view";
  await consume(ctx, [{
    key: `poll-${write ? "write" : "view"}:ip:${await hashBucket(bucket, salt)}:h:${w.hourId}`,
    limit: write ? WRITE_PER_IP_HOUR : VIEW_PER_IP_HOUR, ttlSeconds: 2 * 3600, retryAfter: w.untilNextHour,
  }]);

  // 링크마다 다른 값이므로 서로 다른 투표의 참여자가 같은 사람인지 대조할 수 없다
  const voterKey = await hmacKey(salt, `poll-voter:${token}:${(body.voterId as string).toLowerCase()}`);
  const headers = serviceHeaders(serviceKey);
  const publicResponse = (raw: unknown) => {
    const poll = toPublicPoll(raw);
    if (!poll) throw new PollsFailure("SERVICE_UNAVAILABLE", RETRY, "RPC 응답 모양이 다름");
    return json({ ok: true, poll });
  };
  if (action === "view") {
    // 조회가 404여도 만료된 투표를 지우도록 따로 호출한다
    const [viewed] = await Promise.allSettled([rest(ctx, "poll_public_view", "rpc/poll_public_view", headers, { p_token: token, p_voter_key: voterKey }), purgeExpired(ctx)]);
    if (viewed.status === "rejected") throw viewed.reason;
    return publicResponse(viewed.value);
  }
  const ipKey = await hmacKey(salt, `poll-ip:${token}:${bucket}`);
  if (action === "vote") {
    const p = body.positions;
    if (!Array.isArray(p) || p.length < 1 || p.length > 5 || !p.every((x) => Number.isInteger(x) && x >= 0 && x <= 4)) {
      throw new PollsFailure("BAD_REQUEST", "가고 싶은 곳을 하나 이상 골라 주세요");
    }
    return publicResponse(await rest(ctx, "poll_cast_vote", "rpc/poll_cast_vote", headers, { p_token: token, p_voter_key: voterKey, p_ip_key: ipKey, p_positions: p }));
  }
  const reason = body.reason;
  if (reason !== "privacy" && reason !== "spam" && reason !== "other") throw new PollsFailure("BAD_REQUEST", "신고 사유를 골라 주세요");
  const counted = await rest(ctx, "poll_report", "rpc/poll_report", headers, { p_token: token, p_voter_key: voterKey, p_ip_key: ipKey, p_reason: reason });
  ctx.log("[polls] reported");
  return json({ ok: true, counted: counted === true });
}

