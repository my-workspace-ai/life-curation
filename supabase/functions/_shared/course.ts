// 코스 자동 추천 순수 로직 (계약 docs/api-contract.md "코스 만들기 — course action", 설계 docs/product/course-and-review.md 4절).
// 칸 배치(저장 장소 우선), 빈 칸 기준점, 카카오 추천 고르기, 구간 거리. 외부 호출 없음 → Node에서 테스트.
import { namesEqual } from "./kakao.ts";
import type { KakaoCategoryCode, SearchResult } from "./kakao.ts";
import { haversineMeters } from "./nearby.ts";

/** 코스 칸 (화면 순서 = 이 배열 순서) */
export type CourseSlot = "lunch" | "sight" | "cafe" | "dinner";
export const SLOT_ORDER: readonly CourseSlot[] = ["lunch", "sight", "cafe", "dinner"];

/** 장소 종류: 식사·카페·볼거리 */
export type StopKind = "meal" | "cafe" | "sight";

export const SLOT_KIND: Record<CourseSlot, StopKind> = { lunch: "meal", sight: "sight", cafe: "cafe", dinner: "meal" };

/** 빈 칸을 채울 카카오 카테고리 (앞에서부터 시도, 결과가 없으면 다음 코드) */
export const SLOT_FILL_CODES: Record<CourseSlot, readonly KakaoCategoryCode[]> = {
  lunch: ["FD6"],
  sight: ["AT4", "CT1"],
  cafe: ["CE7"],
  dinner: ["FD6"],
};

export type Transport = "walk" | "transit" | "car";
export const TRANSPORTS: readonly Transport[] = ["walk", "transit", "car"];

/** 이동수단별 구간 상한(직선 m)과 빈 칸 검색 반경(m) */
export const TRANSPORT_RULES: Record<Transport, { legMaxM: number; fillRadiusM: number }> = {
  walk: { legMaxM: 1_500, fillRadiusM: 800 },
  transit: { legMaxM: 5_000, fillRadiusM: 2_000 },
  car: { legMaxM: 15_000, fillRadiusM: 5_000 },
};

/** 후보 장소 최대 개수 (조합 수 상한) */
export const COURSE_CANDIDATES_MAX = 30;

const CAFE_WORDS = ["카페", "커피", "디저트", "베이커리", "제과", "빙수", "찻집", "티하우스", "도넛", "케이크"];
const SIGHT_WORDS = [
  "관광", "명소", "공원", "전시", "미술관", "박물관", "갤러리", "서점", "소품", "편집숍", "시장", "산책",
  "전망", "데이트", "테마", "공방", "체험", "문화", "랜드마크", "고궁", "해변", "해수욕장", "숲", "거리", "팝업", "쇼핑",
];
const EXCLUDE_WORDS = ["숙소", "호텔", "모텔", "펜션", "게스트하우스", "리조트", "술집", "주점", "포차", "호프", "와인바", "칵테일바"];
const BAR_TOKEN = /(^|[\s,>/])바($|[\s,>/])/;

/**
 * category 문자열 → 장소 종류. 숙소·술집은 null(코스 후보에서 뺌), 카페·볼거리 단어가 없으면 식사.
 * category가 없으면 종류를 알 수 없어 null.
 */
export function kindOfCategory(category: string | null | undefined): StopKind | null {
  if (typeof category !== "string") return null;
  const c = category.trim();
  if (c === "") return null;
  if (EXCLUDE_WORDS.some((w) => c.includes(w)) || BAR_TOKEN.test(c)) return null;
  if (CAFE_WORDS.some((w) => c.includes(w))) return "cafe";
  if (SIGHT_WORDS.some((w) => c.includes(w))) return "sight";
  return "meal";
}

/** 코스 후보 (좌표 있는 저장 장소) */
export interface CourseCandidate {
  id: string;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
}

export interface LatLng {
  lat: number;
  lng: number;
}

const dist = (a: LatLng, b: LatLng) => haversineMeters(a.lat, a.lng, b.lat, b.lng);

/** 요청 칸 정리: 알 수 있는 칸만, 중복 없이, 코스 순서로 */
export function normalizeSlots(raw: readonly unknown[]): CourseSlot[] {
  const set = new Set(raw.filter((s): s is CourseSlot => typeof s === "string" && (SLOT_ORDER as readonly string[]).includes(s)));
  return SLOT_ORDER.filter((s) => set.has(s));
}

// ---- 되돌아가는 동선 (설계 4-2-1) ----

/** 되돌아가는 거리 1m를 이동 거리 몇 m로 칠지 */
export const BACKTRACK_WEIGHT = 0.5;

/** 이보다 가까운 이웃 장소는 한 자리로 본다 (m). 같은 건물을 거치면 짧은 구간이 끼어 되돌아간 길이 빠진다 */
const SAME_SPOT_M = 50;

