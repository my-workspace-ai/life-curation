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

/**
 * 차로 다니는 코스에서 걸어서 묶는 구간 상한 (직선 m). 넘으면 차로 이동한다고 본다. 앱 WALKABLE_M과 같은 값 (설계 4-5)
 */
export const WALK_GROUP_M = 1_000;
/** 차로 다니는 코스의 빈 칸 첫 검색 반경 (m). 쓸 곳이 없으면 TRANSPORT_RULES.car.fillRadiusM 으로 넓힌다 */
export const CAR_FIRST_RADIUS_M = 1_000;
/** 빈 칸 채우기의 코스당 카카오 호출 상한 (anchor 없는 코스) */
export const COURSE_FILL_CALLS_MAX = 5;

/** 이동수단별 걸어서 묶는 구간 상한. car만 쓴다 (walk·transit은 null = 차 구간을 세지 않는다) */
export function walkGroupFor(transport: Transport): number | null {
  return transport === "car" ? WALK_GROUP_M : null;
}

/** 순서대로 도는 길에서 walkGroupM을 넘는 구간 수 (차로 이동하는 구간) */
export function driveLegCount(path: readonly LatLng[], walkGroupM: number): number {
  let n = 0;
  for (let i = 1; i < path.length; i++) if (dist(path[i - 1], path[i]) > walkGroupM) n++;
  return n;
}

/** 후보 장소 최대 개수 (조합 수 상한) */
export const COURSE_CANDIDATES_MAX = 30;

/** 술 이름까지 넓게 본 술집 말 (키워드·가게 이름). 종류 글자는 kindOfCategory 로 판정한다 */
export const BAR_WORDS = /술집|주점|포차|포장마차|호프|와인|칵테일|위스키|하이볼|이자카야|맥주|펍|소주|막걸리|(?:오뎅|사케|재즈|라운지|LP|엘피)\s*바|(?:^|[\s,>/])바(?:$|[\s,>/])/i;
/** 낱말 하나만으로 술집인 말 */
const BAR_STRONG = /술집|주점|포차|포장마차|호프|이자카야|펍|(?:와인|칵테일|위스키|하이볼|맥주|소주|막걸리|사케)\s*(?:바|집|방|창고)(?:$|[\s,>/·()])|(?:오뎅|사케|재즈|라운지|LP|엘피)\s*바|(?:^|[\s,>/·(])바(?:$|[\s,>/·)])/i;
/** 식사·카페·볼거리 낱말이 함께 있으면 술집이 아닌 말 ("치킨/맥주", "와인 레스토랑") */
const BAR_WEAK = /와인|칵테일|위스키|하이볼|맥주|소주|막걸리/;
/** 첫 종류이지만 식사라고 볼 수 없는 술 말 ("안주/맥주", "사케/하이볼") */
const DRINK_ONLY = /^(?:술|주류|안주|사케|전통주|양주)$/;
const MEAL_WORDS = /식당|음식|요리|[한일중양분]식|브런치|레스토랑|다이닝|비스트로|이탈리|프랑스|멕시|스페인|아시아|치킨|통닭|피자|파스타|스테이크|버거|고기|구이|갈비|삼겹|족발|보쌈|곱창|막창|닭|국밥|국수|찌개|전골|찜|탕|횟집|생선|해물|해산물|초밥|스시|라멘|돈까스|카레|타코|샐러드|샌드위치|만두|김밥|떡볶이|바[베비]큐|뷔페|오마카세|(?:^|[\s,>/·(&])[전회](?=$|[\s,>/·)&])/;
const LODGING_WORDS = /숙박|숙소|호텔|모텔|호스텔|펜션|게스트하우스|리조트|글램핑|민박|콘도(?!그)|스테이(?!크|키|션|[\s,/·+&]*카페)/;
/** 카카오는 프랜차이즈의 마지막 카테고리를 브랜드 이름으로 준다 ("커피전문점 > 스타벅스") */
const CAFE_BRANDS = /스타벅스|투썸|이디야|메가MGC|빽다방|컴포즈|폴바셋|파스쿠찌|할리스|엔제리너스|커피빈|탐앤탐스|블루보틀|파리바게뜨|뚜레쥬르|던킨|배스킨라빈스|설빙|공차/i;
const CAFE_WORDS = /카페(?!\s*거리)|커피|디저트|베이커리|제과|빙수|찻집|티하우스|도넛|도너츠|케이크|케익|(?<!찐)빵|베이글|아이스크림|젤라또|마카롱/;
const SIGHT_WORDS = /관광|명소|공원|전시|미술관|뮤지엄|박물관|아트센터|갤러리|서점|소품|편집[숍샵]|산책|전망|데이트|테마|공방|체험|문화|랜드마크|고궁|해변|해수욕장|숲|팝업|쇼핑|도서관|유적|사찰(?!\s*(?:음식|요리|정식))|수목원|식물원|동물원|아쿠아리움|기념관|과학관|영화관|도보여행|둘레길|촬영지|유원지|케이블카|생태(?!\s*(?:탕|찌개|매운탕|요리|전골))|천문대|성곽|캠핑장|야영장|극장(?!식)|공연장|한옥마을|휴양림|축제/;
/** 낱말 전체이거나 낱말 끝일 때만 볼거리 ("전통시장", "카페거리". "시장통닭"과 "먹거리 식당"은 아니다) */
const SIGHT_WORD_END = /^(?:궁|산|섬|절|성|능|릉|탑|강|호수|하천|계곡|폭포|동굴|등대|저수지|온천)$|(?:시장|정원|(?<!먹)거리)(?=$|[\s,>/·()])/;
/** 코스에 넣지 않는 업종 */
const ERRAND_WORDS = /미용|헤어|네일|피부|왁싱|마사지|스파(?!게티|클링|이시|이스)|찜질|사우나|목욕|의류|옷가게|패션(?!후르츠|프루[트츠])|안경|화장품|헬스|피트니스|필라테스|요가|병원|의원|치과|약국|사진관|세탁|편의점|주차장|부동산|학원|주유소|(?:마트|은행)(?=$|[\s,>/])/;

