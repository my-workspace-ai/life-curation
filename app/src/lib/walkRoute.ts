/**
 * 실제 도보 경로: 순수 로직 (Node 테스트용). 설계: docs/product/course-map.md 4절
 * 경로는 Apple MapKit 데이터라 메모리에만 둔다. 기기 저장소·서버에 저장하거나 Apple 지도 밖에 그리지 않는다
 * (Apple Developer Program License Agreement Attachment 6, 2.4·2.5).
 */
import { courseTotalLabel, formatMinutes, haversineMeters, isMappable, isSamePlace, legLabel, legTransport, MAX_WALK_MIN, walkMinutes, type CourseLeg, type LatLng, type MapStop } from './courseMap.ts';
import type { Transport } from './course.ts';
import { formatDistance, spokenDistance } from './distance.ts';

export interface WalkRoute {
  distanceM: number;
  minutes: number;
  coordinates: LatLng[];
}

/** 도보 경로를 부르지 않는 짧은 구간 (m). 바로 옆이라 선과 시간 차이가 없다 */
export const MIN_ROUTE_M = 30;
/** 앱 실행 중 보관하는 구간 수 */
export const ROUTE_CACHE_MAX = 60;
/** 한 구간을 기다리는 시간 (ms) */
export const ROUTE_TIMEOUT_MS = 8000;
/** 실패한 구간을 다시 부르기까지 (ms) */
export const ROUTE_RETRY_MS = 60_000;

const coordKey = (c: LatLng) => `${c.latitude.toFixed(5)},${c.longitude.toFixed(5)}`;
export const routeKey = (a: LatLng, b: LatLng): string => `${coordKey(a)}>${coordKey(b)}`;

export interface RouteRequest {
  /** 도착 칸 순서 (0부터) */
  to: number;
  key: string;
  from: LatLng;
  dest: LatLng;
}

/** 도보 경로를 부를 구간: 붙어 있는 두 칸에 좌표가 있고 걷는 구간일 때 (걷는 시간을 적지 않을 만큼 멀면 뺀다) */
export function routeRequests(stops: readonly MapStop[], transport: Transport): RouteRequest[] {
  const out: RouteRequest[] = [];
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1];
    const b = stops[i];
    if (!isMappable(a) || !isMappable(b)) continue;
    const from = { latitude: a.lat, longitude: a.lng };
    const dest = { latitude: b.lat, longitude: b.lng };
    const straight = haversineMeters(from, dest);
    if (straight < MIN_ROUTE_M || legTransport(straight, transport) !== 'walk' || (walkMinutes(straight) ?? 0) > MAX_WALK_MIN) continue;
    out.push({ to: i, key: routeKey(from, dest), from, dest });
  }
  return out;
}

function toLatLng(v: unknown): LatLng | null {
  if (typeof v !== 'object' || v === null) return null;
  const { latitude, longitude } = v as Record<string, unknown>;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  return isMappable({ lat: latitude, lng: longitude }) ? { latitude, longitude } : null;
}

/**
 * 네이티브 응답 → WalkRoute. 모양이 다르거나, 직선보다 뚜렷이 짧거나, 지나치게 멀면(엉뚱한 곳으로 이어진 경로) null.
 * 경로 양 끝은 길 위라 핀과 떨어질 수 있어 핀 좌표를 앞뒤에 이어 붙인다.
 */
export function toWalkRoute(raw: unknown, from: LatLng, dest: LatLng): WalkRoute | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { distanceM, seconds, coordinates } = raw as Record<string, unknown>;
  if (typeof distanceM !== 'number' || !Number.isFinite(distanceM) || distanceM <= 0) return null;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  const pts = coordinates.map(toLatLng);
  if (!pts.every((p): p is LatLng => p !== null)) return null;
  const straight = haversineMeters(from, dest);
  if (distanceM < straight * 0.5 || distanceM > straight * 5 + 1000) return null;
  return { distanceM: Math.round(distanceM), minutes: Math.max(1, Math.round(seconds / 60)), coordinates: [from, ...pts, dest] };
}

/** signal 이 취소되면 진행 중인 요청을 멈춘다 */
export type FetchRoute = (from: LatLng, dest: LatLng, signal: AbortSignal) => Promise<unknown>;

