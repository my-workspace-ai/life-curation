// 네이버 지도 리스트 가져오기 보호: 관리자 스위치(app_settings naver_list.enabled)와 자동 차단(block:naver_list).
// 설계 docs/product/naver-list-import.md 9절. Instagram 일시 차단(_shared/guard.ts block:instagram)과 같이 analyze_cache 에 만료 시각이 있는 표시 행을 둔다
// (마이그레이션 20261207010000_naver_list_guard.sql 이 platform 'naver_list' 를 허용한다).
// 실패 횟수는 analyze_rate_limits 카운터(analyze_consume_quota)로 센다. 한 회원은 10분 창에서 한 번만 센다. 저장소 오류는 모두 fail-open (막지 않고 로그만).
import type { AnalyzeStore } from "./guard.ts";
import { naverListEnabled, readSettings } from "./settings.ts";
import type { SettingsSource } from "./settings.ts";
import { safeDetail } from "./types.ts";

export const NAVER_BLOCK_KEY = "block:naver_list";
const NAVER_BLOCK_VERSION = "block:v1";
/** 자동 차단 시간 */
export const NAVER_BLOCK_SECONDS = 6 * 3600;
/** 이 시간 창(고정 창, epoch 기준) 안에서 */
export const NAVER_FAIL_WINDOW_SECONDS = 10 * 60;
/** 같은 창에서 네이버 장애·형식 변경을 겪은 서로 다른 회원이 이만큼이면 차단한다 */
export const NAVER_FAIL_THRESHOLD = 3;
export const NAVER_FAIL_PREFIX = "naver-list:fail:";
/** 사용자에게 보이는 문구 (계약 NAVER_LIST_UNAVAILABLE) */
export const NAVER_UNAVAILABLE_MESSAGE = "지금은 네이버 리스트를 가져올 수 없어요. 잠시 뒤 다시 해 주세요.";
/** 상태 액션의 차단 여부 메모리 캐시 (인스턴스마다). 로그인 없이 부를 수 있어 DB 읽기를 줄인다 */
export const NAVER_STATUS_CACHE_MS = 30_000;

type Log = (line: string) => void;

/** 차단 이유 (로그·표시 행 caption용, 사용자에게 보이지 않는다) */
export type NaverBlockReason = "failures" | "probe";

/** 표시 행이 있고 만료 전이면 true. 저장소가 없거나 오류면 false (fail-open) */
export async function isNaverListBlocked(store: AnalyzeStore | null | undefined, now: Date, log: Log): Promise<boolean> {
  if (!store) return false;
  try {
    const blocked = (await store.getCachedAnalysis(NAVER_BLOCK_KEY, NAVER_BLOCK_VERSION, now)) != null;
    statusCache.set(store, { at: now.getTime(), blocked });
    return blocked;
  } catch (e) {
    log(`[naver-guard] block=error op=read detail=${JSON.stringify(safeDetail(e))}`);
    return false;
  }
}

async function putBlock(store: AnalyzeStore, expiresAt: Date, reason: string): Promise<void> {
  await store.putCachedAnalysis(NAVER_BLOCK_KEY, {
    platform: "naver_list",
    version: NAVER_BLOCK_VERSION,
    payload: { caption: reason, thumbnailUrl: null, places: [] },
    expiresAt,
  });
}

export async function blockNaverList(store: AnalyzeStore | null | undefined, reason: NaverBlockReason, now: Date, log: Log, seconds = NAVER_BLOCK_SECONDS): Promise<boolean> {
  if (!store) {
    log(`[naver-guard] block=off reason=${reason} (저장소 없음)`);
    return false;
  }
  try {
    await putBlock(store, new Date(now.getTime() + seconds * 1000), reason);
    statusCache.set(store, { at: now.getTime(), blocked: true });
    log(`[naver-guard] block=set reason=${reason} seconds=${seconds}`);
    return true;
  } catch (e) {
    log(`[naver-guard] block=error op=write detail=${JSON.stringify(safeDetail(e))}`);
    return false;
  }
}

