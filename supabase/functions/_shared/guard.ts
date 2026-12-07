// analyze 보호: 결과 캐시 + 호출 제한. 순수 로직 + 주입된 저장소(AnalyzeStore)만 쓴다 (Deno/Node 공용).
// 실제 저장소 구현은 store.ts (PostgREST + service_role), 테이블은 supabase/migrations/.
import type { AnalyzeEventRow } from "./events.ts";
import type { PlatformInfo } from "./platform.ts";
import { CLAUDE_MODEL, MAX_PLACES } from "./claude.ts";
import { readStoredDeadline } from "./endsOn.ts";
import { httpsUrlOrNull, safeDetail } from "./types.ts";
import type { LocatedPlace, Platform } from "./types.ts";

// ---------------------------------------------------------------- 설정

/** 캐시 유효 기간. 캡션·장소는 거의 바뀌지 않는다. 썸네일(CDN 서명 URL)은 그 전에 만료될 수 있고 앱은 로드 실패 시 숨긴다 */
export const CACHE_TTL_SECONDS = 30 * 24 * 3600;

/**
 * 캐시 버전. 모델·프롬프트·장소 형식이 바뀌면 올린다 → 이전 항목은 읽지 않는다 (다음 분석 때 덮어씀).
 * 지도 링크와 deprecated result는 캐시에 넣지 않고 응답 때 다시 만든다.
 */
// v2: 카카오 좌표 보강 추가 (2026-12-02). v1 항목은 보강 전 결과라 읽지 않는다
// v3: 장소 마감일(ends_on·ends_reason) 추출 추가 (2026-12-02). v2 항목은 마감일을 찾지 않은 결과라 읽지 않는다
export const CACHE_VERSION = `v3:${CLAUDE_MODEL}`;

/** 호출 한도. 캐시 적중·잘못된 요청은 세지 않고, 외부 호출(캡션 수집 + Claude)을 하는 요청만 센다. 0 이하 = 제한 없음 */
export interface RateLimits {
  /** 로그인 회원당 1시간·하루 (IP와 관계없음) */
  userPerHour: number;
  userPerDay: number;
  /** 비로그인 전체 하루: 비로그인 호출이 서비스 전체 한도를 다 쓰지 못하게 */
  anonGlobalPerDay: number;
  /** 비로그인 IP당 1시간 (KST 정시 기준 고정 창) */
  ipPerHour: number;
  /** 비로그인 IP당 하루 (KST 자정 기준) */
  ipPerDay: number;
  /** 서비스 전체 하루 (회원 + 비로그인) — IP를 바꿔 가며 부르는 경우의 비용 상한 */
  globalPerDay: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  userPerHour: 20,
  userPerDay: 50,
  anonGlobalPerDay: 30,
  // 한 IP가 비로그인 전체(30)를 다 쓰지 못하게 하루 10, 1시간은 그 절반
  ipPerHour: 5,
  ipPerDay: 10,
  globalPerDay: 150,
};

/** 환경변수(ANALYZE_LIMIT_IP_HOUR / ANALYZE_LIMIT_IP_DAY / ANALYZE_LIMIT_GLOBAL_DAY)로 덮어쓰기. 숫자가 아니면 기본값. 회원·비로그인 전체 한도는 한도 탭에서만 바꾼다 */
export function rateLimitsFromEnv(get: (name: string) => string | undefined): RateLimits {
  const read = (name: string, fallback: number): number => {
    const raw = get(name)?.trim();
    if (!raw || !/^-?\d+$/.test(raw)) return fallback;
    return Number(raw);
  };
  return {
    ...DEFAULT_RATE_LIMITS,
    ipPerHour: read("ANALYZE_LIMIT_IP_HOUR", DEFAULT_RATE_LIMITS.ipPerHour),
    ipPerDay: read("ANALYZE_LIMIT_IP_DAY", DEFAULT_RATE_LIMITS.ipPerDay),
    globalPerDay: read("ANALYZE_LIMIT_GLOBAL_DAY", DEFAULT_RATE_LIMITS.globalPerDay),
  };
}

// ---------------------------------------------------------------- 저장소 인터페이스

/** 캐시에 넣는 성공 결과 (지도 링크 붙이기 전) */
export interface CachedAnalysis {
  caption: string;
  thumbnailUrl: string | null;
  places: LocatedPlace[];
}