/** 네이티브 모듈이 Apple 호출 제한에 걸렸을 때 주는 오류 코드 (WalkingRouteModule.swift) */
const THROTTLED = 'ERR_THROTTLED';
const isThrottled = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: unknown }).code === THROTTLED;

/**
 * 구간 경로를 한 번에 하나씩 부른다. 같은 구간은 메모리에서 돌려주고, 실패한 구간은 잠시 뒤에만 다시 부른다.
 * 호출 제한에 걸리면 모든 구간을 같은 시간만큼 쉰다. 시간 초과나 화면 이탈이면 진행 중인 요청을 취소한다.
 * 실패는 던지지 않고 null (화면은 순서를 잇는 점선을 유지한다).
 */
export function createRouteLoader(fetchRoute: FetchRoute, now: () => number = Date.now, timeoutMs: number = ROUTE_TIMEOUT_MS) {
  const cache = new Map<string, WalkRoute>();
  const failedAt = new Map<string, number>();
  let throttledAt: number | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const run = async (r: RouteRequest, signal?: AbortSignal): Promise<WalkRoute | null> => {
    const hit = cache.get(r.key);
    if (hit) return hit;
    const waiting = (at: number | null | undefined) => typeof at === 'number' && now() - at < ROUTE_RETRY_MS;
    if (signal?.aborted || waiting(throttledAt) || waiting(failedAt.get(r.key))) return null;

    const call = new AbortController();
    let throttled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let leave: (() => void) | undefined;
    const stopped = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      leave = () => resolve(null);
      signal?.addEventListener('abort', leave);
    });
    const fetched = Promise.resolve()
      .then(() => fetchRoute(r.from, r.dest, call.signal))
      .then((raw) => toWalkRoute(raw, r.from, r.dest))
      .catch((e: unknown) => {
        throttled = isThrottled(e);
        return null;
      });
    const route = await Promise.race([fetched, stopped]);
    clearTimeout(timer);
    if (leave) signal?.removeEventListener('abort', leave);
    if (route === null) {
      call.abort();
      if (throttled) throttledAt = now();
      else if (!signal?.aborted) {
        failedAt.set(r.key, now());
        trim(failedAt);
      }
      return null;
    }
    failedAt.delete(r.key);
    cache.set(r.key, route);
    trim(cache);
    return route;
  };

  return {
    /** 이미 받아 둔 경로 */
    peek: (key: string): WalkRoute | null => cache.get(key) ?? null,
    load: (r: RouteRequest, signal?: AbortSignal): Promise<WalkRoute | null> => {
      const p = queue.then(() => run(r, signal));
      queue = p;
      return p;
    },
    /** 실패한 구간을 기다리지 않고 다시 부를 수 있게 한다 (당겨서 새로고침). 호출 제한으로 쉬는 시간은 지킨다 */
    retryFailed: (): void => failedAt.clear(),
  };
}