/** 날짜변경선을 넘어도 짧은 쪽 경도 차 */
const lngDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;

/** 좁은 범위라 평면으로 본다 (m). 경도는 첫 점 위도에서의 길이로 줄인다 */
function toPlane(path: readonly LatLng[]): Array<{ x: number; y: number }> {
  const rad = Math.PI / 180;
  const k = 6_371_008.8 * rad;
  const cos = Math.cos(path[0].lat * rad);
  return path.map((p) => ({ x: lngDiff(p.lng, path[0].lng) * cos * k, y: (p.lat - path[0].lat) * k }));
}

type Pt = { x: number; y: number };

/** 바로 앞에 남긴 점과 SAME_SPOT_M 안에 있는 점을 뺀다 */
function mergeSameSpots(points: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= SAME_SPOT_M) out.push(p);
  }
  return out;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const opposite = (p: number, q: number) => (p > 1e-6 && q < -1e-6) || (p < -1e-6 && q > 1e-6);

/** 두 선분이 안쪽에서 엇갈리는지 (끝점만 닿거나 겹치는 경우는 아님) */
function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  return opposite(cross(a, b, c), cross(a, b, d)) && opposite(cross(c, d, a), cross(c, d, b));
}

/**
 * 순서대로 도는 길에서 되돌아가는 거리 (m). 바로 옆 장소는 먼저 한 자리로 합친다.
 * - 꺾이는 곳마다 왔던 방향으로 되돌아가는 만큼: min(앞 구간, 뒤 구간) × cos(꺾인 안쪽 각), 90도 이상이면 0
 * - 서로 엇갈리는 구간 쌍마다 짧은 쪽 길이
 */
export function backtrackMeters(path: readonly LatLng[]): number {
  if (path.length < 3) return 0;
  const pts = mergeSameSpots(toPlane(path));
  const len: number[] = [];
  for (let i = 1; i < pts.length; i++) len.push(Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  let total = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = len[i - 1];
    const b = len[i];
    if (a === 0 || b === 0) continue;
    const dot = (pts[i - 1].x - pts[i].x) * (pts[i + 1].x - pts[i].x) + (pts[i - 1].y - pts[i].y) * (pts[i + 1].y - pts[i].y);
    total += Math.min(a, b) * Math.max(0, dot / (a * b));
  }
  for (let i = 0; i < len.length; i++) {
    for (let j = i + 2; j < len.length; j++) {
      if (segmentsCross(pts[i], pts[i + 1], pts[j], pts[j + 1])) total += Math.min(len[i], len[j]);
    }
  }
  return total;
}

interface Score {
  over: number;
  filled: number;
  preferred: number;
  /** 총 거리 + 되돌아가는 거리 × BACKTRACK_WEIGHT */
  cost: number;
  key: string;
}

function better(a: Score, b: Score): boolean {
  if (a.over !== b.over) return a.over < b.over;
  if (a.filled !== b.filled) return a.filled > b.filled;
  if (a.preferred !== b.preferred) return a.preferred > b.preferred;
  if (Math.abs(a.cost - b.cost) > 1e-6) return a.cost < b.cost;
  return a.key < b.key;
}

/**
 * 저장 장소를 칸에 배치한다 (설계 4-2). 칸마다 그 종류의 후보 또는 빈 칸 중에서 모든 조합을 따져
 * ① 구간 상한을 넘는 구간 수 적은 순 ② 채운 칸 많은 순 ③ 취향에 맞는 장소(preferred) 많은 순
 * ④ 채운 칸 사이 총 거리에 되돌아가는 거리를 더한 비용이 적은 순 ⑤ id 순으로 고른다.
 * 결과는 slots와 같은 길이 (빈 칸 = null). 한 장소는 한 칸에만 놓는다.
 * fixed는 자리를 미리 정한 장소(약속 장소)로, 그 칸은 다른 조합을 따지지 않는다.
 */
