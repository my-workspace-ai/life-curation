// 주차장 조회 순수 로직 (계약 docs/api-contract.md "주차장 — parking action", 설계 docs/product/course-and-review.md 4-5).
// 카카오 주차장(PK6) 후보에 공공데이터 표(parking_lots)의 요금·구분을 붙이고 장소마다 한 곳(best)과 더 싼 곳(cheaper)을 고른다.
// 표 조회만 외부 호출(PostgREST, service_role)이고 나머지는 Node에서 테스트한다. 좌표는 로그로 남기지 않는다.
import { matchKey } from "./kakao.ts";
import { buildMapLinks } from "./maps.ts";
import { haversineMeters } from "./nearby.ts";
import type { BoundingBox } from "./nearby.ts";
import type { FetchLike } from "./types.ts";

/** 후보 반경 (m). 카카오 검색 반경과 표의 공영주차장 반경 */
export const PARKING_RADIUS_M = 500;
/** best를 먼저 찾는 반경 (m) */
export const PARKING_NEAR_M = 300;
/** 카카오 후보와 표 행을 같은 곳으로 보는 거리 (m) */
export const PARKING_MATCH_M = 60;
export const PARKING_POINTS_MAX = 4;
/** 카카오 카테고리 검색 결과 수 (카카오 최대 15) */
export const PARKING_KAKAO_SIZE = 15;
/** 표 조회 시간 상한 (ms). 넘으면 요금 없이 답한다 */
export const PARKING_TABLE_TIMEOUT_MS = 1_500;
/** 점 하나의 사각형에서 읽는 표 행 상한 */
export const PARKING_TABLE_ROWS_MAX = 200;
/** 2시간 요금을 비교한다 */
export const COMPARE_MINUTES = 120;

/** 사용자당 parking 한도 (KST 고정 창, search·nearby·course 버킷과 따로 센다) */
export const DEFAULT_PARKING_LIMITS = { perHour: 30, perDay: 120 };
export const PARKING_QUOTA_PREFIX = "places-parking:user:";

/** 요청 좌표 범위 (약속 장소 anchor와 같은 한국 범위) */
const LAT_MIN = 32.9;
const LAT_MAX = 38.7;
const LNG_MIN = 124.5;
const LNG_MAX = 132;

export interface ParkingPoint {
  lat: number;
  lng: number;
}

export interface ParkingFee {
  free: boolean;
  basic_minutes: number | null;
  basic_won: number | null;
  extra_minutes: number | null;
  extra_won: number | null;
  /** 하루 최대 (1일 주차권) */
  day_won: number | null;
}

export interface ParkingLot {
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  distance_m: number;
  kind: "public" | "private" | null;
  fee: ParkingFee | null;
  kakao_map_url: string;
}

export interface ParkingSpot {
  best: ParkingLot | null;
  cheaper: ParkingLot | null;
}

/** parking_lots 행 (들여오기와 조회가 같은 모양을 쓴다) */
export interface ParkingLotRow {
  lot_no: string;
  name: string;
  kind: "public" | "private" | null;
  address: string | null;
  lat: number;
  lng: number;
  /** 공공데이터 요금정보 원문 (유료·무료·혼합) */
  fee_info: string | null;
  basic_minutes: number | null;
  basic_won: number | null;
  extra_minutes: number | null;
  extra_won: number | null;
  day_won: number | null;
}

export const PARKING_ROW_COLUMNS = "lot_no,name,kind,address,lat,lng,fee_info,basic_minutes,basic_won,extra_minutes,extra_won,day_won";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------- 입력

export function parseParkingPoints(raw: unknown): { ok: true; points: ParkingPoint[] } | { ok: false; message: string } {
  const bad = { ok: false as const, message: `points는 좌표({ lat, lng }, 한국 범위) 1~${PARKING_POINTS_MAX}개여야 합니다` };
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > PARKING_POINTS_MAX) return bad;
  const points: ParkingPoint[] = [];
  for (const p of raw) {
    if (!isObject(p)) return bad;
    const { lat, lng } = p;
    if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return bad;
    if (lat < LAT_MIN || lat > LAT_MAX || lng < LNG_MIN || lng > LNG_MAX) return bad;
    points.push({ lat, lng });
  }
  return { ok: true, points };
}

// ---------------------------------------------------------------- 이름

/** 일반 방문자가 쓸 수 없는 주차장 이름 */
const RESTRICTED = /장애인|전용|거주자|입주민|입주자|관계자|직원|정기권/;

export function isUsableParkingName(name: string): boolean {
  return !RESTRICTED.test(name);
}

/** 비교에서 빼는 말 (주차장 이름에 흔히 붙는다) */
const PARKING_WORDS = /공영|민영|노외|노상|부설|주차장|주차타워|주차빌딩|주차/g;

const parkingKey = (s: string) => matchKey(s).replace(PARKING_WORDS, "");

function bigrams(s: string): string[] {
  const out: string[] = [];
  const chars = [...s];
  for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
  return out;
}

