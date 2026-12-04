// 조건 → 투표 후보. 설계 docs/product/prompt-poll.md 4절. 규칙으로만 고른다 (AI 없음).
// 고른 지역 안의 가 보지 않은 저장 장소를 먼저 넣고 3곳이 안 되면 지역 안의 카카오 검색 결과로 4곳까지 채운다.
// 그래도 모자라면 지역 밖의 저장 장소, 검색 결과를 가까운 순으로 넣는다.
import { BAR_WORDS, kindOfCategory } from "./course.ts";
import { KAKAO_KEYWORD_URL, KAKAO_SEARCH_TIMEOUT_MS, KakaoError, kakaoDocuments, matchKey, sameArea, sidoOf, toSearchResult } from "./kakao.ts";
import type { SearchResult } from "./kakao.ts";
import { buildMapLinks } from "./maps.ts";
import { haversineMeters } from "./nearby.ts";
import { KIND_LABEL, cleanRegion, kstToday } from "./pollPrompt.ts";
import type { Conditions, PollKind } from "./pollPrompt.ts";
import { cleanText, isUnsafeText } from "./pollText.ts";
import { errorName, safeDetail } from "./types.ts";
import type { FetchLike } from "./types.ts";

export const CANDIDATES_MAX = 5;
export const SAVED_ENOUGH = 3;
export const FILL_TO = 4;
export const SPARES_MAX = 10;
/** 동네·역 반경과 시·군·구 반경 (m) */
export const RADIUS_NEAR_M = 1_500;
export const RADIUS_WIDE_M = 10_000;
/** 시·도 (카카오 반경 상한) */
export const RADIUS_SIDO_M = 20_000;
/** 주소로 같은 지역이라고 판정해도 중심에서 이보다 멀면 뺀다 (좌표나 주소가 틀린 장소, 같은 이름의 다른 지역) */
const FAR_WIDE_M = 40_000;
const FAR_SIDO_M = 150_000;

export interface SavedRow {
  id: string;
  place_name: string;
  address: string | null;
  category: string | null;
  recommended_menu: string[];
  lat: number | null;
  lng: number | null;
  created_at: string;
  ends_on: string | null;
  origin: string | null;
}

export interface Candidate {
  source: "saved" | "suggested";
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number | null;
  lng: number | null;
  naver_map_url: string;
  kakao_map_url: string;
  reason: string;
  manual: boolean;
  /** 고른 구·시·도 밖이라고 주소로 확인한 후보에만 있다 */
  outside?: true;
  /** 추천 검색 결과가 서버 응답과 같음을 증명하는 서명 (polls 함수가 추가한다) */
  sig?: string;
}

export interface Center {
  lat: number;
  lng: number;
  radiusM: number;
  /** 시·도 짧은 이름 ("서울"). 모르면 null */
  sido?: string | null;
  /** 해석한 지역 (화면 표시용) */
  label?: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** PostgREST places 행 → SavedRow. id·이름·저장 시각이 없으면 null */
export function toSavedRow(raw: unknown): SavedRow | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const name = str(r.place_name);
  const created = str(r.created_at);
  if (!id || !name || !created || !Number.isFinite(Date.parse(created))) return null;
  const coords = typeof r.lat === "number" && typeof r.lng === "number" && Math.abs(r.lat) <= 90 && Math.abs(r.lng) <= 180;
  return {
    id,
    place_name: name,
    address: str(r.address),
    category: str(r.category),
    recommended_menu: Array.isArray(r.recommended_menu) ? r.recommended_menu.filter((m): m is string => typeof m === "string") : [],
    lat: coords ? (r.lat as number) : null,
    lng: coords ? (r.lng as number) : null,
    created_at: created,
    ends_on: str(r.ends_on),
    origin: str(r.origin),
  };
}

/** 종류가 맞는지. 종류 조건이 없으면 모두, 카테고리를 모르면 종류 조건이 있을 때 제외 */
export function kindMatches(category: string | null, kind: PollKind | null): boolean {
  if (kind === null) return true;
  if (category === null) return false;
  return kind === "bar" ? BAR_WORDS.test(category) : kindOfCategory(category) === kind;
}

function keywordMatches(r: SavedRow, keyword: string | null): boolean {
  if (keyword === null) return true;
  const key = (s: string) => matchKey(s.normalize("NFC"));
  const k = key(keyword);
  return [r.place_name, r.category ?? "", ...r.recommended_menu].some((s) => key(s).includes(k));
}