/** 함께 적힌 종류를 나누는 글자 ("이자카야/일식", "카페, 와인바") */
const KIND_SEPARATOR = /[/,·+&]/;

/**
 * 네이버 지도 리스트의 업종(mcidName). 쉼표·빗금·가운뎃점과 공백을 맞춘 전체 글자가 같을 때만 쓴다.
 * 앱(app/src/lib/placeKind.ts)과 같은 표다 (테스트로 비교)
 */
const NAVER_KIND: Readonly<Record<string, StopKind | "bar" | null>> = {
  BAR: "bar",
  술집: "bar",
  음식점: "meal",
  카페: "cafe",
  "카페,디저트": "cafe",
  여행: "sight",
  "여행,명소": "sight",
  "문화,예술": "sight",
  "스포츠,레저": "sight",
  숙박: null,
  "생활,편의": null,
  생활: null,
  "교육,학문": null,
  "공공,사회기관": null,
  "금융,보험": null,
  자동차: null,
  "병원,의료": null,
  기타: null,
};

function naverKind(category: string): StopKind | "bar" | null | undefined {
  const key = category.trim().replace(/\s*[,/·]\s*/g, ",").replace(/\s+/g, "");
  if (Object.hasOwn(NAVER_KIND, key)) return NAVER_KIND[key];
  return key.toUpperCase() === "BAR" ? "bar" : undefined;
}