/** 이름이 비슷한지: 주차장·공영 같은 말을 뺀 뒤 같거나, 한쪽이 다른 쪽을 포함(짧은 쪽 2자 이상)하거나, 두 글자 묶음이 60% 이상 겹친다 */
export function parkingNamesSimilar(a: string, b: string): boolean {
  const ka = parkingKey(a);
  const kb = parkingKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  if ([...short].length >= 2 && long.includes(short)) return true;
  const ba = bigrams(ka);
  const bb = bigrams(kb);
  if (ba.length === 0 || bb.length === 0) return false;
  const rest = [...bb];
  let common = 0;
  for (const g of ba) {
    const i = rest.indexOf(g);
    if (i >= 0) {
      common++;
      rest.splice(i, 1);
    }
  }
  return (2 * common) / (ba.length + bb.length) >= 0.6;
}

// ---------------------------------------------------------------- 요금

/** 2시간 요금 (원). 무료 0, 계산할 수 없으면 null. 하루 최대가 있으면 그 이하 */
export function twoHourWon(fee: ParkingFee): number | null {
  if (fee.free) return 0;
  const { basic_minutes: bm, basic_won: bw, extra_minutes: em, extra_won: ew, day_won: dw } = fee;
  if (bm === null || bw === null) return null;
  let won: number;
  if (bm >= COMPARE_MINUTES) won = bw;
  else if (em !== null && em > 0 && ew !== null) won = bw + Math.ceil((COMPARE_MINUTES - bm) / em) * ew;
  else return null;
  return dw !== null && dw > 0 ? Math.min(won, dw) : won;
}

/** 표 행 → 요금. 무료면 금액 없이 free, 유료·혼합은 2시간 요금을 계산할 수 있을 때만. 유료인데 기본·추가 요금이 모두 0원(데이터 오류)이면 모름 */
export function feeOfRow(row: ParkingLotRow): ParkingFee | null {
  if (row.fee_info !== null && row.fee_info.trim() === "무료") {
    return { free: true, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null };
  }
  if ((row.basic_won ?? 0) === 0 && (row.extra_won ?? 0) === 0) return null;
  const fee: ParkingFee = {
    free: false,
    basic_minutes: row.basic_minutes,
    basic_won: row.basic_won,
    extra_minutes: row.extra_minutes,
    extra_won: row.extra_won,
    day_won: row.day_won !== null && row.day_won > 0 ? row.day_won : null,
  };
  return twoHourWon(fee) === null ? null : fee;
}

// ---------------------------------------------------------------- 표 행

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const amount = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n >= 0 ? Math.round(n) : null;
};

/** PostgREST 행 → ParkingLotRow. 번호·이름·좌표가 없으면 null */
export function toParkingLotRow(raw: unknown): ParkingLotRow | null {
  if (!isObject(raw)) return null;
  const lotNo = text(raw.lot_no);
  const name = text(raw.name);
  const lat = num(raw.lat);
  const lng = num(raw.lng);
  if (!lotNo || !name || lat === null || lng === null) return null;
  return {
    lot_no: lotNo,
    name,
    kind: raw.kind === "public" || raw.kind === "private" ? raw.kind : null,
    address: text(raw.address),
    lat,
    lng,
    fee_info: text(raw.fee_info),
    basic_minutes: amount(raw.basic_minutes),
    basic_won: amount(raw.basic_won),
    extra_minutes: amount(raw.extra_minutes),
    extra_won: amount(raw.extra_won),
    day_won: amount(raw.day_won),
  };
}

// ---------------------------------------------------------------- 후보

interface KakaoLot {
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  category: string;
}

