/**
 * 자동차 코스의 주차장 표시. 순수 로직 (Node 테스트용).
 * 계약: docs/api-contract.md "주차장 — `parking` action". 흐름: docs/product/connected-flow.md "차로 다니는 코스와 주차장".
 */
import type { Transport } from './course.ts';
import { formatDistance, spokenDistance, WALKABLE_M } from './distance.ts';

export interface ParkingFee {
  free: boolean;
  basic_minutes: number | null;
  basic_won: number | null;
  extra_minutes: number | null;
  extra_won: number | null;
  day_won: number | null;
}

export interface ParkingLot {
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  /** 장소에서의 거리(m). 모르면 null */
  distance_m: number | null;
  kind: 'public' | 'private' | null;
  fee: ParkingFee | null;
  kakao_map_url: string;
}

/** 요청한 좌표 하나에 대한 답. best 가 없으면 아무것도 보여 주지 않는다 */
export interface ParkingSpot {
  best: ParkingLot | null;
  cheaper: ParkingLot | null;
}

export interface ParkingPoint {
  lat: number;
  lng: number;
}

/** 한 번에 보내는 좌표 상한 (계약 1~4개) */
export const PARKING_POINTS_MAX = 4;

/** 서버가 받는 좌표 범위 (supabase/functions/_shared/parking.ts parseParkingPoints 와 같다). 밖의 좌표가 하나라도 있으면 요청 전체가 BAD_REQUEST 다 */
const LAT_MIN = 32.9;
const LAT_MAX = 38.7;
const LNG_MIN = 124.5;
const LNG_MAX = 132;

export const inParkingArea = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) && Number.isFinite(lng) && lat >= LAT_MIN && lat <= LAT_MAX && lng >= LNG_MIN && lng <= LNG_MAX;

const EMPTY: ParkingSpot = { best: null, cheaper: null };

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const amount = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n >= 0 ? n : null;
};

function toFee(raw: unknown): ParkingFee | null {
  if (!isObject(raw)) return null;
  return {
    free: raw.free === true,
    basic_minutes: amount(raw.basic_minutes),
    basic_won: amount(raw.basic_won),
    extra_minutes: amount(raw.extra_minutes),
    extra_won: amount(raw.extra_won),
    day_won: amount(raw.day_won),
  };
}

/** 응답의 주차장 하나. 이름이나 좌표가 없으면 null */
export function toParkingLot(raw: unknown): ParkingLot | null {
  if (!isObject(raw)) return null;
  const name = str(raw.name);
  const lat = num(raw.lat);
  const lng = num(raw.lng);
  if (name === null || lat === null || lng === null) return null;
  const kakao = str(raw.kakao_map_url);
  return {
    name,
    address: str(raw.address),
    lat,
    lng,
    distance_m: amount(raw.distance_m),
    kind: raw.kind === 'public' || raw.kind === 'private' ? raw.kind : null,
    fee: toFee(raw.fee),
    kakao_map_url: kakao !== null && kakao.startsWith('https://') ? kakao : `https://map.kakao.com/link/search/${encodeURIComponent(name)}`,
  };
}

/** 성공 본문 → spots. 배열이 아니면 null. 어긋난 항목은 빈 답으로 둔다 (순서를 지킨다) */
export function parseParkingBody(body: Obj): ParkingSpot[] | null {
  if (!Array.isArray(body.spots)) return null;
  return body.spots.map((s) => {
    if (!isObject(s)) return EMPTY;
    const best = toParkingLot(s.best);
    return best ? { best, cheaper: toParkingLot(s.cheaper) } : EMPTY;
  });
}