export function arrangeSaved(
  candidates: readonly CourseCandidate[],
  slots: readonly CourseSlot[],
  legMaxM: number,
  preferred: ReadonlySet<string> = new Set(),
  fixed: { index: number; stop: CourseCandidate } | null = null,
): Array<CourseCandidate | null> {
  const pool = [...candidates].slice(0, COURSE_CANDIDATES_MAX).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byKind: Record<StopKind, CourseCandidate[]> = { meal: [], cafe: [], sight: [] };
  for (const c of pool) {
    const k = kindOfCategory(c.category);
    if (k) byKind[k].push(c);
  }
  let best: { pick: Array<CourseCandidate | null>; score: Score } | null = null;
  const pick: Array<CourseCandidate | null> = [];
  const used = new Set<string>();

  const evaluate = () => {
    let over = 0;
    let filled = 0;
    let pref = 0;
    let distance = 0;
    let prev: CourseCandidate | null = null;
    const path: CourseCandidate[] = [];
    for (const p of pick) {
      if (!p) continue;
      path.push(p);
      filled++;
      if (preferred.has(p.id)) pref++;
      if (prev) {
        const d = dist(prev, p);
        distance += d;
        if (d > legMaxM) over++;
      }
      prev = p;
    }
    const score: Score = { over, filled, preferred: pref, cost: distance + BACKTRACK_WEIGHT * backtrackMeters(path), key: pick.map((p) => p?.id ?? "~").join("|") };
    if (!best || better(score, best.score)) best = { pick: [...pick], score };
  };

  const walk = (i: number) => {
    if (i === slots.length) return evaluate();
    if (fixed?.index === i) {
      pick.push(fixed.stop);
      walk(i + 1);
      pick.pop();
      return;
    }
    pick.push(null);
    walk(i + 1);
    pick.pop();
    for (const c of byKind[SLOT_KIND[slots[i]]]) {
      if (used.has(c.id)) continue;
      used.add(c.id);
      pick.push(c);
      walk(i + 1);
      pick.pop();
      used.delete(c.id);
    }
  };
  walk(0);
  return best ? (best as { pick: Array<CourseCandidate | null> }).pick : slots.map(() => null);
}

/** 후보 좌표 평균 (배치된 장소가 하나도 없을 때 빈 칸 기준점) */
export function centroid(points: readonly LatLng[]): LatLng | null {
  if (points.length === 0) return null;
  const lat = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const lng = points.reduce((s, p) => s + p.lng, 0) / points.length;
  return { lat, lng };
}

/** i번째 칸의 이웃: 앞쪽 가장 가까운 채운 칸과 뒤쪽 가장 가까운 채운 칸 */
export function neighbors<T extends LatLng>(stops: ReadonlyArray<T | null>, i: number): { prev: T | null; next: T | null } {
  let prev: T | null = null;
  for (let j = i - 1; j >= 0; j--) if (stops[j]) { prev = stops[j]; break; }
  let next: T | null = null;
  for (let j = i + 1; j < stops.length; j++) if (stops[j]) { next = stops[j]; break; }
  return { prev, next };
}

/** 빈 칸 검색 기준점: 앞 칸, 없으면 뒤 칸, 둘 다 없으면 fallback */
export function fillAnchor<T extends LatLng>(stops: ReadonlyArray<T | null>, i: number, fallback: LatLng | null): LatLng | null {
  const { prev, next } = neighbors(stops, i);
  const p = prev ?? next ?? fallback;
  return p ? { lat: p.lat, lng: p.lng } : null;
}

/**
 * 카카오 추천 중 빈 칸에 넣을 곳: 이름이 excludeNames와 같은 곳(namesEqual)은 빼고,
 * 앞 칸까지 거리 + 뒤 칸까지 거리(없는 쪽은 0, 둘 다 없으면 anchor까지 거리)에
 * 코스 전체(before → 추천 → after)에서 되돌아가는 거리를 더한 비용이 가장 적은 곳. 같으면 이름 순.
 * before·after 는 앞뒤로 채운 칸 전부(코스 순서).
 */
export function pickFill(
  results: readonly SearchResult[],
  before: readonly LatLng[],
  after: readonly LatLng[],
  anchor: LatLng,
  excludeNames: readonly string[],
): SearchResult | null {
  const prev = before.length > 0 ? before[before.length - 1] : null;
  const next = after.length > 0 ? after[0] : null;
  let best: { r: SearchResult; cost: number } | null = null;
  for (const r of results) {
    if (excludeNames.some((n) => namesEqual(n, r.place_name))) continue;
    const move = prev || next ? (prev ? dist(prev, r) : 0) + (next ? dist(next, r) : 0) : dist(anchor, r);
    const cost = move + BACKTRACK_WEIGHT * backtrackMeters([...before, r, ...after]);
    if (!best || cost < best.cost - 1e-6 || (Math.abs(cost - best.cost) <= 1e-6 && r.place_name < best.r.place_name)) best = { r, cost };
  }
  return best ? best.r : null;
}

/** 구간 거리 (m, 정수): 첫 칸은 null, 나머지는 바로 앞 칸에서 직선 거리. 합계 포함 */
export function legDistances(stops: readonly LatLng[]): { legs: Array<number | null>; total: number } {
  const legs: Array<number | null> = stops.map((s, i) => (i === 0 ? null : Math.round(dist(stops[i - 1], s))));
  const total = legs.reduce<number>((sum, d) => sum + (d ?? 0), 0);
  return { legs, total };
}
