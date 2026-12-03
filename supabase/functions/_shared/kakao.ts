// 카카오 로컬 키워드 검색 (계약 "좌표 보강", "장소 편집 — places 함수 > search").
// GET https://dapi.kakao.com/v2/local/search/keyword.json, 헤더 Authorization: KakaoAK {REST API 키}.
// 키는 헤더에만 싣고 URL·로그·응답에 남기지 않는다. fetch는 주입받는다 (Node 테스트에서 가짜 fetch).
import { mapQuery } from "./maps.ts";
import { errorName, redact, safeDetail } from "./types.ts";
import type { FetchLike, LocatedPlace } from "./types.ts";

export const KAKAO_KEYWORD_URL = "https://dapi.kakao.com/v2/local/search/keyword.json";

/** places 함수 search 한 번의 타임아웃 (계약: 시간 초과 3초 → SEARCH_FAILED) */
export const KAKAO_SEARCH_TIMEOUT_MS = 3_000;
/** analyze 좌표 보강 전체 상한 (남은 마감 시간이 더 짧으면 그만큼) */
export const GEOCODE_TIMEOUT_MS = 2_000;
/** 보강할 때 한 장소에서 볼 후보 수 (이름이 맞는 첫 항목만 쓴다) */
export const GEOCODE_CANDIDATES = 5;
/** places 함수 search 결과 최대 개수 (계약) */
export const SEARCH_RESULTS_MAX = 10;
/** 카카오 API size 상한 */
const KAKAO_SIZE_MAX = 15;

/** 계약 SearchResult */
export interface SearchResult {
  place_name: string;
  /** 도로명, 없으면 지번. 둘 다 없으면 null */
  address: string | null;
  /** category_name("음식점 > 카페 > 커피전문점")의 마지막 단계, 없으면 null */
  category: string | null;
  lat: number;
  lng: number;
}

/**
 * 카카오 호출 실패. message: 짧은 설명(URL·키 없음, 사용자 응답에 넣지 않는다), detail: 로그용(redact 후 300자).
 */
export class KakaoError extends Error {
  detail: string | undefined;
  constructor(message: string, detail?: string) {
    super(message);
    this.name = "KakaoError";
    this.detail = detail;
  }
}

export interface KakaoSearchOptions {
  apiKey: string;
  fetch: FetchLike;
  /** 결과 개수 (1~15) */
  size?: number;
  timeoutMs?: number;
  /** 바깥에서 끊을 때 (보강 전체 시간 제한) */
  signal?: AbortSignal;
}

/** 키워드 검색 요청 URL (키는 헤더로만) */
export function keywordSearchUrl(query: string, size: number): string {
  const n = Math.max(1, Math.min(KAKAO_SIZE_MAX, Math.floor(size)));
  return `${KAKAO_KEYWORD_URL}?${new URLSearchParams({ query, size: String(n) })}`;
}

/** 키워드 검색 → documents 배열 (원본). 네트워크 오류·타임아웃·비 2xx·형식 오류는 KakaoError */
export function searchKeyword(query: string, opts: KakaoSearchOptions): Promise<unknown[]> {
  return kakaoDocuments(keywordSearchUrl(query, opts.size ?? SEARCH_RESULTS_MAX), "카카오 검색", opts);
}

/** 카카오 로컬 GET → documents 배열. 키는 Authorization 헤더에만 싣는다 */
export async function kakaoDocuments(url: string, what: string, opts: KakaoSearchOptions): Promise<unknown[]> {
  const secrets = [opts.apiKey];
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? KAKAO_SEARCH_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  let res: Response;
  try {
    res = await opts.fetch(url, {
      method: "GET",
      headers: { Authorization: `KakaoAK ${opts.apiKey}`, Accept: "application/json" },
      signal,
    });
  } catch (e) {
    throw new KakaoError(`${what} 호출 실패 (${errorName(e)})`, safeDetail(e, secrets));
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new KakaoError(`${what} HTTP ${res.status}`, redact(text, secrets));
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    throw new KakaoError(`${what} 응답 JSON 파싱 실패`, safeDetail(e, secrets));
  }
  const docs = (body as { documents?: unknown } | null)?.documents;
  if (!Array.isArray(docs)) throw new KakaoError(`${what} 응답에 documents 배열이 없음`);
  return docs;
}

