// 약속 장소(anchor) 하나를 중심으로 하루 코스를 채우는 순수 로직
// (계약 docs/api-contract.md "코스 만들기 > 약속 장소 주변", 설계 docs/product/course-and-review.md 4-4).
// 저장 장소를 먼저 놓고 남은 칸을 카카오 카테고리 검색 결과로 채운다. 외부 호출 없음 → Node에서 테스트.
import { BACKTRACK_WEIGHT, SLOT_KIND, SLOT_ORDER, arrangeSaved, backtrackMeters, kindOfCategory, normalizeSlots } from "./course.ts";
import type { CourseCandidate, CourseSlot, LatLng, StopKind } from "./course.ts";
import { isUuid } from "./auth.ts";
import { matchKey, namesEqual, namesMatch, toSearchResult } from "./kakao.ts";
import type { KakaoCategoryCode, SearchResult } from "./kakao.ts";
import { haversineMeters } from "./nearby.ts";
import { BAR_WORDS } from "./pollPrompt.ts";
import { safeResult } from "./pollRecommend.ts";
import { isUnsafeText } from "./pollText.ts";
import { SAVE_LIMITS } from "./posts.ts";
import { charLength } from "./types.ts";

// ---------------------------------------------------------------- 약속 장소 입력

/** 검증한 약속 장소. 저장하거나 로그로 남기지 않는다 */
export interface CourseAnchor {
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
}

/** 대한민국 범위 (마라도, 백령도, 독도 포함) */
export const KOREA = { minLat: 32.9, maxLat: 38.7, minLng: 124.5, maxLng: 132 } as const;

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

/** 요청의 anchor 검증. 없으면(undefined, null) value null */
export function parseAnchor(raw: unknown): Parsed<CourseAnchor | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "anchor는 객체여야 합니다" };
  const o = raw as Record<string, unknown>;
  const texts: Record<"place_name" | "address" | "category", string | null> = { place_name: null, address: null, category: null };
  const limits = { place_name: SAVE_LIMITS.placeName, address: SAVE_LIMITS.address, category: SAVE_LIMITS.category };
  for (const f of ["place_name", "address", "category"] as const) {
    const v = o[f];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string") return { ok: false, message: `anchor.${f}는 문자열이어야 합니다` };
    if (isUnsafeText(v)) return { ok: false, message: `anchor.${f}에 사용할 수 없는 글자가 있습니다` };
    const t = v.normalize("NFC").trim();
    if (charLength(t) > limits[f]) return { ok: false, message: `anchor.${f}는 ${limits[f]}자 이하여야 합니다` };
    texts[f] = t === "" ? null : t;
  }
  if (texts.place_name === null) return { ok: false, message: "anchor.place_name이 필요합니다" };
  const { lat, lng } = o;
  if (
    typeof lat !== "number" || typeof lng !== "number" ||
    !(lat >= KOREA.minLat && lat <= KOREA.maxLat && lng >= KOREA.minLng && lng <= KOREA.maxLng)
  ) return { ok: false, message: "anchor.lat·lng는 대한민국 안의 좌표여야 합니다" };
  const id = o.place_id;
  if (id !== undefined && id !== null && !isUuid(id)) return { ok: false, message: "anchor.place_id는 uuid여야 합니다" };
  return {
    ok: true,
    value: { place_id: typeof id === "string" ? id.toLowerCase() : null, place_name: texts.place_name, address: texts.address, category: texts.category, lat, lng },
  };
}

// ---------------------------------------------------------------- 약속 장소의 종류와 칸