function kakaoLot(doc: unknown): KakaoLot | null {
  if (!isObject(doc)) return null;
  const name = text(doc.place_name);
  const lat = num(doc.y);
  const lng = num(doc.x);
  if (!name || lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { name, address: text(doc.road_address_name) ?? text(doc.address_name), lat, lng, category: text(doc.category_name) ?? "" };
}

const mapUrl = (name: string, address: string | null, lat: number, lng: number) => buildMapLinks(name, address, lat, lng).kakao_map_url;

/**
 * 한 좌표의 후보 (거리순). 카카오 주차장마다 PARKING_MATCH_M 안이고 이름이 비슷한 표 행 중 가장 가까운 것을 붙이고(한 행은 한 번만),
 * 맞추지 못한 표의 공영주차장도 반경 안이면 넣는다. 반경 밖·쓸 수 없는 이름은 뺀다.
 */
export function parkingCandidates(point: ParkingPoint, kakaoDocs: readonly unknown[], tableRows: readonly ParkingLotRow[]): ParkingLot[] {
  const d = (lat: number, lng: number) => haversineMeters(point.lat, point.lng, lat, lng);
  const rows = tableRows.filter((r) => isUsableParkingName(r.name) && d(r.lat, r.lng) <= PARKING_RADIUS_M + PARKING_MATCH_M);
  const used = new Set<ParkingLotRow>();
  const out: ParkingLot[] = [];
  const seen = new Set<string>();
  for (const k of kakaoDocs.map(kakaoLot)) {
    if (!k || !isUsableParkingName(k.name)) continue;
    const distance = d(k.lat, k.lng);
    if (distance > PARKING_RADIUS_M) continue;
    const key = `${matchKey(k.name)}|${k.lat.toFixed(5)}|${k.lng.toFixed(5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let match: ParkingLotRow | null = null;
    let matchD = Infinity;
    for (const r of rows) {
      if (used.has(r)) continue;
      const md = haversineMeters(k.lat, k.lng, r.lat, r.lng);
      if (md <= PARKING_MATCH_M && md < matchD && parkingNamesSimilar(k.name, r.name)) {
        match = r;
        matchD = md;
      }
    }
    if (match) used.add(match);
    const named = /공영/.test(k.name) || /공영/.test(k.category);
    out.push({
      name: k.name,
      address: k.address,
      lat: k.lat,
      lng: k.lng,
      distance_m: Math.round(distance),
      kind: named ? "public" : match?.kind ?? null,
      fee: match ? feeOfRow(match) : null,
      kakao_map_url: mapUrl(k.name, k.address, k.lat, k.lng),
    });
  }
  for (const r of rows) {
    if (used.has(r) || r.kind !== "public") continue;
    const distance = d(r.lat, r.lng);
    if (distance > PARKING_RADIUS_M) continue;
    out.push({
      name: r.name, address: r.address, lat: r.lat, lng: r.lng, distance_m: Math.round(distance), kind: "public",
      fee: feeOfRow(r), kakao_map_url: mapUrl(r.name, r.address, r.lat, r.lng),
    });
  }
  return out.sort((a, b) => a.distance_m - b.distance_m || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const twoHours = (l: ParkingLot): number | null => (l.fee ? twoHourWon(l.fee) : null);

/**
 * best: 300m 안에서 공영·요금 앎 → 요금 앎 → 거리순, 없으면 500m 안 가장 가까운 곳.
 * cheaper: best보다 2시간 요금이 싼 곳 중 가장 싼 곳. best와 정규화한 이름이 같은 곳(같은 주차장의 다른 구역 행)은 뺀다
 */
export function pickParking(candidates: readonly ParkingLot[]): ParkingSpot {
  const inRange = [...candidates].filter((c) => c.distance_m <= PARKING_RADIUS_M).sort((a, b) => a.distance_m - b.distance_m);
  const rank = (l: ParkingLot) => (twoHours(l) === null ? 2 : l.kind === "public" ? 0 : 1);
  const near = inRange.filter((c) => c.distance_m <= PARKING_NEAR_M).sort((a, b) => rank(a) - rank(b) || a.distance_m - b.distance_m);
  const best = near[0] ?? inRange[0] ?? null;
  if (!best) return { best: null, cheaper: null };
  const bestWon = twoHours(best);
  if (bestWon === null) return { best, cheaper: null };
  let cheaper: ParkingLot | null = null;
  let cheaperWon = Infinity;
  const bestKey = matchKey(best.name);
  for (const c of inRange) {
    if (c === best || matchKey(c.name) === bestKey) continue;
    const won = twoHours(c);
    if (won === null || won >= bestWon) continue;
    if (won < cheaperWon || (won === cheaperWon && cheaper && c.distance_m < cheaper.distance_m)) {
      cheaper = c;
      cheaperWon = won;
    }
  }
  return { best, cheaper };
}

// ---------------------------------------------------------------- 표 조회

/** parking_lots 조회 (service_role). 실패는 throw, 호출하는 쪽이 요금 없이 답한다 */
export interface ParkingSource {
  near(box: BoundingBox): Promise<unknown[]>;
}

export function createParkingSource(cfg: { supabaseUrl?: string | null; serviceRoleKey?: string; fetch: FetchLike }): ParkingSource | null {
  const base = cfg.supabaseUrl;
  const key = cfg.serviceRoleKey;
  if (!base || !key) return null;
  const headers: Record<string, string> = { apikey: key, Accept: "application/json" };
  // 레거시 service_role 키는 JWT라 Authorization에도 싣는다 (_shared/store.ts와 같다)
  if (!key.startsWith("sb_")) headers.Authorization = `Bearer ${key}`;
  return {
    async near(box) {
      const params = new URLSearchParams({ select: PARKING_ROW_COLUMNS, limit: String(PARKING_TABLE_ROWS_MAX) });
      params.append("lat", `gte.${box.minLat}`);
      params.append("lat", `lte.${box.maxLat}`);
      params.append("lng", `gte.${box.minLng}`);
      params.append("lng", `lte.${box.maxLng}`);
      const res = await cfg.fetch(`${base}/rest/v1/parking_lots?${params}`, { method: "GET", headers, signal: AbortSignal.timeout(PARKING_TABLE_TIMEOUT_MS) });
      if (!res.ok) {
        // 본문은 남기지 않는다 (PostgREST 오류 문구에 조회 좌표가 들어갈 수 있다)
        await res.body?.cancel().catch(() => {});
        throw new Error(`parking_lots HTTP ${res.status}`);
      }
      const parsed = await res.json();
      if (!Array.isArray(parsed)) throw new Error("parking_lots 응답이 배열이 아님");
      return parsed;
    },
  };
}