function classify(category: string): StopKind | "bar" | null {
  const naver = naverKind(category);
  if (naver !== undefined) return naver;
  const parts = category.split(KIND_SEPARATOR).map((p) => p.trim()).filter((p) => p !== "");
  const [first = ""] = parts;
  // 술집이나 숙소가 다른 종류와 함께 적히면 첫 종류를 따른다. 술 이름은 첫 종류가 술이 아닐 때만
  const weak = BAR_WEAK.test(category) && !BAR_WEAK.test(first) && !DRINK_ONLY.test(first);
  const c = parts.length > 1 && (BAR_STRONG.test(category) || LODGING_WORDS.test(category) || weak) ? first : category.trim();
  if (c === "" || LODGING_WORDS.test(c)) return null;
  if (CAFE_BRANDS.test(c)) return "cafe";
  // 펍은 식사 낱말이 함께 있으면 식사 ("수제버거 펍")
  const pubMeal = /펍/.test(c) && MEAL_WORDS.test(c.replaceAll("음식점", ""));
  if (BAR_STRONG.test(pubMeal ? c.replaceAll("펍", "") : c)) return "bar";
  if (CAFE_WORDS.test(c)) return "cafe";
  if (SIGHT_WORDS.test(c) || (SIGHT_WORD_END.test(c) && !(parts.length > 1 && MEAL_WORDS.test(first)))) return "sight";
  if (ERRAND_WORDS.test(c)) return null;
  return BAR_WEAK.test(c) && !MEAL_WORDS.test(c) ? "bar" : "meal";
}

/**
 * category 문자열 → 장소 종류. 숙소·술집·미용실 같은 업종은 null(코스 후보에서 뺌), 카페·볼거리 단어가 없으면 식사.
 * category가 없으면 종류를 알 수 없어 null. 앱(app/src/lib/pollCourse.ts)과 같다 (테스트로 비교).
 */
export function kindOfCategory(category: string | null | undefined): StopKind | null {
  const kind = typeof category === "string" ? classify(category) : null;
  return kind === "bar" ? null : kind;
}

/** 술집인지. 숙소 안의 바와 카페 브랜드는 술집이 아니다 */
export function isBarCategory(category: string): boolean {
  return classify(category) === "bar";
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
  /** 차로 이동하는 구간 수 (car만, 나머지는 0) */
  drives: number;
  /** 총 거리 + 되돌아가는 거리 × BACKTRACK_WEIGHT */
  cost: number;
  key: string;
}

function better(a: Score, b: Score): boolean {
  if (a.over !== b.over) return a.over < b.over;
  if (a.filled !== b.filled) return a.filled > b.filled;
  if (a.preferred !== b.preferred) return a.preferred > b.preferred;
  if (a.drives !== b.drives) return a.drives < b.drives;
  if (Math.abs(a.cost - b.cost) > 1e-6) return a.cost < b.cost;
  return a.key < b.key;
}

/**
 * 저장 장소를 칸에 배치한다 (설계 4-2). 칸마다 그 종류의 후보 또는 빈 칸 중에서 모든 조합을 따져
 * ① 구간 상한을 넘는 구간 수 적은 순 ② 채운 칸 많은 순 ③ 취향에 맞는 장소(preferred) 많은 순
 * ④ (opts.walkGroupM이 있으면) 그보다 긴 구간 = 차로 이동하는 구간 수 적은 순
 * ⑤ 채운 칸 사이 총 거리에 되돌아가는 거리를 더한 비용이 적은 순 ⑥ id 순으로 고른다.
 * 결과는 slots와 같은 길이 (빈 칸 = null). 한 장소는 한 칸에만 놓는다.
 * fixed는 자리를 미리 정한 장소(약속 장소)로, 그 칸은 다른 조합을 따지지 않는다.
 */
export function arrangeSaved(
  candidates: readonly CourseCandidate[],
  slots: readonly CourseSlot[],
  legMaxM: number,
  preferred: ReadonlySet<string> = new Set(),
  fixed: { index: number; stop: CourseCandidate } | null = null,
  opts: { walkGroupM?: number | null } = {},
): Array<CourseCandidate | null> {
  const walkGroupM = opts.walkGroupM ?? null;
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
    let drives = 0;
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
        if (walkGroupM !== null && d > walkGroupM) drives++;
      }
      prev = p;
    }
    const score: Score = { over, filled, preferred: pref, drives, cost: distance + BACKTRACK_WEIGHT * backtrackMeters(path), key: pick.map((p) => p?.id ?? "~").join("|") };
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