/** 카카오는 프랜차이즈의 마지막 카테고리를 브랜드 이름으로 준다 ("커피전문점 > 스타벅스") */
const CAFE_BRANDS = /스타벅스|투썸|이디야|메가MGC|빽다방|컴포즈|폴바셋|파스쿠찌|할리스|엔제리너스|커피빈|탐앤탐스|블루보틀|파리바게뜨|뚜레쥬르|던킨|배스킨라빈스|설빙|공차/i;
const SIGHT_EXACT = /^(궁|산|섬|절|성|능|릉|탑|강|호수|하천|계곡|폭포|동굴|등대|저수지|온천)$/;
const SIGHT_MORE = /도서관|유적|사찰|수목원|식물원|동물원|아쿠아리움|기념관|과학관|영화관|도보여행|둘레길|촬영지|유원지|케이블카|생태|천문대|성곽/;
const LODGING = /숙박|숙소|호텔|모텔|펜션|게스트하우스|리조트|캠핑|글램핑|야영/;

export type AnchorKind = StopKind | "bar" | null;

/** 약속 장소의 종류. 술집은 bar, 종류를 모르거나 숙소면 null */
export function anchorKind(category: string | null): AnchorKind {
  if (category === null || category.trim() === "" || LODGING.test(category)) return null;
  const c = category.trim();
  if (CAFE_BRANDS.test(c)) return "cafe";
  if (BAR_WORDS.test(c)) return "bar";
  if (SIGHT_EXACT.test(c) || SIGHT_MORE.test(c)) return "sight";
  return kindOfCategory(c);
}

/**
 * 약속 장소를 놓을 수 있는 칸 (앞이 우선). 식사는 요청한 점심·저녁 모두, 술집은 저녁 먼저, 모르면 점심 먼저.
 * 요청 칸에 맞는 칸이 없으면 그 종류의 칸 하나를 추가한다 (약속 장소는 반드시 들어간다).
 */
export function anchorSlots(kind: AnchorKind, slots: readonly CourseSlot[]): CourseSlot[] {
  if (kind === "cafe" || kind === "sight") return [kind];
  const order: CourseSlot[] = kind === "bar" ? ["dinner", "lunch"] : ["lunch", "dinner"];
  const asked = order.filter((s) => slots.includes(s));
  if (asked.length === 0) return [order[0]];
  return kind === "meal" ? asked : [asked[0]];
}

// ---------------------------------------------------------------- 카카오 결과 거르기

export const KIND_CODES: Record<StopKind, readonly KakaoCategoryCode[]> = { meal: ["FD6"], cafe: ["CE7"], sight: ["AT4", "CT1"] };

/** 카카오 추천 후보. 이름·주소·카테고리는 저장할 수 있는 글자만 남긴 값 */
export interface AroundPlace extends SearchResult {
  /** 정확도 정렬 순번 (거르기 전, 0부터). 코드마다 따로 센다 */
  rank: number;
  /** 동네 놀이터·도서관·패스트푸드처럼 다른 곳이 없을 때만 넣는 곳 */
  minor: boolean;
  chain: boolean;
  /** 관광명소 분류인지 (볼거리만 의미가 있다) */
  landmark: boolean;
}

const FACILITY = /주차장|매표소|화장실|안내소|안내센터|관리사무소|관리소|방문자센터|탐방지원센터|대여소|충전소|정류장|승강장|수유실|물품보관|매점|휴게소/;
const GATE = /(정문|후문|출입구|\d+번\s*출구)$|\s([동서남북]문|입구)$/;
const MEAL_OUT = /제과|베이커리|카페|간식|아이스크림|도넛|도시락|떡,한과|구내식당|푸드코트|휴게소/;
const CAFE_OUT = /스터디|독서실|키즈|룸카페|만화|보드|PC방|무인|애견|애완|반려|고양이|강아지|라이브카페/i;
const SIGHT_MINOR = /어린이공원|소공원|놀이터|쉼터|약수터|체육공원|체육시설|도서관|공연장|문화원|문화센터|문화의집|연습실|청소년|복지|구민회관|마을회관|주민센터/;
const SIGHT_OUT_PATH = /교통,수송|부동산|서비스,산업|음식점|학원/;

