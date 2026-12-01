// 주변 추천 순수 로직 (계약 "장소 편집 — places 함수 > 주변 추천 — nearby action").
// 거리 계산, 조회 사각형, 저장한 근처 장소 고르기, 카카오 추천 제외·섞기. 외부 호출 없음 → Node에서 테스트.
import { namesEqual } from "./kakao.ts";
import type { NearbySuggestion } from "./kakao.ts";

/** saved 반경 (m) */
export const NEARBY_SAVED_RADIUS_M = 1_000;
/** saved 최대 개수 */
export const NEARBY_SAVED_MAX = 5;
/** suggestions 최대 개수 */
export const NEARBY_SUGGESTIONS_MAX = 6;

const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (d: number) => (d * Math.PI) / 180;

/** 두 좌표 사이 대권 거리 (m, 하버사인) */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

/**
 * 중심에서 radiusM 원을 모두 덮는 위경도 사각형 (DB 1차 거름용, 정확한 거리는 하버사인으로 다시 잰다).
 * 경도 폭은 위도에 따라 넓어지므로 원 안에서 가장 극에 가까운 위도 기준으로 잡고 5% 여유를 둔다.
 * 극 근처·날짜변경선은 경도 전체로 넓힌다 (한국 서비스라 실제로는 쓰이지 않는다).
 */
export function boundingBox(lat: number, lng: number, radiusM: number): BoundingBox {
  const margin = 1.05;
  const dLat = ((radiusM / EARTH_RADIUS_M) * 180) / Math.PI * margin;
  const minLat = Math.max(-90, lat - dLat);
  const maxLat = Math.min(90, lat + dLat);
  const cosMin = Math.cos(toRad(Math.max(Math.abs(minLat), Math.abs(maxLat))));
  if (cosMin < 1e-6) return { minLat, maxLat, minLng: -180, maxLng: 180 };
  const dLng = dLat / cosMin;
  const minLng = lng - dLng;
  const maxLng = lng + dLng;
  if (minLng < -180 || maxLng > 180) return { minLat, maxLat, minLng: -180, maxLng: 180 };
  return { minLat, maxLat, minLng, maxLng };
}

/** 계약 NearbySaved */
export interface NearbySaved {
  id: string;
  post_id: string;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
  distance_m: number;
}

/** PostgREST에서 읽은 places 행 (필요한 열만) */
export interface PlaceRow {
  id: string;
  post_id: string;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number | null;
  lng: number | null;
}

export interface NearbyCenter {
  id: string;
  post_id: string;
  place_name: string;
  lat: number;
  lng: number;
}

const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** PostgREST 행 → PlaceRow. id·post_id·place_name이 없으면 null. 좌표는 둘 다 있을 때만 */
export function toPlaceRow(raw: unknown): PlaceRow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.post_id !== "string" || typeof r.place_name !== "string") return null;
  let lat = numOrNull(r.lat);
  let lng = numOrNull(r.lng);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) lat = lng = null;
  return { id: r.id, post_id: r.post_id, place_name: r.place_name, address: strOrNull(r.address), category: strOrNull(r.category), lat, lng };
}

/**
 * 저장한 근처 장소: 기준 장소·같은 게시물 장소·좌표 없는 행을 빼고, 하버사인 거리 radiusM 이내를 가까운 순 max개.
 * 거리가 같으면 id 순 (결과가 매번 같게).
 */
export function pickNearbySaved(rows: PlaceRow[], center: NearbyCenter, radiusM = NEARBY_SAVED_RADIUS_M, max = NEARBY_SAVED_MAX): NearbySaved[] {
  const seen = new Set<string>();
  const out: Array<NearbySaved & { exact: number }> = [];
  for (const r of rows) {
    if (r.id === center.id || r.post_id === center.post_id || r.lat === null || r.lng === null || seen.has(r.id)) continue;
    seen.add(r.id);
    const d = haversineMeters(center.lat, center.lng, r.lat, r.lng);
    if (d > radiusM) continue;
    out.push({ id: r.id, post_id: r.post_id, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng, distance_m: Math.round(d), exact: d });
  }
  out.sort((a, b) => a.exact - b.exact || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out.slice(0, Math.max(0, max)).map(({ exact: _exact, ...s }) => s);
}

/**
 * 카카오 추천 섞기: 이름이 excludeNames 중 하나와 정규화 기준(namesEqual)으로 같으면 빼고,
 * 음식점·카페를 각각 거리순으로 정렬해 순번별로 번갈아 놓는다(같은 순번에서는 가까운 쪽 먼저).
 * 한쪽이 바닥나면 나머지로 채운다. 두 목록에 같은 장소(이름·좌표 같음)가 있으면 한 번만. 최대 max개.
 */
export function mergeSuggestions(
  food: NearbySuggestion[],
  cafe: NearbySuggestion[],
  excludeNames: string[],
  max = NEARBY_SUGGESTIONS_MAX,
): NearbySuggestion[] {
  const excluded = (s: NearbySuggestion) => excludeNames.some((n) => namesEqual(n, s.place_name));
  const prepare = (list: NearbySuggestion[]) => list.filter((s) => !excluded(s)).sort((a, b) => a.distance_m - b.distance_m);
  const f = prepare(food);
  const c = prepare(cafe);
  const out: NearbySuggestion[] = [];
  const keys = new Set<string>();
  const push = (s: NearbySuggestion | undefined) => {
    if (!s || out.length >= max) return;
    const key = `${s.place_name}|${s.lat}|${s.lng}`;
    if (keys.has(key)) return;
    keys.add(key);
    out.push(s);
  };
  for (let i = 0; i < Math.max(f.length, c.length) && out.length < max; i++) {
    const pair = [f[i], c[i]].filter((s): s is NearbySuggestion => s !== undefined).sort((a, b) => a.distance_m - b.distance_m);
    for (const s of pair) push(s);
  }
  return out;
}