function trim(map: Map<string, unknown>): void {
  while (map.size > ROUTE_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

/** 받은 경로: 도착 칸 순서 → 경로 */
export type WalkRoutes = ReadonlyMap<number, WalkRoute>;
export const NO_ROUTES: WalkRoutes = new Map();

const pathLength = (c: readonly LatLng[]) => c.reduce((s, p, i) => (i === 0 ? 0 : s + haversineMeters(c[i - 1], p)), 0);

/** 경로 길이의 가운데 점과 그곳의 진행 방향 */
export function pathMiddle(coordinates: readonly LatLng[]): { mid: LatLng; bearingDeg: number } {
  const half = pathLength(coordinates) / 2;
  let walked = 0;
  for (let i = 1; i < coordinates.length; i++) {
    const a = coordinates[i - 1];
    const b = coordinates[i];
    const d = haversineMeters(a, b);
    if (d > 0 && walked + d >= half) {
      const t = (half - walked) / d;
      const dx = (b.longitude - a.longitude) * Math.cos((a.latitude * Math.PI) / 180);
      const dy = b.latitude - a.latitude;
      return {
        mid: { latitude: a.latitude + dy * t, longitude: a.longitude + (b.longitude - a.longitude) * t },
        bearingDeg: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360,
      };
    }
    walked += d;
  }
  return { mid: coordinates[0], bearingDeg: 0 };
}

export type DrawnLeg = CourseLeg & { /** 실제 도보 경로 (false = 순서를 잇는 점선) */ real: boolean };

/** 순서를 잇는 구간에 받은 경로를 입힌다. 좌표 없는 칸을 건너뛴 구간은 점선 그대로 */
export function applyRoutes(legs: readonly CourseLeg[], routes: WalkRoutes): DrawnLeg[] {
  return legs.map((leg) => {
    const route = leg.to === leg.from + 1 ? routes.get(leg.to) : undefined;
    if (!route) return { ...leg, real: false };
    return { ...leg, coordinates: route.coordinates, ...pathMiddle(route.coordinates), distanceM: route.distanceM, real: true };
  });
}

const walkTime = (r: WalkRoute) => (r.minutes > MAX_WALK_MIN ? null : `걸어서 ${formatMinutes(r.minutes)}`);

/** 칸 사이 안내. 경로가 있으면 "520m · 걸어서 8분", 없으면 직선 거리 어림 */
export function legText(stopIndex: number, straightM: number | null, transport: Transport, routes: WalkRoutes): string | null {
  const r = routes.get(stopIndex);
  return r ? [formatDistance(r.distanceM), walkTime(r)].filter(Boolean).join(' · ') : legLabel(straightM, transport);
}

/** 화면 낭독: "앞 장소에서 520미터, 걸어서 8분" (경로가 있을 때만, 없으면 null) */
export function legRouteAccessibilityLabel(stopIndex: number, routes: WalkRoutes): string | null {
  const r = routes.get(stopIndex);
  return r ? [`앞 장소에서 ${spokenDistance(r.distanceM)}`, walkTime(r)].filter(Boolean).join(', ') : null;
}

const isShortLeg = (m: number | null): m is number => typeof m === 'number' && m >= 0 && m < MIN_ROUTE_M;

/** 바로 옆이라 경로를 부르지 않는 구간 수 */
export const shortLegCount = (straightM: ReadonlyArray<number | null>): number => straightM.slice(1).filter(isShortLeg).length;

/**
 * 전체 요약. 부를 구간의 경로를 모두 받았을 때만 실제 값, 하나라도 없으면 어림값 (섞으면 무엇인지 알 수 없다).
 * 바로 옆 구간은 직선 거리로 더한다.
 */
export function totalText(straightM: ReadonlyArray<number | null>, transport: Transport, routes: WalkRoutes): string | null {
  let dist = 0;
  let min = 0;
  let timed = true;
  let found = 0;
  for (let i = 1; i < straightM.length; i++) {
    const r = routes.get(i);
    const m = straightM[i];
    if (r) {
      found++;
      dist += r.distanceM;
      min += r.minutes;
      timed = timed && walkTime(r) !== null;
    } else if (isShortLeg(m)) {
      dist += m;
      min += isSamePlace(m) ? 0 : (walkMinutes(m) ?? 0);
    } else return courseTotalLabel(straightM, transport);
  }
  if (found === 0) return courseTotalLabel(straightM, transport);
  return `총 ${formatDistance(dist)}${timed ? ` · 걸어서 ${formatMinutes(min)}` : ''}`;
}

/** 선과 숫자의 뜻. 실선(실제 길)·점선(순서)이 무엇인지 알린다. 지도가 없으면 거리·시간만, 구간이 없으면 null */
export function routeNotice(stopCount: number, routeCount: number, hasMap = true, shortCount = 0): string | null {
  if (stopCount < 2) return null;
  if (!hasMap) return '거리는 직선 거리, 시간은 어림값이니 실제 길은 길찾기로 확인해 주세요.';
  if (routeCount === 0) return '지도의 선은 들르는 순서예요. 거리는 직선 거리, 시간은 어림값이니 실제 길은 길찾기로 확인해 주세요.';
  if (routeCount >= stopCount - 1) return '실선은 Apple 지도의 도보 경로예요. 실제 시간은 걷는 속도에 따라 달라요.';
  if (routeCount + shortCount >= stopCount - 1) return '실선은 Apple 지도의 도보 경로예요. 바로 옆 장소는 점선으로 잇고 직선 거리로 셌어요. 실제 시간은 걷는 속도에 따라 달라요.';
  return '실선은 Apple 지도의 도보 경로, 점선은 들르는 순서예요. "약"이 붙은 시간과 점선 구간의 거리는 직선 거리로 어림한 값이에요.';
}