/** 프랜차이즈 지점: 마지막 카테고리가 브랜드 이름이고 이름이 "…점"으로 끝난다 */
function isChain(name: string, steps: readonly string[]): boolean {
  if (!/점$/.test(name)) return false;
  const last = matchKey(steps[steps.length - 1] ?? "");
  return steps.length >= 3 && last.length >= 2 && matchKey(name).startsWith(last);
}

/** 같은 브랜드 판정용: 지점 이름("… 성수점")을 뺀 이름 */
export const brandKey = (name: string): string => matchKey(name.replace(/\([^)]*\)/g, " ").trim().replace(/\s+\S*점$/, ""));

/** 카테고리 검색 document → 후보. 부속 시설·술집·숙소·칸에 맞지 않는 업종이면 null */
export function toAroundPlace(doc: unknown, kind: StopKind, rank: number): AroundPlace | null {
  const r = safeResult(toSearchResult(doc));
  if (r === null) return null;
  const raw = (doc as Record<string, unknown>).category_name;
  const steps = typeof raw === "string" ? raw.split(">").map((s) => s.trim()).filter((s) => s !== "") : [];
  const path = steps.join(" > ");
  const name = r.place_name.replace(/\([^)]*\)/g, " ").trim();
  if (LODGING.test(path)) return null;
  let minor = false;
  if (kind === "sight") {
    if (FACILITY.test(name) || FACILITY.test(path) || GATE.test(name) || SIGHT_OUT_PATH.test(path) || LODGING.test(name)) return null;
    minor = SIGHT_MINOR.test(name) || SIGHT_MINOR.test(path);
  } else {
    if (BAR_WORDS.test(path) || BAR_WORDS.test(name) || /술집/.test(path)) return null;
    if (kind === "meal") {
      if (MEAL_OUT.test(path) || /구내식당|푸드코트|휴게소|매점$/.test(name)) return null;
      minor = /패스트푸드/.test(path);
    } else if (CAFE_OUT.test(path) || CAFE_OUT.test(name)) return null;
  }
  return { ...r, rank, minor, chain: kind !== "sight" && isChain(name, steps), landmark: /관광,\s*명소/.test(path) };
}

const meters = (a: LatLng, b: LatLng) => haversineMeters(a.lat, a.lng, b.lat, b.lng);
/** 이름이 조금 달라도 이 안이면 같은 곳으로 본다 ("카페 어니언 성수"와 "어니언 성수") */
const SAME_PLACE_M = 150;

/** 약속 장소·저장 장소와 같은 곳, 반경 밖, 중복을 뺀 후보 (정확도 순) */
export function usablePlaces(
  docs: readonly unknown[], kind: StopKind, anchor: CourseAnchor, savedNames: readonly string[], maxM: number,
): AroundPlace[] {
  return dedupe(docs.map((d, i) => toAroundPlace(d, kind, i)).filter((p): p is AroundPlace => p !== null).filter((p) => {
    const far = meters(anchor, p);
    if (far > maxM || savedNames.some((n) => namesEqual(n, p.place_name))) return false;
    if (namesEqual(anchor.place_name, p.place_name)) return false;
    return !(far <= SAME_PLACE_M && namesMatch(anchor.place_name, p.place_name));
  }));
}