export interface CacheEntry {
  /** naver_list 는 네이버 리스트 자동 차단 표시 행만 쓴다 (_shared/naverGuard.ts) */
  platform: Platform | "naver_list";
  version: string;
  payload: CachedAnalysis;
  expiresAt: Date;
}

export interface QuotaRequest {
  /** 창(window)이 들어간 카운터 키. 예: ip:<hash>:h:2026-12-01T10 */
  key: string;
  limit: number;
  /** 카운터 행 보관 기간(초). 창 길이보다 길게 */
  ttlSeconds: number;
}

export interface AnalyzeStore {
  /** 만료 전이고 version이 같은 항목의 payload (없으면 null). payload 형식 검증은 호출하는 쪽에서 한다 */
  getCachedAnalysis(key: string, version: string, now: Date): Promise<unknown | null>;
  putCachedAnalysis(key: string, entry: CacheEntry): Promise<void>;
  /**
   * 카운터들을 한 트랜잭션에서 1씩 올린다. 하나라도 한도에 닿으면 아무것도 올리지 않는다.
   * @returns 0 = 허용, n(1부터) = 한도에 걸린 requests[n-1]
   */
  consumeQuota(requests: QuotaRequest[]): Promise<number>;
  /** 요청 기록 한 행 추가 (_shared/events.ts). 없으면 기록하지 않는다 */
  insertEvent?(row: AnalyzeEventRow): Promise<void>;
  /** 운영 설정 행 (app_settings). 없으면 코드 기본값만 사용한다 (_shared/settings.ts) */
  readSettings?(): Promise<unknown>;
}

// ---------------------------------------------------------------- 캐시

/**
 * 게시물 단위 캐시 키. ID가 있으면 platform:id (YouTube shorts/watch, Instagram /p/·/reel/ 이 같은 키),
 * 단축·공유 링크(vm.tiktok.com, instagram.com/share/...)처럼 ID를 모르면 정규화 URL.
 */