/** 기기 언어 설정과 상관없이 세 자리마다 쉼표 */
const won = (n: number): string => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}원`;

/** "기본 30분 1,000원, 10분당 500원 · 하루 15,000원" / "무료" / "요금 정보 없음" */
export function feeSummary(fee: ParkingFee | null): string {
  if (!fee) return '요금 정보 없음';
  if (fee.free) return '무료';
  const ok = (n: number | null): n is number => n !== null && Number.isFinite(n) && n >= 0;
  const parts: string[] = [];
  if (ok(fee.basic_minutes) && fee.basic_minutes > 0 && ok(fee.basic_won)) parts.push(`기본 ${fee.basic_minutes}분 ${fee.basic_won === 0 ? '무료' : won(fee.basic_won)}`);
  if (ok(fee.extra_minutes) && fee.extra_minutes > 0 && ok(fee.extra_won)) parts.push(`${fee.extra_minutes}분당 ${won(fee.extra_won)}`);
  const day = ok(fee.day_won) && fee.day_won > 0 ? `하루 ${won(fee.day_won)}` : null;
  if (parts.length === 0) return day ?? '요금 정보 없음';
  return day ? `${parts.join(', ')} · ${day}` : parts.join(', ');
}

/** 받침이 있으면 "이", 없으면 "가". 한글·숫자만 판단하고 나머지는 "이(가)" */
function subjectParticle(word: string): string {
  const last = word.trim().slice(-1);
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 === 0 ? '가' : '이';
  if (/[0-9]/.test(last)) return '2459'.includes(last) ? '가' : '이';
  return '이(가)';
}

/** "주차 · 서교 공영주차장 120m · 공영 · 기본 30분 1,000원" */
export function parkingLine(lot: ParkingLot): string {
  const head = [lot.name, formatDistance(lot.distance_m)].filter(Boolean).join(' ');
  return ['주차', head, lot.kind === 'public' ? '공영' : null, feeSummary(lot.fee)].filter(Boolean).join(' · ');
}

/** "근처 망원 공영주차장이 더 싸요 (기본 60분 1,200원)" */
export function cheaperLine(lot: ParkingLot): string {
  return `근처 ${lot.name}${subjectParticle(lot.name)} 더 싸요 (${feeSummary(lot.fee)})`;
}

export function parkingAccessibilityLabel(lot: ParkingLot): string {
  const far = spokenDistance(lot.distance_m);
  return `${[`주차장 ${lot.name}`, far ? `장소에서 ${far}` : null, lot.kind === 'public' ? '공영' : null, feeSummary(lot.fee)].filter(Boolean).join(', ')}. 카카오맵에서 보기`;
}

/**
 * 주차장을 붙일 장소의 순번. 자동차 코스에서 첫 장소와, 앞 장소에서 1km(걷는 구간 기준)를 넘게 차로 오는 장소.
 * 좌표가 없거나 한국 범위 밖인 곳은 빼고 최대 4곳.
 */
export function parkingTargets(stops: ReadonlyArray<{ lat: number; lng: number; leg_distance_m: number | null }>, transport: Transport): number[] {
  if (transport !== 'car') return [];
  const out: number[] = [];
  stops.forEach((s, i) => {
    if (!inParkingArea(s.lat, s.lng)) return;
    const leg = s.leg_distance_m;
    const driven = typeof leg === 'number' && Number.isFinite(leg) && leg > WALKABLE_M;
    if (i === 0 || driven) out.push(i);
  });
  return out.slice(0, PARKING_POINTS_MAX);
}

/**
 * 주차장을 부를 코스인지. 다녀왔거나 취소된 약속, 날짜가 오늘보다 앞인 코스(진행 중이 아니면)는 부르지 않는다.
 * 날짜가 없는 코스는 부른다. today 는 기기 날짜 'YYYY-MM-DD'.
 */
export function wantsParking(course: { status: string; date: string | null }, cancelled: boolean, today: string): boolean {
  if (course.status === 'done' || cancelled) return false;
  if (course.status !== 'active' && course.date !== null && course.date < today) return false;
  return true;
}

/**
 * 실패가 "서버가 parking 을 모른다"는 뜻인지. 그렇다면 잠시 다시 묻지 않는다.
 * places 함수가 없으면 NOT_DEPLOYED, parking 이전 서버는 모르는 action 에 BAD_REQUEST "action은 … 중 하나여야 합니다"를 준다.
 * 좌표 같은 입력 오류의 BAD_REQUEST 는 그 요청만 실패로 둔다.
 */
export function parkingUnsupported(error: { code: string; message: string }): boolean {
  if (error.code === 'NOT_DEPLOYED') return true;
  return error.code === 'BAD_REQUEST' && error.message.trim().startsWith('action');
}

/** 같은 곳으로 볼 좌표 키 (약 1m) */
export const parkingKey = (p: ParkingPoint): string => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

/** 화면이 열려 있는 동안의 기억. 받은 좌표와 실패한 좌표, 부르는 중인 좌표는 다시 부르지 않는다 */
export function createParkingCache() {
  const found = new Map<string, ParkingSpot | null>();
  const asked = new Set<string>();
  return {
    /** 아직 부르지 않은 좌표 (같은 곳은 한 번) */
    missing(points: readonly ParkingPoint[]): ParkingPoint[] {
      const seen = new Set<string>();
      return points.filter((p) => {
        const k = parkingKey(p);
        if (asked.has(k) || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    },
    pending(points: readonly ParkingPoint[]): void {
      for (const p of points) asked.add(parkingKey(p));
    },
    put(points: readonly ParkingPoint[], spots: readonly ParkingSpot[]): void {
      points.forEach((p, i) => {
        asked.add(parkingKey(p));
        found.set(parkingKey(p), spots[i] ?? null);
      });
    },
    fail(points: readonly ParkingPoint[]): void {
      for (const p of points) {
        asked.add(parkingKey(p));
        found.set(parkingKey(p), null);
      }
    },
    /** 받은 답. 없거나 실패했으면 null */
    get(p: ParkingPoint): ParkingSpot | null {
      return found.get(parkingKey(p)) ?? null;
    },
  };
}

export type ParkingCache = ReturnType<typeof createParkingCache>;
