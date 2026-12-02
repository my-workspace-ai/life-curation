// 조건 → 투표 후보. 설계 docs/product/prompt-poll.md 4절. 규칙만 쓴다 (AI 없음).
// 안 간 저장 장소를 먼저 넣고, 3곳이 안 되면 카카오 검색 결과로 4곳까지 채운다.
import { kindOfCategory } from "./course.ts";
import { KAKAO_KEYWORD_URL, KAKAO_SEARCH_TIMEOUT_MS, KakaoError, kakaoDocuments, matchKey, normalizeSido, toSearchResult } from "./kakao.ts";
import type { SearchResult } from "./kakao.ts";
import { buildMapLinks } from "./maps.ts";
import { haversineMeters } from "./nearby.ts";
import { KIND_LABEL } from "./pollPrompt.ts";
import type { Conditions, PollKind } from "./pollPrompt.ts";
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
}

export interface Center {
  lat: number;
  lng: number;
  radiusM: number;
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

const BAR_WORDS = /술집|주점|포차|호프|와인|칵테일|이자카야|맥주|펍|(^|[\s,>/])바($|[\s,>/])/;

/** 종류가 맞는지. 종류 조건이 없으면 모두, 카테고리를 모르면 종류 조건이 있을 때 제외 */
export function kindMatches(category: string | null, kind: PollKind | null): boolean {
  if (kind === null) return true;
  if (category === null) return false;
  if (BAR_WORDS.test(category)) return kind === "bar";
  return kind !== "bar" && kindOfCategory(category) === kind;
}

function keywordMatches(r: SavedRow, keyword: string | null): boolean {
  if (keyword === null) return true;
  const k = matchKey(keyword);
  return [r.place_name, r.category ?? "", ...r.recommended_menu].some((s) => matchKey(s).includes(k));
}

const regionTokens = (region: string) => region.trim().split(/\s+/).map(matchKey).filter((t) => t !== "");

/** 주소에 지역 이름의 모든 덩어리가 있는지 ("서울 성수동" → "서울 성동구 성수동1가") */
function addressHas(address: string | null, region: string): boolean {
  const key = matchKey(address ?? "");
  const tokens = regionTokens(region.replace(/(?<=\S)역$/, ""));
  return key !== "" && tokens.length > 0 && tokens.every((t) => key.includes(t));
}

/** 중심 반경 안이거나, 시·군·구 이상 넓은 지역이면 주소에 지역 이름이 있어도 같은 지역으로 본다 */
function inRegion(r: SavedRow, region: string, center: Center | null): boolean {
  if (center && r.lat !== null && r.lng !== null) {
    if (haversineMeters(center.lat, center.lng, r.lat, r.lng) <= center.radiusM) return true;
    return center.radiusM >= RADIUS_WIDE_M && addressHas(r.address, region);
  }
  return addressHas(r.address, region);
}

const DAY_MS = 86_400_000;
const KST = 9 * 3600_000;
const dayNo = (t: number) => Math.floor((t + KST) / DAY_MS);

/** 고른 이유 한 줄 (템플릿) */
export function savedReason(r: Pick<SavedRow, "created_at" | "ends_on">, now: Date): string {
  const days = Math.max(0, dayNo(now.getTime()) - dayNo(Date.parse(r.created_at)));
  const when = days === 0 ? "오늘" : days < 7 ? `${days}일 전에` : days < 30 ? `${Math.floor(days / 7)}주 전에` : days < 365 ? `${Math.floor(days / 30)}달 전에` : "1년도 더 전에";
  const m = r.ends_on?.match(/^\d{4}-(\d{2})-(\d{2})$/);
  if (m) return `${Number(m[1])}월 ${Number(m[2])}일에 끝나요. ${when} 저장하고 아직 안 간 곳`;
  return `${when} 저장하고 아직 안 간 곳`;
}

/** 약속 날짜(없으면 오늘)에 이미 끝난 곳을 빼고, 마감이 가까운 순 → 오래 잊은 순. 같은 이름은 한 번만 */
export function pickSaved(rows: readonly SavedRow[], c: Conditions & { region: string }, center: Center | null, now: Date): SavedRow[] {
  const day = c.date ?? new Date(now.getTime() + KST).toISOString().slice(0, 10);
  const seen = new Set<string>();
  return rows
    .filter((r) => (r.ends_on === null || r.ends_on >= day) && kindMatches(r.category, c.kind) && keywordMatches(r, c.keyword) && inRegion(r, c.region, center))
    .sort((a, b) => {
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

const CITY_SUFFIX = /(특별자치도|특별자치시|특별시|광역시|시|도|군|구)$/;

/**
 * 지역 이름 → 중심.
 * 1. 시·도·시·군 이름("부산", "강릉", "성동구")이면 구역 (넓게). 같은 이름의 역보다 먼저
 * 2. 지하철역 (좁게. "강남"처럼 구 이름과 겹치는 짧은 이름도 역)
 * 3. 주소 검색의 지역 (동·리·도로명은 좁게, 나머지는 넓게)
 * 4. 이름이 정확히 같은 장소. 아무 가게나 중심으로 삼지 않는다
 */
export function pickCenter(region: string, keywordDocs: readonly unknown[], addressDocs: readonly unknown[]): Center | null {
  const rec = (d: unknown) => (typeof d === "object" && d !== null ? (d as Record<string, unknown>) : {});
  const at = (d: Record<string, unknown>, radiusM: number): Center | null => {
    const lat = num(d.y, 90);
    const lng = num(d.x, 180);
    return lat === null || lng === null ? null : { lat, lng, radiusM };
  };
  const key = matchKey(region);
  const tokens = regionTokens(region);
  const last = tokens[tokens.length - 1] ?? "";
  const areas = addressDocs.map(rec).filter((d) => typeof d.address_name === "string" && addressHas(d.address_name, region));
  const tail = (d: Record<string, unknown>) => (d.address_name as string).trim().split(/\s+/).pop() ?? "";
  const named = areas.find((d) => {
    const t = tail(d);
    if (t === last) return CITY_SUFFIX.test(t) || normalizeSido(t) !== null;
    // "강남"은 구 이름이기도 하지만 대개 역 주변을 뜻한다 → 구는 접미사까지 적었을 때만
    return t.endsWith("구") ? false : normalizeSido(t) === last || t.replace(CITY_SUFFIX, "") === last;
  });
  if (named) return at(named, normalizeSido(tail(named)) !== null ? RADIUS_SIDO_M : RADIUS_WIDE_M);
  const stationKey = last.replace(/역$/, "");
  const station = stationKey === "" ? undefined : keywordDocs.map(rec).find((d) =>
    d.category_group_code === "SW8" && typeof d.place_name === "string" && matchKey(d.place_name).startsWith(stationKey) &&
    (tokens.length === 1 || tokens.slice(0, -1).every((t) => matchKey(String(d.address_name ?? d.road_address_name ?? "")).includes(t))));
  if (station) return at(station, RADIUS_NEAR_M);
  const area = areas[0];
  if (area) return at(area, /([동가리로길]|\d)$/.test(tail(area)) ? RADIUS_NEAR_M : RADIUS_WIDE_M);
  const exact = key === "" ? undefined : keywordDocs.map(rec).find((d) => typeof d.place_name === "string" && matchKey(d.place_name) === key);
  return exact ? at(exact, RADIUS_NEAR_M) : null;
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

/** 카카오 후보: 키워드(없으면 종류 이름)로 중심 반경 검색. 종류가 없으면 맛집으로 찾는다 */
export function suggestUrls(c: Conditions, center: Center): string[] {
  const kind = c.kind ?? (c.keyword ? null : "meal");
  const query = c.keyword ?? (kind === "sight" ? "가볼만한곳" : KIND_LABEL[kind ?? "meal"]);
  const codes: Array<string | null> = kind === null ? [null] : KIND_CODES[kind];
  return codes.map((code) => {
    const p = new URLSearchParams({ query, x: String(center.lng), y: String(center.lat), radius: String(center.radiusM), size: "15" });
    if (code) p.set("category_group_code", code);
    return `${KAKAO_KEYWORD_URL}?${p}`;
  });
}

export async function findSuggestions(c: Conditions, center: Center, o: KakaoOpts): Promise<{ results: SearchResult[]; failures: string[] }> {
  const failures: string[] = [];
  const lists = await Promise.all(suggestUrls(c, center).map((u) =>
    kakaoDocuments(u, "후보 검색", { ...o, timeoutMs: KAKAO_SEARCH_TIMEOUT_MS }).catch((e: unknown) => {
      failures.push(e instanceof KakaoError ? e.message : `후보 검색 ${errorName(e)} ${safeDetail(e, [o.apiKey])}`);
      return [] as unknown[];
    })));
  return { results: lists.flat().map(toSearchResult).filter((r): r is SearchResult => r !== null), failures };
}

// ---------------------------------------------------------------- 합치기

export function buildCandidates(
  saved: readonly SavedRow[],
  suggested: readonly SearchResult[],
  region: string,
  now: Date,
  /** 이미 저장했거나 다녀온 곳의 이름 (카카오 결과에서 뺀다) */
  knownNames: readonly string[],
): { candidates: Candidate[]; spares: Candidate[] } {
  const savedC: Candidate[] = saved.map((r) => ({
    source: "saved", place_id: r.id, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng,
    ...buildMapLinks(r.place_name, r.address, r.lat, r.lng), reason: savedReason(r, now), manual: r.origin === "user",
  }));
  const used = new Set([...knownNames, ...saved.map((r) => r.place_name)].map(matchKey));
  const suggestedC: Candidate[] = [];
  for (const r of suggested) {
    const k = matchKey(r.place_name);
    if (used.has(k)) continue;
    used.add(k);
    suggestedC.push({
      source: "suggested", place_id: null, place_name: r.place_name, address: r.address, category: r.category, lat: r.lat, lng: r.lng,
      ...buildMapLinks(r.place_name, r.address, r.lat, r.lng), reason: `카카오맵에서 찾은 ${region} 근처 새로운 곳`, manual: false,
    });
  }
  const take = savedC.slice(0, CANDIDATES_MAX);
  const fill = take.length >= SAVED_ENOUGH ? 0 : FILL_TO - take.length;
  return {
    candidates: [...take, ...suggestedC.slice(0, fill)],
    spares: [...savedC.slice(CANDIDATES_MAX), ...suggestedC.slice(fill)].slice(0, SPARES_MAX),
  };
}