export function cacheKey(info: PlatformInfo): string {
  return info.id ? `${info.platform}:${info.id}` : `${info.platform}:url:${info.url}`;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** DB에서 읽은 payload 검증. 형식이 어긋나면 null (= 캐시 미스로 처리) */
export function parseCachedAnalysis(raw: unknown): CachedAnalysis | null {
  if (!isObject(raw) || typeof raw.caption !== "string" || !Array.isArray(raw.places)) return null;
  if (raw.places.length > MAX_PLACES) return null;
  const places: LocatedPlace[] = [];
  for (const p of raw.places) {
    if (!isObject(p) || typeof p.place_name !== "string" || p.place_name.trim() === "") return null;
    const menu = Array.isArray(p.recommended_menu) ? p.recommended_menu.filter((m): m is string => typeof m === "string") : [];
    let lat = numOrNull(p.lat);
    let lng = numOrNull(p.lng);
    if (lat === null || lng === null) lat = lng = null;
    places.push({
      place_name: p.place_name,
      address: strOrNull(p.address),
      category: strOrNull(p.category),
      recommended_menu: menu,
      mood: strOrNull(p.mood),
      lat,
      lng,
      ...readStoredDeadline(p),
    });
  }
  return { caption: raw.caption, thumbnailUrl: httpsUrlOrNull(raw.thumbnailUrl), places };
}

type Log = (line: string) => void;

/** 캐시 조회. 저장소 오류는 로그만 남기고 미스로 처리 (분석은 계속) */
export async function readCache(store: AnalyzeStore, key: string, now: Date, log: Log): Promise<CachedAnalysis | null> {
  try {
    const raw = await store.getCachedAnalysis(key, CACHE_VERSION, now);
    if (raw === null || raw === undefined) return null;
    const parsed = parseCachedAnalysis(raw);
    if (!parsed) log(`[analyze] cache=invalid key=${key}`);
    return parsed;
  } catch (e) {
    log(`[analyze] cache=error op=read detail=${JSON.stringify(safeDetail(e))}`);
    return null;
  }
}

/** 성공 결과 저장. 실패해도 응답에는 영향 없음 (로그만) */
export async function writeCache(
  store: AnalyzeStore,
  key: string,
  platform: Platform,
  payload: CachedAnalysis,
  now: Date,
  log: Log,
): Promise<void> {
  try {
    await store.putCachedAnalysis(key, {
      platform,
      version: CACHE_VERSION,
      payload,
      expiresAt: new Date(now.getTime() + CACHE_TTL_SECONDS * 1000),
    });
  } catch (e) {
    log(`[analyze] cache=error op=write detail=${JSON.stringify(safeDetail(e))}`);
  }
}

// ---------------------------------------------------------------- Instagram 잠시 막기 (HikerAPI 402·429)

/**
 * HikerAPI가 호출을 거절하면 잠시 Instagram 새 분석을 바로 503으로 답한다. 거절될 호출에 호출 한도(서비스 전체 포함)를 쓰지 않아 YouTube·TikTok에 영향이 없다.
 * 인스턴스가 여러 개고 수명이 짧아 메모리 대신 analyze_cache 에 만료 시각이 있는 표시 행을 둔다 (게시물 키는 platform: 으로 시작해 겹치지 않는다).
 */
export const INSTAGRAM_BLOCK_KEY = "block:instagram";
const INSTAGRAM_BLOCK_VERSION = "block:v1";
/** 막혀 있는 동안의 Retry-After(초). 실제 남은 시간은 읽지 않는다 */
export const INSTAGRAM_BLOCK_RETRY_AFTER_SECONDS = 60;
export const INSTAGRAM_BLOCK_MESSAGE = "지금은 Instagram 게시물을 분석할 수 없어요. 게시물 문제는 아니니 나중에 다시 시도해 주세요.";

/** 저장소 오류면 막지 않는다 (fail-open) */
export async function isInstagramBlocked(store: AnalyzeStore, now: Date, log: Log): Promise<boolean> {
  try {
    return (await store.getCachedAnalysis(INSTAGRAM_BLOCK_KEY, INSTAGRAM_BLOCK_VERSION, now)) != null;
  } catch (e) {
    log(`[analyze] instagram_block=error op=read detail=${JSON.stringify(safeDetail(e))}`);
    return false;
  }
}

export async function blockInstagram(store: AnalyzeStore, seconds: number, now: Date, log: Log): Promise<void> {
  try {
    await store.putCachedAnalysis(INSTAGRAM_BLOCK_KEY, {
      platform: "instagram",
      version: INSTAGRAM_BLOCK_VERSION,
      payload: { caption: "", thumbnailUrl: null, places: [] },
      expiresAt: new Date(now.getTime() + seconds * 1000),
    });
    log(`[analyze] instagram_block=set seconds=${seconds}`);
  } catch (e) {
    log(`[analyze] instagram_block=error op=write detail=${JSON.stringify(safeDetail(e))}`);
  }
}

// ---------------------------------------------------------------- 호출 제한

/**
 * 클라이언트 IP. Supabase 앞단(Cloudflare)이 붙이는 cf-connecting-ip → x-real-ip → x-forwarded-for 첫 항목 순.
 * x-forwarded-for 첫 항목은 클라이언트가 위조할 수 있다 → 서비스 전체 일일 한도로 비용 상한을 따로 둔다.
 */
export function clientIp(req: Request): { ip: string | null; source: string } {
  const candidates: Array<[string, (v: string) => string | undefined]> = [
    ["cf-connecting-ip", (v) => v],
    ["x-real-ip", (v) => v],
    ["x-forwarded-for", (v) => v.split(",")[0]],
  ];
  for (const [name, pick] of candidates) {
    const raw = req.headers.get(name);
    const ip = raw ? pick(raw)?.trim() : undefined;
    if (ip) return { ip, source: name };
  }
  return { ip: null, source: "none" };
}

/** 같은 사용자로 볼 IP 묶음: IPv4는 주소 그대로, IPv6는 /64 (한 회선이 /64를 통째로 받는 경우가 많다) */
export function ipBucket(ip: string | null): string {
  if (!ip) return "unknown";
  let s = ip.trim().toLowerCase();
  const v4 = s.match(/^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/); // 1.2.3.4, 1.2.3.4:5678, ::ffff:1.2.3.4
  if (v4) return v4[1];
  const bracketed = s.match(/^\[([^\]]+)\]/); // [2001:db8::1]:443
  if (bracketed) s = bracketed[1];
  s = s.split("%")[0];
  if (!/^[0-9a-f:]+$/.test(s) || !s.includes(":")) return `raw:${s.slice(0, 64)}`;
  const [head, tail] = s.includes("::") ? s.split("::", 2) : [s, null];
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  const fill = tail === null ? [] : Array(Math.max(0, 8 - headParts.length - tailParts.length)).fill("0");
  const full = [...headParts, ...fill, ...tailParts];
  return `${full.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, "") || "0").join(":")}::/64`;
}