// ---------------------------------------------------------------- 카테고리 검색 (주변 추천)

export const KAKAO_CATEGORY_URL = "https://dapi.kakao.com/v2/local/search/category.json";
/** 음식점·카페·관광명소·문화시설 (카카오 category_group_code). AT4·CT1은 코스 볼거리 칸 채우기용 */
export type KakaoCategoryCode = "FD6" | "CE7" | "AT4" | "CT1";
/** 주변 추천 카테고리 검색 반경 (m, 계약) */
export const NEARBY_KAKAO_RADIUS_M = 800;

/** 계약 nearby suggestions 항목: SearchResult + 카카오 distance(m, 정수) */
export interface NearbySuggestion extends SearchResult {
  distance_m: number;
}

/** 카테고리 검색 요청 URL (x=경도, y=위도, 기본 거리순). 키는 헤더로만 */
export function categorySearchUrl(code: KakaoCategoryCode, lat: number, lng: number, radiusM = NEARBY_KAKAO_RADIUS_M, size = KAKAO_SIZE_MAX, sort: "distance" | "accuracy" = "distance"): string {
  const n = Math.max(1, Math.min(KAKAO_SIZE_MAX, Math.floor(size)));
  const params = new URLSearchParams({
    category_group_code: code,
    x: String(lng),
    y: String(lat),
    radius: String(Math.round(radiusM)),
    sort,
    size: String(n),
  });
  return `${KAKAO_CATEGORY_URL}?${params}`;
}

/** 카테고리 검색 → documents 배열 (원본, 기본 거리순). 반경 기본값은 주변 추천 800m. 실패는 KakaoError (기본 타임아웃 3초) */
export function searchCategory(
  code: KakaoCategoryCode,
  center: { lat: number; lng: number },
  opts: KakaoSearchOptions,
  radiusM: number = NEARBY_KAKAO_RADIUS_M,
  sort: "distance" | "accuracy" = "distance",
): Promise<unknown[]> {
  return kakaoDocuments(categorySearchUrl(code, center.lat, center.lng, radiusM, opts.size ?? KAKAO_SIZE_MAX, sort), "카카오 카테고리 검색", opts);
}

/**
 * 카테고리 검색 document → NearbySuggestion. distance(문자열 m)가 없거나 숫자가 아니면
 * fallbackDistance(좌표로 계산한 값)를 쓴다. 이름·좌표가 없으면 null.
 */
export function toNearbySuggestion(doc: unknown, fallbackDistance: (lat: number, lng: number) => number): NearbySuggestion | null {
  const r = toSearchResult(doc);
  if (!r) return null;
  const raw = (doc as Record<string, unknown>).distance;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  const distance = Number.isFinite(n) && n >= 0 ? n : fallbackDistance(r.lat, r.lng);
  return { ...r, distance_m: Math.round(distance) };
}