/** 같은 이름은 한 번만 (앞의 결과 우선: 가까운 반경에서 찾은 곳을 먼저 넣는다) */
export function dedupe(places: readonly AroundPlace[]): AroundPlace[] {
  const seen = new Set<string>();
  return places.filter((p) => {
    const k = matchKey(p.place_name);
    if (k === "" || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------------------------------------------------------------- 고르기

/**
 * 거리(m)로 환산한 품질 비용. 모두 처음 검색 반경에 대한 비율이라 이동수단이 바뀌어도 같은 세기다.
 * rank 1칸 = 반경의 2.5% (걷기 20m, 한 쪽 15개 끝까지 280m). 순번이 앞서도 그만큼 더 돌아가면 가까운 곳이 이긴다.
 */
export const QUALITY = { rankStep: 0.025, chain: 0.5, notLandmark: 0.1, sameCategory: 0.25 } as const;

function qualityCost(p: AroundPlace, kind: StopKind, radiusM: number): number {
  return radiusM * (
    p.rank * QUALITY.rankStep + (p.chain ? QUALITY.chain : 0) +
    (kind === "sight" && !p.landmark ? QUALITY.notLandmark : 0)
  );
}

/** 코스 한 칸 (지도 링크·구간 거리는 핸들러가 붙인다) */
export interface AroundStop {
  slot: CourseSlot;
  source: "saved" | "suggested";
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
}

export interface AroundInput {
  anchor: CourseAnchor;
  /** 본인 저장 장소로 확인한 anchor place_id, 아니면 null */
  anchorPlaceId: string | null;
  slots: readonly CourseSlot[];
  /** 좌표 있는 본인 저장 장소 */
  saved: readonly CourseCandidate[];
  preferred: ReadonlySet<string>;
  pools: Record<StopKind, readonly AroundPlace[]>;
  legMaxM: number;
  radiusM: number;
}

export interface AroundPlan {
  slots: CourseSlot[];
  anchorSlot: CourseSlot;
  stops: Array<AroundStop | null>;
  /** 카카오로 더 찾아야 하는 종류 (빈 칸이거나 minor 로 채운 칸) */
  weak: StopKind[];
}

export const ALTERNATIVES_MAX = 4;
const SHORTLIST = 8;

/** 약속 장소에서 이동수단 상한 안의 저장 장소. 약속 장소 자신과 같은 이름은 빼고 같은 이름끼리는 가까운 곳만 */
export function savedAround(saved: readonly CourseCandidate[], anchor: CourseAnchor, legMaxM: number): CourseCandidate[] {
  const seen = new Set([matchKey(anchor.place_name)]);
  return saved
    .map((c) => ({ c, d: meters(anchor, c) }))
    .filter((x) => x.d <= legMaxM && x.c.id.toLowerCase() !== anchor.place_id)
    .sort((a, b) => a.d - b.d || (a.c.id < b.c.id ? -1 : 1))
    .filter(({ c }) => {
      const k = matchKey(c.place_name);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((x) => x.c);
}

type Filled = { stop: AroundStop; place: AroundPlace | null };

const savedStop = (c: CourseCandidate, slot: CourseSlot): AroundStop => ({
  slot, source: "saved", place_id: c.id, place_name: c.place_name, address: c.address, category: c.category, lat: c.lat, lng: c.lng,
});
const suggestedStop = (p: AroundPlace, slot: CourseSlot): AroundStop => ({
  slot, source: "suggested", place_id: null, place_name: p.place_name, address: p.address, category: p.category, lat: p.lat, lng: p.lng,
});

const present = <T>(v: T | null): v is T => v !== null;
const legsWithin = (stops: readonly LatLng[], maxM: number) => stops.every((s, i) => i === 0 || meters(stops[i - 1], s) <= maxM);

/**
 * 점심과 저녁 사이 칸을 요청했는데 모두 비면 식사가 연달아 나온다. 정한 곳이 식사일 때 다른 식사 칸을 비운다.
 * 점심과 저녁만 요청했으면 그대로 둔다.
 */
function withoutMealRun(stops: Array<Filled | null>, slots: readonly CourseSlot[], anchorIdx: number, anchorIsMeal: boolean): Array<Filled | null> {
  if (!anchorIsMeal) return stops;
  const other = slots.findIndex((s, i) => i !== anchorIdx && SLOT_KIND[s] === "meal" && stops[i] !== null);
  if (other < 0) return stops;
  const between = stops.slice(Math.min(other, anchorIdx) + 1, Math.max(other, anchorIdx));
  return between.length > 0 && between.every((s) => s === null) ? stops.map((s, i) => (i === other ? null : s)) : stops;
}

interface Solved {
  slots: CourseSlot[];
  anchorIdx: number;
  stops: Array<Filled | null>;
  score: { filled: number; saved: number; preferred: number; minor: number; cost: number };
}

function solve(input: AroundInput, saved: readonly CourseCandidate[], kind: AnchorKind, slot: CourseSlot): Solved {
  const { anchor, legMaxM, radiusM, preferred } = input;
  const slots = normalizeSlots([...input.slots, slot]);
  const anchorIdx = slots.indexOf(slot);
  const anchorStop: AroundStop = {
    slot, source: input.anchorPlaceId === null ? "suggested" : "saved", place_id: input.anchorPlaceId,
    place_name: anchor.place_name, address: anchor.address, category: anchor.category, lat: anchor.lat, lng: anchor.lng,
  };
  const fixed = { index: anchorIdx, stop: { id: "", place_name: anchor.place_name, address: anchor.address, category: anchor.category, lat: anchor.lat, lng: anchor.lng } };
  const base: Array<Filled | null> = arrangeSaved(saved, slots, legMaxM, preferred, fixed)
    .map((c, i) => (i === anchorIdx ? { stop: anchorStop, place: null } : c ? { stop: savedStop(c, slots[i]), place: null } : null));

  const shortlist = slots.map((s, i): AroundPlace[] => {
    if (base[i]) return [];
    const prev = base.slice(0, i).filter(present).pop()?.stop ?? null;
    const next = base.slice(i + 1).find(present)?.stop ?? null;
    const cost = (p: AroundPlace) => qualityCost(p, SLOT_KIND[s], radiusM) + (prev ? meters(prev, p) : 0) + (next ? meters(next, p) : 0);
    return input.pools[SLOT_KIND[s]].map((p) => ({ p, c: cost(p) })).sort((a, b) => Number(a.p.minor) - Number(b.p.minor) || a.c - b.c).slice(0, SHORTLIST).map((x) => x.p);
  });

  const evaluate = (pick: Array<Filled | null>): Solved | null => {
    const stops = withoutMealRun(pick, slots, anchorIdx, kind === "meal");
    const filled = stops.filter(present);
    if (!legsWithin(filled.map((f) => f.stop), legMaxM)) return null;
    let cost = 0;
    const meals: string[] = [];
    filled.forEach((f, i) => {
      if (i > 0) cost += meters(filled[i - 1].stop, f.stop);
      if (f.place) cost += qualityCost(f.place, SLOT_KIND[f.stop.slot], radiusM);
      if (SLOT_KIND[f.stop.slot] === "meal" && f.stop.category) {
        if (meals.includes(f.stop.category)) cost += radiusM * QUALITY.sameCategory;
        meals.push(f.stop.category);
      }
    });
    cost += BACKTRACK_WEIGHT * backtrackMeters(filled.map((f) => f.stop));
    return {
      slots, anchorIdx, stops,
      score: {
        filled: filled.length,
        saved: filled.filter((f) => f.stop.source === "saved").length,
        preferred: filled.filter((f) => f.stop.place_id !== null && preferred.has(f.stop.place_id)).length,
        minor: filled.filter((f) => f.place?.minor).length,
        cost,
      },
    };
  };

  let best: Solved | null = null;
  const walk = (i: number, pick: Array<Filled | null>) => {
    if (i === slots.length) {
      const s = evaluate(pick);
      if (s && (best === null || beats(s, best))) best = s;
      return;
    }
    if (base[i]) return walk(i + 1, [...pick, base[i]]);
    const used = new Set([...base, ...pick].filter(present).map((f) => brandKey(f.stop.place_name)));
    for (const p of shortlist[i]) {
      if (!used.has(brandKey(p.place_name))) walk(i + 1, [...pick, { stop: suggestedStop(p, slots[i]), place: p }]);
    }
    walk(i + 1, [...pick, null]);
  };
  walk(0, []);
  return best ?? { slots, anchorIdx, stops: slots.map((_, i) => (i === anchorIdx ? { stop: anchorStop, place: null } : null)), score: { filled: 1, saved: 0, preferred: 0, minor: 0, cost: 0 } };
}

/** 채운 칸 → 저장 장소 → 취향 → minor 적은 순 → 비용 */
function beats(a: Solved, b: Solved): boolean {
  const x = a.score;
  const y = b.score;
  if (x.filled !== y.filled) return x.filled > y.filled;
  if (x.saved !== y.saved) return x.saved > y.saved;
  if (x.preferred !== y.preferred) return x.preferred > y.preferred;
  if (x.minor !== y.minor) return x.minor < y.minor;
  return x.cost < y.cost - 1e-6;
}

/** 약속 장소를 한 칸에 놓고 나머지 칸을 저장 장소, 카카오 후보 순서로 채운다. 같은 입력이면 같은 결과 */
export function planAround(input: AroundInput): AroundPlan {
  const kind = anchorKind(input.anchor.category);
  const saved = savedAround(input.saved, input.anchor, input.legMaxM);
  let best: Solved | null = null;
  for (const slot of anchorSlots(kind, input.slots)) {
    const s = solve(input, saved, kind, slot);
    if (best === null || beats(s, best)) best = s;
  }
  const { slots, anchorIdx, stops } = best as Solved;
  const weak = new Set<StopKind>();
  stops.forEach((s, i) => {
    const k = SLOT_KIND[slots[i]];
    if (i === anchorIdx || (s && !s.place?.minor)) return;
    // 식사가 연달아 나와서 비운 칸은 더 찾아도 채워지지 않는다
    if (!s && k === "meal" && kind === "meal" && input.pools.meal.some((p) => !p.minor)) return;
    weak.add(k);
  });
  return { slots, anchorSlot: slots[anchorIdx], stops: stops.map((s) => s?.stop ?? null), weak: [...weak] };
}

/**
 * 칸마다 바꿔 넣을 수 있는 곳 (약속 장소 칸 제외, 최대 4곳). 저장 장소 먼저, 다음은 카카오 후보를 비용 순으로.
 * 앞뒤 칸과 이동수단 상한 안이고 코스에 있는 곳·같은 브랜드가 아닌 곳만.
 */
export function alternativesOf(plan: AroundPlan, input: AroundInput): Partial<Record<CourseSlot, AroundStop[]>> {
  const out: Partial<Record<CourseSlot, AroundStop[]>> = {};
  const saved = savedAround(input.saved, input.anchor, input.legMaxM);
  plan.slots.forEach((slot, i) => {
    if (slot === plan.anchorSlot) return;
    const kind = SLOT_KIND[slot];
    const prev = plan.stops.slice(0, i).filter(present).pop() ?? null;
    const next = plan.stops.slice(i + 1).find(present) ?? null;
    const move = (p: LatLng) => (prev ? meters(prev, p) : 0) + (next ? meters(next, p) : 0);
    const reachable = (p: LatLng) => [prev, next].every((n) => n === null || meters(n, p) <= input.legMaxM);
    const ranked = [
      ...saved.filter((c) => kindOfCategory(c.category) === kind)
        .map((c) => ({ stop: savedStop(c, slot), cost: move(c), tier: 0 })).sort((a, b) => a.cost - b.cost),
      ...input.pools[kind].map((p) => ({ stop: suggestedStop(p, slot), cost: move(p) + qualityCost(p, kind, input.radiusM), tier: p.minor ? 2 : 1 }))
        .sort((a, b) => a.tier - b.tier || a.cost - b.cost),
    ];
    const used = new Set(plan.stops.filter(present).map((s) => brandKey(s.place_name)));
    const list: AroundStop[] = [];
    for (const { stop } of ranked) {
      const k = brandKey(stop.place_name);
      if (list.length >= ALTERNATIVES_MAX || used.has(k) || !reachable(stop)) continue;
      used.add(k);
      list.push(stop);
    }
    out[slot] = list;
  });
  return out;
}

/** slots를 보내지 않았을 때의 칸 */
export const DEFAULT_ANCHOR_SLOTS: readonly CourseSlot[] = SLOT_ORDER;