/** 자동 차단 풀기: 표시 행의 만료 시각을 지금으로 바꾼다 (읽기는 expires_at > now 만 본다). 관리자 스위치는 건드리지 않는다 */
export async function unblockNaverList(store: AnalyzeStore | null | undefined, now: Date, log: Log): Promise<boolean> {
  if (!store) return false;
  try {
    await putBlock(store, now, "cleared");
    statusCache.set(store, { at: now.getTime(), blocked: false });
    log("[naver-guard] block=cleared");
    return true;
  } catch (e) {
    log(`[naver-guard] block=error op=clear detail=${JSON.stringify(safeDetail(e))}`);
    return false;
  }
}

/** 실패 카운터 키 (10분 고정 창) */
export function naverFailKey(now: Date): string {
  return `${NAVER_FAIL_PREFIX}${naverFailWindow(now)}`;
}

/** 회원별 실패 표시 키 (같은 창에서 한 회원은 한 번만 센다). 전역 카운터 접두사(naver-list:fail:)와 겹치지 않는다 */
export const NAVER_FAIL_USER_PREFIX = "naver-list:fail-user:";
export function naverFailUserKey(userId: string, now: Date): string {
  return `${NAVER_FAIL_USER_PREFIX}${userId}:${naverFailWindow(now)}`;
}

function naverFailWindow(now: Date): number {
  return Math.floor(now.getTime() / 1000 / NAVER_FAIL_WINDOW_SECONDS);
}

/**
 * 네이버 장애·형식 변경 1회 기록. 한 회원은 같은 창에서 한 번만 센다 (한 회원의 재시도가 전원을 막지 않게).
 * 같은 창에서 서로 다른 회원 NAVER_FAIL_THRESHOLD명째면 자동 차단을 건다.
 * 회원 표시(한도 1)와 전역 카운터(한도 기준 - 1)를 한 번에 소비한다 (전부 아니면 전무):
 * 0 = 처음 실패한 회원이라 전역 +1, 1 = 이 회원은 이미 셌다, 2 = 기준 번째 회원이라 차단.
 * @returns 이번 기록으로 차단을 걸었으면 true
 */
export async function noteNaverOutage(store: AnalyzeStore | null | undefined, now: Date, log: Log, userId: string): Promise<boolean> {
  if (!store) return false;
  const ttlSeconds = 2 * NAVER_FAIL_WINDOW_SECONDS;
  let hit: number;
  try {
    hit = await store.consumeQuota([
      { key: naverFailUserKey(userId, now), limit: 1, ttlSeconds },
      { key: naverFailKey(now), limit: NAVER_FAIL_THRESHOLD - 1, ttlSeconds },
    ]);
  } catch (e) {
    log(`[naver-guard] fail_count=error detail=${JSON.stringify(safeDetail(e))}`);
    return false;
  }
  if (hit === 0) {
    log("[naver-guard] fail_count=+1");
    return false;
  }
  if (hit === 1) {
    log("[naver-guard] fail_count=dup");
    return false;
  }
  return await blockNaverList(store, "failures", now, log);
}

export type NaverAvailability = { enabled: true } | { enabled: false; reason: "off" | "blocked" };

/**
 * 스위치가 켜져 있고 자동 차단이 없을 때만 enabled. 설정을 못 읽으면 켜짐, 차단을 못 읽으면 차단 없음으로 본다.
 * cached면 이 인스턴스가 NAVER_STATUS_CACHE_MS 안에 읽거나 쓴 차단 값을 다시 쓴다 (상태 액션용).
 */
export async function naverAvailability(
  deps: { store?: AnalyzeStore | null; settings?: SettingsSource | null },
  now: Date,
  log: Log,
  opts: { cached?: boolean } = {},
): Promise<NaverAvailability> {
  const v = await readSettings(deps.settings);
  if (!naverListEnabled(v)) return { enabled: false, reason: "off" };
  const store = deps.store ?? null;
  let blocked: boolean;
  const hit = store && opts.cached ? statusCache.get(store) : undefined;
  if (hit && now.getTime() - hit.at < NAVER_STATUS_CACHE_MS && now.getTime() >= hit.at) blocked = hit.blocked;
  else blocked = await isNaverListBlocked(store, now, log);
  return blocked ? { enabled: false, reason: "blocked" } : { enabled: true };
}

/** 저장소별 마지막 차단 값 (저장소 객체가 사라지면 함께 사라진다) */
const statusCache = new WeakMap<AnalyzeStore, { at: number; blocked: boolean }>();