/**
 * IP 원문을 DB에 남기지 않도록 해시 (앞 32자 hex).
 * salt(ANALYZE_IP_SALT)가 있으면 HMAC-SHA256 — DB가 새도 IPv4 전수 대입으로 되돌릴 수 없다.
 * 없으면 SHA-256 (index.ts가 시작 로그에 경고).
 */
export async function hashBucket(bucket: string, salt?: string): Promise<string> {
  const enc = new TextEncoder();
  const data = enc.encode(`analyze-rate-limit:${bucket}`);
  let digest: ArrayBuffer;
  if (salt) {
    const key = await crypto.subtle.importKey("raw", enc.encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    digest = await crypto.subtle.sign("HMAC", key, data);
  } else {
    digest = await crypto.subtle.digest("SHA-256", data);
  }
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

const KST_OFFSET_MS = 9 * 3600 * 1000;

export type LimitKind = "user_hour" | "user_day" | "ip_hour" | "ip_day" | "anon_global_day" | "global_day";

export interface QuotaPlanItem extends QuotaRequest {
  kind: LimitKind;
  /** 다음 창이 열릴 때까지 남은 초 */
  retryAfterSeconds: number;
}

/** 호출 한도를 세는 주체: 검증된 로그인 회원 `user:<auth uid>` / 비로그인 `ip:<해시>` */
export interface QuotaSubject {
  kind: "user" | "ip";
  /** 카운터 키 접두사. 예: user:<uuid>, ip:<해시 32자> */
  id: string;
  /** 로그용: 어디서 얻었는지 (user / cf-connecting-ip / x-forwarded-for / none …) */
  source: string;
}

/** userId: 토큰 검증을 통과한 회원 id만 넘긴다 (서명하지 않은 payload의 sub를 넘기면 한도를 피할 수 있다) */
export async function rateLimitSubject(req: Request, salt?: string, userId: string | null = null): Promise<QuotaSubject> {
  if (userId) return { kind: "user", id: `user:${userId.toLowerCase()}`, source: "user" };
  const { ip, source } = clientIp(req);
  return { kind: "ip", id: `ip:${await hashBucket(ipBucket(ip), salt)}`, source };
}

/** KST 고정 창: 시간·날짜 id와 다음 창까지 남은 초. 다른 한도(places 검색 등)도 같은 창을 쓴다 */
export interface KstWindows {
  /** 2026-12-01T10 */
  hourId: string;
  /** 2026-12-01 */
  dayId: string;
  untilNextHour: number;
  untilNextDay: number;
}

export function kstWindows(now: Date): KstWindows {
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const iso = kst.toISOString();
  const secOfDay = kst.getUTCHours() * 3600 + kst.getUTCMinutes() * 60 + kst.getUTCSeconds();
  return {
    hourId: iso.slice(0, 13),
    dayId: iso.slice(0, 10),
    untilNextHour: 3600 - (secOfDay % 3600),
    untilNextDay: 86400 - secOfDay,
  };
}

/** 이번 요청이 올릴 카운터 목록 (KST 고정 창). 한도 0 이하는 뺀다 */
export function quotaPlan(subject: Pick<QuotaSubject, "kind" | "id">, limits: RateLimits, now: Date): QuotaPlanItem[] {
  const { hourId, dayId, untilNextHour, untilNextDay } = kstWindows(now);
  const plan: QuotaPlanItem[] = [
    // 전체 한도를 먼저: 이미 다 썼으면 개별 카운터를 올리지 않는다 (어차피 트랜잭션으로 함께 롤백되지만 의미상 순서)
    { kind: "global_day", key: `global:d:${dayId}`, limit: limits.globalPerDay, ttlSeconds: 2 * 86400, retryAfterSeconds: untilNextDay },
  ];
  if (subject.kind === "user") {
    plan.push(
      { kind: "user_day", key: `${subject.id}:d:${dayId}`, limit: limits.userPerDay, ttlSeconds: 2 * 86400, retryAfterSeconds: untilNextDay },
      { kind: "user_hour", key: `${subject.id}:h:${hourId}`, limit: limits.userPerHour, ttlSeconds: 2 * 3600, retryAfterSeconds: untilNextHour },
    );
  } else {
    plan.push(
      { kind: "anon_global_day", key: `anon-global:d:${dayId}`, limit: limits.anonGlobalPerDay, ttlSeconds: 2 * 86400, retryAfterSeconds: untilNextDay },
      { kind: "ip_day", key: `${subject.id}:d:${dayId}`, limit: limits.ipPerDay, ttlSeconds: 2 * 86400, retryAfterSeconds: untilNextDay },
      { kind: "ip_hour", key: `${subject.id}:h:${hourId}`, limit: limits.ipPerHour, ttlSeconds: 2 * 3600, retryAfterSeconds: untilNextHour },
    );
  }
  return plan.filter((p) => p.limit > 0);
}

export type QuotaResult =
  | { ok: true }
  | { ok: false; kind: LimitKind; message: string; retryAfterSeconds: number };

export function limitMessage(kind: LimitKind, retryAfterSeconds: number): string {
  switch (kind) {
    case "user_hour":
    case "ip_hour":
      return `요청이 너무 많아요. ${Math.max(1, Math.ceil(retryAfterSeconds / 60))}분 뒤에 다시 시도해 주세요`;
    case "anon_global_day":
      return "오늘 로그인 없이 쓸 수 있는 분석을 다 썼어요. 로그인하면 이어서 분석할 수 있어요";
    case "user_day":
    case "ip_day":
      return "오늘 분석 한도를 다 썼어요. 내일 다시 시도해 주세요";
    case "global_day":
      return "오늘 서비스 전체 분석 한도를 다 썼어요. 내일 다시 시도해 주세요";
  }
}

/**
 * 외부 호출 전에 한도를 1 쓴다. 주체 계산(getSubject)·저장소 오류면 허용(fail-open)하고 로그만 남긴다 —
 * DB 장애 때 서비스가 멈추지 않게. 비용 상한은 Claude 선불 크레딧·HikerAPI 크레딧이 최종 방어선.
 */
export async function consumeQuota(
  store: AnalyzeStore,
  getSubject: () => Promise<QuotaSubject>,
  limits: RateLimits,
  now: Date,
  log: Log,
): Promise<QuotaResult> {
  let source = "unknown";
  try {
    const subject = await getSubject();
    source = subject.source;
    const plan = quotaPlan(subject, limits, now);
    if (plan.length === 0) return { ok: true };
    const hit = await store.consumeQuota(plan.map(({ key, limit, ttlSeconds }) => ({ key, limit, ttlSeconds })));
    const item = hit > 0 ? plan[hit - 1] : undefined;
    if (!item) {
      log(`[analyze] quota=ok ip_source=${source}`);
      return { ok: true };
    }
    log(`[analyze] quota=exceeded limit=${item.kind} ip_source=${source}`);
    return { ok: false, kind: item.kind, message: limitMessage(item.kind, item.retryAfterSeconds), retryAfterSeconds: item.retryAfterSeconds };
  } catch (e) {
    log(`[analyze] quota=error ip_source=${source} detail=${JSON.stringify(safeDetail(e))}`);
    return { ok: true };
  }
}

// ---------------------------------------------------------------- 응답을 막지 않는 작업

/** 응답 뒤에 끝나도 되는 작업(캐시 쓰기 등)을 넘기는 함수 */
export type Background = (task: Promise<unknown>) => void;

/**
 * Supabase Edge Runtime이면 EdgeRuntime.waitUntil로 응답 뒤에도 끝까지 돌게 하고,
 * 없으면(로컬·Node) 기다리지 않는다. task는 스스로 예외를 잡아야 한다 (writeCache는 잡음) — 그래도 남는 예외는 로그.
 */
export function defaultBackground(log: Log): Background {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  return (task) => {
    const safe = task.catch((e) => log(`[analyze] background=error detail=${JSON.stringify(safeDetail(e))}`));
    if (typeof rt?.waitUntil === "function") rt.waitUntil(safe);
  };
}