function nonEmpty(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** 카카오 좌표 문자열 → 숫자 (범위 밖·숫자 아님 → null) */
function coord(v: unknown, limit: number): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

/** 카카오 document → SearchResult. 이름·좌표가 없으면 null */
export function toSearchResult(doc: unknown): SearchResult | null {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  const d = doc as Record<string, unknown>;
  const placeName = nonEmpty(d.place_name);
  const lat = coord(d.y, 90);
  const lng = coord(d.x, 180);
  if (placeName === null || lat === null || lng === null) return null;
  const categoryName = nonEmpty(d.category_name);
  const category = categoryName ? nonEmpty(categoryName.split(">").pop()) : null;
  return {
    place_name: placeName,
    address: nonEmpty(d.road_address_name) ?? nonEmpty(d.address_name),
    category,
    lat,
    lng,
  };
}

// ---------------------------------------------------------------- 일치 판정

/** 이름 비교 키: 소문자 + 글자·숫자만 (공백·문장부호·기호 제거) */
export function matchKey(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** 포함 관계로 맞다고 볼 짧은 쪽 최소 길이 ("카페"·"식당" 같은 2자 일반명사가 아무 가게에나 걸리지 않게) */
const MIN_NAME_LEN = 3;

/** 정규화한 이름(matchKey)이 정확히 같음 */
export function namesEqual(a: string, b: string): boolean {
  const ka = matchKey(a);
  return ka !== "" && ka === matchKey(b);
}

/**
 * 같거나, 한쪽이 다른 쪽을 포함 (공백·특수문자·대소문자 무시, 짧은 쪽 3자 이상).
 * 포함 관계는 지역 일치가 확인될 때만 쓴다 (resultMatches).
 */
export function namesMatch(a: string, b: string): boolean {
  const ka = matchKey(a);
  const kb = matchKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return short.length >= MIN_NAME_LEN && long.includes(short);
}

/** 시·도 짧은 이름 (카카오 주소 표기: "서울 성동구 ...", "경기 성남시 분당구 ...") */
const SIDO_SHORT = ["서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종", "경기", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"];
const SIDO_LONG: Record<string, string> = {
  충청북도: "충북",
  충청남도: "충남",
  전라북도: "전북",
  전라남도: "전남",
  경상북도: "경북",
  경상남도: "경남",
};
const SIDO_SUFFIXES = ["", "시", "도", "특별시", "광역시", "특별자치시", "특별자치도"];

/** 주소 첫 덩어리 → 시·도 짧은 이름 ("서울특별시"·"서울시"·"서울" → "서울"). 시·도가 아니면 null */
export function normalizeSido(token: string): string | null {
  const t = token.trim();
  if (SIDO_LONG[t]) return SIDO_LONG[t];
  for (const short of SIDO_SHORT) {
    if (t.startsWith(short) && SIDO_SUFFIXES.includes(t.slice(short.length))) return short;
  }
  return null;
}

/** 주소에서 읽은 시·도와 시·군·구 덩어리들 */
export interface Region {
  sido: string | null;
  /** 시·군·구로 끝나는 덩어리 (시·도 다음 최대 두 개: "성남시 분당구") */
  sigungu: string[];
}

export function parseRegion(address: string): Region {
  const tokens = address
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[,.()]+|[,.()]+$/g, ""))
    .filter((t) => t !== "" && !/^\d{5}$/.test(t));
  const sido = tokens.length > 0 ? normalizeSido(tokens[0]) : null;
  const rest = sido ? tokens.slice(1) : tokens;
  const sigungu: string[] = [];
  for (const t of rest.slice(0, 2)) {
    if (t.length >= 2 && /[시군구]$/.test(t)) sigungu.push(t);
    else break;
  }
  return { sido, sigungu };
}

/**
 * 장소 주소와 검색 결과 주소의 시·도·시군구 일치. 장소 주소에서 읽힌 덩어리만 비교한다
 * (시·도가 없는 "성동구 성수동" 주소는 시·군·구만, 둘 다 읽히지 않으면 비교할 근거가 없어 일치로 본다).
 * 시·군·구는 장소 쪽 첫 덩어리가 결과의 시·군·구 덩어리 중 하나와 같으면 된다 ("분당구" ⊂ "성남시 분당구").
 */
export function regionsMatch(placeAddress: string, resultAddress: string): boolean {
  const p = parseRegion(placeAddress);
  const r = parseRegion(resultAddress);
  if (p.sido !== null && p.sido !== r.sido) return false;
  if (p.sigungu.length > 0 && !r.sigungu.includes(p.sigungu[0])) return false;
  return true;
}

/** 주소에서 시·도나 시·군·구를 하나라도 읽을 수 있는지 */
export function hasRegion(address: string | null): boolean {
  if (!address || address.trim() === "") return false;
  const r = parseRegion(address);
  return r.sido !== null || r.sigungu.length > 0;
}

/**
 * 결과가 장소와 맞는지.
 * - 장소 주소에서 지역(시·도·시군구)을 읽을 수 있으면: 결과 주소의 지역이 같아야 하고, 이름은 같거나 포함 관계(짧은 쪽 3자 이상).
 * - 주소가 없거나 지역을 읽을 수 없으면: 정규화한 이름이 정확히 같을 때만 ("스타벅스" ≠ "스타벅스 강남R점", "카페" ≠ "카페 어니언 성수").
 */
export function resultMatches(place: { place_name: string; address: string | null }, result: SearchResult): boolean {
  if (hasRegion(place.address)) {
    return result.address !== null && regionsMatch(place.address as string, result.address) && namesMatch(place.place_name, result.place_name);
  }
  return namesEqual(place.place_name, result.place_name);
}

// ---------------------------------------------------------------- 좌표 보강

export interface GeocodeOptions {
  /** KAKAO_REST_API_KEY. 없으면 보강하지 않는다 */
  apiKey: string | undefined;
  fetch: FetchLike;
  /** 전체 시간 상한 (기본 GEOCODE_TIMEOUT_MS). 호출하는 쪽이 남은 마감 시간과 비교해 넘긴다 */
  timeoutMs?: number;
}

export interface GeocodeOutcome {
  places: LocatedPlace[];
  /** 좌표를 채운 장소 수 */
  filled: number;
  /** 좌표가 없어 검색한 장소 수 */
  targets: number;
  /** 실패한 검색 수 (시간 초과로 끊긴 것 포함) */
  failures: number;
  /** 전체 시간 상한에 걸렸는지 */
  timedOut: boolean;
  /** 마지막 실패의 진단 정보 (로그용, URL·키 제거 후 300자) */
  detail?: string;
}

/**
 * 좌표 없는 장소마다 카카오 키워드 검색(병렬). 이름(+주소 지역)이 맞는 첫 결과의 좌표를 채우고,
 * 주소가 비어 있으면 결과 주소로 채운다. 이름·카테고리·메뉴는 그대로. 지도 링크는 호출한 쪽이 다시 만든다.
 * 전체 timeoutMs가 지나면 끝난 검색 결과만 쓰고 나머지는 그대로 둔다. 키 없음·실패는 원래 장소 그대로.
 * 예외를 던지지 않는다. 로그는 호출한 쪽이 결과(filled/targets/failures/detail)로 남긴다.
 */
export async function geocodePlaces(places: LocatedPlace[], opts: GeocodeOptions): Promise<GeocodeOutcome> {
  const out = places.map((p) => ({ ...p }));
  const targetIdx = out
    .map((p, i) => (p.place_name && p.place_name.trim() !== "" && (p.lat === null || p.lng === null) ? i : -1))
    .filter((i) => i >= 0);
  if (!opts.apiKey || targetIdx.length === 0) return { places: out, filled: 0, targets: targetIdx.length, failures: 0, timedOut: false };
  const apiKey = opts.apiKey;

  const totalMs = Math.max(0, opts.timeoutMs ?? GEOCODE_TIMEOUT_MS);
  const controller = new AbortController();
  const found = new Map<number, SearchResult>();
  let failures = 0;
  let lastDetail: string | undefined;

  const tasks = targetIdx.map(async (i) => {
    const p = out[i];
    const name = p.place_name as string;
    try {
      const docs = await searchKeyword(mapQuery(name, p.address), {
        apiKey,
        fetch: opts.fetch,
        size: GEOCODE_CANDIDATES,
        // 끊는 건 아래 전체 타이머(controller)가 한다. 개별 타임아웃은 그보다 조금 늦게 걸어 두는 안전장치
        timeoutMs: totalMs + 500,
        signal: controller.signal,
      });
      for (const doc of docs) {
        const r = toSearchResult(doc);
        if (r && resultMatches({ place_name: name, address: p.address }, r)) {
          found.set(i, r);
          break;
        }
      }
    } catch (e) {
      failures += 1;
      lastDetail = e instanceof KakaoError ? `${e.message}${e.detail ? `: ${e.detail}` : ""}` : safeDetail(e, [apiKey]);
    }
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      resolve();
    }, totalMs);
  });
  try {
    await Promise.race([Promise.allSettled(tasks), timeout]);
  } finally {
    clearTimeout(timer);
  }
  // 시간이 다 되면 끝나지 않은 검색은 끊고(abort), 그때까지 찾은 것만 쓴다
  const results = new Map(found);

  for (const [i, r] of results) {
    const p = out[i];
    p.lat = r.lat;
    p.lng = r.lng;
    if (!p.address || p.address.trim() === "") p.address = r.address;
  }
  return {
    places: out,
    filled: results.size,
    targets: targetIdx.length,
    failures,
    timedOut,
    ...(lastDetail ? { detail: redact(lastDetail, [apiKey]) } : {}),
  };
}