/** 비교용 덩어리: NFC, 앞뒤 문장부호 제거 */
const words = (s: string): string[] => s.normalize("NFC").trim().split(/\s+/).map((t) => matchKey(t)).filter((t) => t !== "");

interface Address {
  sido: string | null;
  rest: string[];
}

function parseAddress(address: string): Address {
  const t = words(address);
  const sido = t.length > 0 ? sidoOf(t[0], t[1]) : null;
  return { sido, rest: sido === null ? t : t.slice(1) };
}

export const addressSido = (address: string | null): string | null => (address === null ? null : parseAddress(address).sido);

const regionParts = (region: string): Address => parseAddress(region.trim().replace(/(?<=\S)역$/, ""));

/** 주소에 지역 이름의 모든 덩어리가 있는지 ("서울 성수동" → "서울 성동구 성수동1가"). 부분 문자열은 비교하지 않는다 */
export function addressHas(address: string | null, region: string): boolean {
  if (address === null) return false;
  const a = parseAddress(address);
  const r = regionParts(region);
  if (r.sido === null && r.rest.length === 0) return false;
  if (r.sido !== null && r.sido !== a.sido) return false;
  const left = [...a.rest];
  return r.rest.every((t) => {
    const i = left.findIndex((x) => sameArea(x, t));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
}

/**
 * 같은 지역인지. 좌표와 중심이 있으면 반경을 먼저 확인한다.
 * 시·군·구 이상 넓은 지역은 반경 밖이라도 주소의 지역과 시·도가 같고 너무 멀지 않으면 같은 지역으로 판정한다
 */
function inRegion(r: SavedRow, region: string, center: Center | null): boolean {
  if (center === null) return addressHas(r.address, region);
  const sameSido = center.sido == null || addressSido(r.address) === null || addressSido(r.address) === center.sido;
  if (r.lat !== null && r.lng !== null) {
    const d = haversineMeters(center.lat, center.lng, r.lat, r.lng);
    if (d <= center.radiusM) return true;
    if (center.radiusM < RADIUS_WIDE_M || d > (center.radiusM >= RADIUS_SIDO_M ? FAR_SIDO_M : FAR_WIDE_M)) return false;
  }
  return sameSido && addressHas(r.address, region);
}

/**
 * 시·군·구 이상을 고르면 반경 안에 다른 구가 섞인다. 주소로 고른 지역인지 확인하며 주소를 모르면 null 이다.
 * 동네·역은 경계를 넘어도 1.5km 안이므로 모두 같은 지역이다
 */
function inChosenArea(address: string | null, region: string, center: Center | null): boolean | null {
  if (center === null || center.radiusM < RADIUS_WIDE_M) return true;
  if (address === null) return null;
  return addressHas(address, center.label ?? region);
}

const distanceFrom = (center: Center | null, p: { lat: number | null; lng: number | null }): number =>
  center === null || p.lat === null || p.lng === null ? Number.MAX_VALUE : haversineMeters(center.lat, center.lng, p.lat, p.lng);

/** 중심도 시·도도 모르면("중구") 여러 도시의 장소가 섞이므로 가장 많이 저장한 시·도만 남긴다 (같으면 가장 최근에 저장한 시·도, 그것도 같으면 이름순) */
function oneSido(rows: SavedRow[], region: string, center: Center | null): SavedRow[] {
  if (center !== null || regionParts(region).sido !== null) return rows;
  const count = new Map<string | null, number>();
  for (const r of rows) count.set(addressSido(r.address), (count.get(addressSido(r.address)) ?? 0) + 1);
  if (count.size < 2) return rows;
  const latest = (sido: string | null) => Math.max(...rows.filter((r) => addressSido(r.address) === sido).map((r) => Date.parse(r.created_at)));
  const top = [...count].sort(([a, n], [b, m]) => m - n || latest(b) - latest(a) || ((a ?? "\uffff") < (b ?? "\uffff") ? -1 : 1))[0][0];
  return rows.filter((r) => addressSido(r.address) === top);
}

const DAY_MS = 86_400_000;
const KST = 9 * 3600_000;
const dayNo = (t: number) => Math.floor((t + KST) / DAY_MS);

export function savedReason(r: Pick<SavedRow, "created_at" | "ends_on">, now: Date): string {
  const days = Math.max(0, dayNo(now.getTime()) - dayNo(Date.parse(r.created_at)));
  const when = days === 0 ? "오늘" : days < 7 ? `${days}일 전에` : days < 30 ? `${Math.floor(days / 7)}주 전에` : days < 365 ? `${Math.floor(days / 30)}달 전에` : "1년도 더 전에";
  const m = r.ends_on?.match(/^\d{4}-(\d{2})-(\d{2})$/);
  const year = r.ends_on !== null && r.ends_on.slice(0, 4) !== kstToday(now).slice(0, 4) ? `${r.ends_on.slice(0, 4)}년 ` : "";
  if (m) return `${year}${Number(m[1])}월 ${Number(m[2])}일에 끝나요. ${when} 저장하고 아직 안 간 곳`;
  return `${when} 저장하고 아직 안 간 곳`;
}

/** 약속 날짜(없으면 오늘)에 이미 끝난 곳을 빼고 고른 지역 안을 먼저, 마감이 가까운 순, 저장한 지 오래된 순으로 고른다. 지역 밖은 가까운 순이다. 같은 이름은 한 번만 */
export function pickSaved(rows: readonly SavedRow[], c: Conditions & { region: string }, center: Center | null, now: Date): SavedRow[] {
  const day = c.date ?? new Date(now.getTime() + KST).toISOString().slice(0, 10);
  const seen = new Set<string>();
  const matched = rows.filter((r) => (r.ends_on === null || r.ends_on >= day) && kindMatches(r.category, c.kind) && keywordMatches(r, c.keyword) && inRegion(r, c.region, center));
  const inside = (r: SavedRow) => inChosenArea(r.address, c.region, center) === true;
  return oneSido(matched, c.region, center)
    .sort((a, b) => {
      if (inside(a) !== inside(b)) return inside(a) ? -1 : 1;
      const d = inside(a) ? 0 : distanceFrom(center, a) - distanceFrom(center, b);
      if (d !== 0) return d;
      if (a.ends_on !== b.ends_on) return a.ends_on === null ? 1 : b.ends_on === null ? -1 : a.ends_on < b.ends_on ? -1 : 1;
      return Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1);
    })
    .filter((r) => {
      const k = matchKey(r.place_name);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

// ---------------------------------------------------------------- 카카오

interface KakaoOpts {
  apiKey: string;
  fetch: FetchLike;
}

export const KAKAO_ADDRESS_URL = "https://dapi.kakao.com/v2/local/search/address.json";

const num = (v: unknown, limit: number): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
};

/**
 * 지역 이름 → 중심.
 * 1. 시·도·시·군 이름("부산", "강릉", "성동구")이면 구역 (넓게). 같은 이름의 역보다 먼저
 * 2. 지하철역 (좁게. "강남"처럼 구 이름과 겹치는 짧은 이름도 역)
 * 3. 주소 검색의 지역 (동·리·도로명은 좁게, 나머지는 넓게)
 * 4. 이름이 정확히 같은 장소. 아무 가게나 중심으로 삼지 않는다
 */
export function pickCenter(region: string, keywordDocs: readonly unknown[], addressDocs: readonly unknown[]): Center | null {
  const rec = (d: unknown) => (typeof d === "object" && d !== null ? (d as Record<string, unknown>) : {});
  const addressOf = (d: Record<string, unknown>) => str(d.address_name) ?? str(d.road_address_name);
  const at = (d: Record<string, unknown>, radiusM: number, label: string | null): Center | null => {
    const lat = num(d.y, 90);
    const lng = num(d.x, 180);
    return lat === null || lng === null ? null : { lat, lng, radiusM, sido: addressSido(addressOf(d)), label: cleanText(label) };
  };
  /** "서울 성동구" + 이름 */
  const near = (d: Record<string, unknown>, name: string) => [...(addressOf(d) ?? "").split(/\s+/).slice(0, 2), name].filter((t) => t !== "").join(" ");
  const asked = words(region);
  const last = asked[asked.length - 1] ?? "";
  if (last === "") return null;
  const areas = addressDocs.map(rec).filter((d) => addressHas(str(d.address_name), region));
  const tail = (d: Record<string, unknown>) => words(d.address_name as string).pop() ?? "";
  const isSido = (d: Record<string, unknown>) => {
    const a = parseAddress(d.address_name as string);
    return a.sido !== null && a.rest.length === 0;
  };
  const named = areas.find(isSido) ?? areas.find((d) => {
    const t = tail(d);
    // "강남"은 구 이름이기도 하지만 대개 역 주변을 뜻하므로 구는 접미사까지 적었을 때만 판정한다
    return t === last ? /[시군구]$/.test(t) : t === `${last}시` || t === `${last}군`;
  });
  if (named) return at(named, isSido(named) ? RADIUS_SIDO_M : RADIUS_WIDE_M, str(named.address_name));
  const stationKey = last.replace(/역$/, "");
  const stationName = (d: Record<string, unknown>) => String(d.place_name).normalize("NFC").replace(/\([^)]*\)/g, "").split(/\s+/)[0];
  const rest = asked.slice(0, -1).join(" ");
  const station = stationKey === "" ? undefined : keywordDocs.map(rec).find((d) =>
    d.category_group_code === "SW8" && typeof d.place_name === "string" &&
    [`${stationKey}역`, `${stationKey}입구역`, `${stationKey}대입구역`].includes(matchKey(stationName(d))) &&
    (rest === "" || addressHas(addressOf(d), rest)));
  if (station) return at(station, RADIUS_NEAR_M, near(station, stationName(station)));
  const area = areas[0];
  if (area) return at(area, /([동가리로길읍면]|\d)$/.test(tail(area)) ? RADIUS_NEAR_M : RADIUS_WIDE_M, str(area.address_name));
  const key = matchKey(region.normalize("NFC"));
  const exact = keywordDocs.map(rec).find((d) => typeof d.place_name === "string" && matchKey(d.place_name) === key);
  return exact ? at(exact, RADIUS_NEAR_M, near(exact, String(exact.place_name))) : null;
}

/** 해석한 지역 한 줄. 중심을 찾지 못했으면 고른 저장 장소의 시·도 + 지역 이름 */
export function areaLabel(region: string, center: Center | null, saved: readonly SavedRow[]): string | null {
  if (center?.label) return center.label;
  if (saved.length === 0) return null;
  const sido = addressSido(saved[0].address);
  return sido !== null && regionParts(region).sido === null ? `${sido} ${region}` : region;
}

const TITLE_REGION_FALLBACK = "우리 동네";
/** 투표 제목에 넣을 수 있는 지역 글자 (SQL create_poll 과 같다). 긴 숫자는 전화번호일 수 있어 뺀다 */
const titleSafe = (s: string | null | undefined): s is string => s != null && cleanRegion(s) === s && !/\d{3}/.test(s);

/**
 * 투표 제목의 지역. 회원이 적은 글자는 카카오가 같은 이름의 지역·역·장소를 찾았을 때(center)만 사용하고
 * 찾지 못했으면 저장 장소 주소의 시·도 이름, 시·도도 없으면 정해진 말을 사용한다 (주소는 회원이 고칠 수 있어 시·도만 사용한다)
 */
export function titleRegion(region: string, center: Center | null, saved: readonly SavedRow[]): string {
  const known = center === null ? [] : [region, center.label, center.sido];
  return [...known, ...(center === null ? saved.slice(0, 1).map((r) => addressSido(r.address)) : [])].find(titleSafe) ?? TITLE_REGION_FALLBACK;
}

export async function findCenter(region: string, o: KakaoOpts): Promise<{ center: Center | null; failures: string[] }> {
  const failures: string[] = [];
  const get = (url: string, what: string) =>
    kakaoDocuments(url, what, { ...o, timeoutMs: KAKAO_SEARCH_TIMEOUT_MS }).catch((e: unknown) => {
      failures.push(e instanceof KakaoError ? e.message : `${what} ${errorName(e)} ${safeDetail(e, [o.apiKey])}`);
      return [] as unknown[];
    });
  const [kw, addr] = await Promise.all([
    get(`${KAKAO_KEYWORD_URL}?${new URLSearchParams({ query: region, size: "15" })}`, "지역 검색"),
    get(`${KAKAO_ADDRESS_URL}?${new URLSearchParams({ query: region, size: "5" })}`, "주소 검색"),
  ]);
  return { center: pickCenter(region, kw, addr), failures };
}

const KIND_CODES: Record<PollKind, string[]> = { meal: ["FD6"], cafe: ["CE7"], sight: ["CT1", "AT4"], bar: ["FD6"] };

/**
 * 카카오 후보: 키워드(없으면 종류 이름)로 중심 반경 검색. 종류가 없으면 맛집으로 찾는다.
 * 시·군·구는 반경(10km)이 여러 구에 걸쳐 15곳이 다른 구로 채워진다. 종류 이름은 지역 이름과 함께 찾고,
 * 드물 수 있는 키워드는 결과가 사라지지 않게 거리순으로 찾는다
 */
export function suggestUrls(c: Conditions, center: Center): string[] {
  const kind = c.kind ?? (c.keyword ? null : "meal");
  const district = center.radiusM >= RADIUS_WIDE_M && center.radiusM < RADIUS_SIDO_M;
  const label = kind === "sight" ? "가볼만한곳" : KIND_LABEL[kind ?? "meal"];
  const query = c.keyword ?? (district && center.label ? `${center.label} ${label}` : label);
  const codes: Array<string | null> = kind === null ? [null] : KIND_CODES[kind];
  return codes.map((code) => {
    const p = new URLSearchParams({ query, x: String(center.lng), y: String(center.lat), radius: String(center.radiusM), size: "15" });
    if (district && c.keyword !== null) p.set("sort", "distance");
    if (code) p.set("category_group_code", code);
    return `${KAKAO_KEYWORD_URL}?${p}`;
  });
}

/** 투표로 공개할 수 있는 글자만 남긴다 (create_poll 제약과 같은 길이·글자). 이름이 남지 않으면 null */
export function safeResult(r: SearchResult | null): SearchResult | null {
  if (r === null) return null;
  const pick = (v: string | null, max: number) => {
    const t = cleanText(v);
    return t === null || [...t].length > max || isUnsafeText(t) || t.includes("://") ? null : t;
  };
  const place_name = pick(r.place_name, 200);
  return place_name === null ? null : { ...r, place_name, address: pick(r.address, 300), category: pick(r.category, 50) };
}

export async function findSuggestions(c: Conditions, center: Center, o: KakaoOpts): Promise<{ results: SearchResult[]; failures: string[] }> {
  const failures: string[] = [];
  const lists = await Promise.all(suggestUrls(c, center).map((u) =>
    kakaoDocuments(u, "후보 검색", { ...o, timeoutMs: KAKAO_SEARCH_TIMEOUT_MS }).catch((e: unknown) => {
      failures.push(e instanceof KakaoError ? e.message : `후보 검색 ${errorName(e)} ${safeDetail(e, [o.apiKey])}`);
      return [] as unknown[];
    })));
  return { results: lists.flat().map(toSearchResult).map(safeResult).filter((r): r is SearchResult => r !== null), failures };
}

// ---------------------------------------------------------------- 합치기

export function buildCandidates(
  saved: readonly SavedRow[],
  suggested: readonly SearchResult[],
  region: string,
  now: Date,
  /** 이미 저장했거나 다녀온 곳의 이름 (카카오 결과에서 뺀다) */
  knownNames: readonly string[],
  center: Center | null = null,
): { candidates: Candidate[]; spares: Candidate[] } {
  const near: Candidate[] = [];
  const nearNew: Candidate[] = [];
  const far: Candidate[] = [];
  const farNew: Candidate[] = [];
  const add = (c: Candidate, inside: Candidate[], outside: Candidate[]) => {
    const area = inChosenArea(c.address, region, center);
    (area === true ? inside : outside).push(area === false ? { ...c, outside: true } : c);
  };
  for (const r of saved) {
    add({
      source: "saved", place_id: r.id, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng,
      ...buildMapLinks(r.place_name, r.address, r.lat, r.lng), reason: savedReason(r, now), manual: r.origin === "user",
    }, near, far);
  }
  const used = new Set([...knownNames, ...saved.map((r) => r.place_name)].map(matchKey));
  for (const r of suggested) {
    const k = matchKey(r.place_name);
    if (used.has(k)) continue;
    used.add(k);
    add({
      source: "suggested", place_id: null, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng,
      ...buildMapLinks(r.place_name, r.address, r.lat, r.lng), reason: `카카오맵에서 찾은 ${region} 근처 새로운 곳`, manual: false,
    }, nearNew, farNew);
  }
  const byDistance = (a: Candidate, b: Candidate) => distanceFrom(center, a) - distanceFrom(center, b);
  const wider = [...far, ...farNew.sort(byDistance)];
  const take = near.slice(0, CANDIDATES_MAX);
  const fill = take.length >= SAVED_ENOUGH ? 0 : FILL_TO - take.length;
  const inside = [...take, ...nearNew.slice(0, fill)];
  const widen = take.length >= SAVED_ENOUGH ? 0 : FILL_TO - inside.length;
  return {
    candidates: [...inside, ...wider.slice(0, widen)],
    spares: [...near.slice(CANDIDATES_MAX), ...nearNew.slice(fill), ...wider.slice(widen)].slice(0, SPARES_MAX),
  };
}
