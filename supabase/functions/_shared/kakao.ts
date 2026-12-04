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
/** 보강할 때 한 장소에서 볼 후보 수. 같은 이름의 다른 지역 가게가 있는지도 확인하므로 카카오 상한까지 받는다 */
export const GEOCODE_CANDIDATES = 15;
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
/** 음식점·카페·관광명소·문화시설·주차장 (카카오 category_group_code). AT4·CT1은 코스 볼거리 칸 채우기용, PK6은 주차장 조회용 */
export type KakaoCategoryCode = "FD6" | "CE7" | "AT4" | "CT1" | "PK6";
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

/** 주소 첫 덩어리의 시·도. "광주시"는 경기 광주시, "제주시"는 제주도 제주시라서 시·도가 아니다 (뒤에 구가 오는 "광주시 북구"는 광역시) */
export function sidoOf(token: string, next?: string): string | null {
  if (token === "제주시" || (token === "광주시" && !/^[동서남북]구$|^광산구$/.test(next ?? ""))) return null;
  return normalizeSido(token);
}

/** "성수동1가" → "성수동", "역삼1동" → "역삼동", "을지로3가" → "을지로" */
const baseName = (t: string) => t.replace(/(?<=.)\d+가$/, "").replace(/(?<=.)제?\d+동$/, "동");
const AREA_SUFFIX = ["시", "군", "구", "읍", "면", "동", "리"];

/** 주소 덩어리와 지역 덩어리가 같은 곳인지. 접미사를 뺀 이름("성수", "강릉")은 두 글자부터 */
export function sameArea(token: string, region: string): boolean {
  if (token === region) return true;
  const base = baseName(token);
  if (base === region || token === baseName(region)) return true;
  return region.length >= 2 && AREA_SUFFIX.some((s) => base === region + s);
}

/** 시·도별 시·군 이름 (끝의 시·군을 뗀 이름). 주소가 "강릉", "경기 광주"처럼 시·군을 줄여 적었을 때 사용한다 */
const CITIES: Record<string, string> = {
  부산: "기장",
  대구: "달성 군위",
  인천: "강화 옹진",
  울산: "울주",
  경기: "수원 성남 의정부 안양 부천 광명 평택 동두천 안산 고양 과천 구리 남양주 오산 시흥 군포 의왕 하남 용인 파주 이천 안성 김포 화성 광주 양주 포천 여주 연천 가평 양평",
  강원: "춘천 원주 강릉 동해 태백 속초 삼척 홍천 횡성 영월 평창 정선 철원 화천 양구 인제 고성 양양",
  충북: "청주 충주 제천 보은 옥천 영동 증평 진천 괴산 음성 단양",
  충남: "천안 공주 보령 아산 서산 논산 계룡 당진 금산 부여 서천 청양 홍성 예산 태안",
  전북: "전주 군산 익산 정읍 남원 김제 완주 진안 무주 장수 임실 순창 고창 부안",
  전남: "목포 여수 순천 나주 광양 담양 곡성 구례 고흥 보성 화순 장흥 강진 해남 영암 무안 함평 영광 장성 완도 진도 신안",
  경북: "포항 경주 김천 안동 구미 영주 영천 상주 문경 경산 의성 청송 영양 영덕 청도 고령 성주 칠곡 예천 봉화 울진 울릉",
  경남: "창원 진주 통영 사천 김해 밀양 거제 양산 의령 함안 창녕 고성 남해 하동 산청 함양 거창 합천",
  제주: "제주 서귀포",
};
const CITY_SIDOS = new Map<string, string[]>();
for (const [sido, names] of Object.entries(CITIES)) for (const c of names.split(" ")) CITY_SIDOS.set(c, [...(CITY_SIDOS.get(c) ?? []), sido]);
const CITY_NAMES = [...CITY_SIDOS.keys()].sort((a, b) => b.length - a.length);
/** 다른 도시의 동네나 시설 이름 앞부분과 같아 앞부분만 일치하면 시·군으로 판정하지 않는 이름 ("영동시장", "화성행궁") */
const CITY_PREFIX_OUT = new Set(["영동", "장수", "화성", "동해", "남해", "공주", "안동"]);

/** 낱말이 시·군 이름이면 그 이름 ("강릉", "울릉도", "전주한옥마을", "강릉초당"). "안양천", "김포공항", "영주동"처럼 다른 곳일 수 있으면 null */
function cityOf(word: string): string | null {
  if (CITY_SIDOS.has(word)) return word;
  const island = word.replace(/도$/, "");
  if (CITY_SIDOS.has(island)) return island;
  const city = CITY_NAMES.find((c) => word.startsWith(c));
  if (city === undefined || CITY_PREFIX_OUT.has(city)) return null;
  return word.length - city.length >= 2 && !/(?:[동로길천역]|대교|공항|바다)$/.test(word) ? city : null;
}

const isSigungu = (t: string): boolean => /^[가-힣]+[시군구]$/.test(t) && (!/(?:입구|출구|지구|도시|항구|포구)$/.test(t) || /^(?:마포구|영등포구|제물포구)$/.test(t));

/** 붙여 쓴 첫 덩어리 나누기 ("경기광주" → "경기", "광주", "서울성동구" → "서울", "성동구") */
function splitSido(token: string): string[] {
  if (normalizeSido(token) !== null || token === "부산진구") return [token];
  for (const short of SIDO_SHORT) {
    if (!token.startsWith(short)) continue;
    for (const suffix of [...SIDO_SUFFIXES].sort((a, b) => b.length - a.length)) {
      const rest = token.slice(short.length + suffix.length);
      if (token.startsWith(short + suffix) && rest.length >= 2 && ((CITY_SIDOS.get(rest) ?? []).includes(short) || isSigungu(rest))) return [short + suffix, rest];
    }
  }
  return [token];
}

/** 지역을 알려 주지 않는 덩어리 */
const NOISE = /^(?:\d{5}|대한민국|한국|전라도|경상도|충청도|주소|위치|장소|매장|본점|근처|부근|인근|주변|일대|맞은편|지하|(?:지하|B)?\d+(?:층|F))$/i;

/** 주소 덩어리 (이모지, "주소:" 같은 앞말, 구분자, 우편번호, 나라 이름 제외) */
function addressTokens(address: string): string[] {
  const t = address
    .normalize("NFC")
    .replace(/(\d)\s*-\s*(?=\d)/g, "$1-")
    .replace(/[^\p{L}\p{N}·:：-]+/gu, " ")
    .trim()
    .replace(/^(?:\S{1,6}\s)?(?:주소|위치|장소|[가-힣]{1,6}점)\s*[:：]/, " ")
    .replace(/[:：]/g, " ");
  const tokens = t.split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x) && !NOISE.test(x));
  return tokens.length === 0 ? [] : [...splitSido(tokens[0]), ...tokens.slice(1)];
}

/** 주소에서 읽은 시·도와 시·군·구 덩어리들 */
export interface Region {
  sido: string | null;
  /** 시·군·구로 끝나는 덩어리 (시·도 다음 최대 두 개: "성남시 분당구") */
  sigungu: string[];
}

export function parseRegion(address: string): Region {
  const tokens = addressTokens(address);
  const sido = tokens.length > 0 ? sidoOf(tokens[0], tokens[1]) : null;
  const rest = sido ? tokens.slice(1) : tokens;
  const sigungu: string[] = [];
  for (const t of rest.slice(0, 2)) {
    if (isSigungu(t)) sigungu.push(t);
    else break;
  }
  return { sido, sigungu };
}

/**
 * 장소 주소와 검색 결과 주소의 시·도·시군구 일치. 장소 주소에서 읽힌 덩어리만 비교한다
 * (시·도가 없는 "성동구 성수동" 주소는 시·군·구만, 둘 다 읽히지 않으면 비교할 근거가 없어 일치로 본다).
 * 첫 시·군·구는 결과의 시·군·구 덩어리 중 하나여야 하고("분당구" ⊂ "성남시 분당구"), 둘째는 결과에도 둘이 있을 때만 비교한다.
 * 시·도 없는 "광주시"는 광주광역시와 경기 광주시 둘 다 맞다 (읍·면이 이어지면 경기).
 */
export function regionsMatch(placeAddress: string, resultAddress: string): boolean {
  const p = parseRegion(placeAddress);
  const r = parseRegion(resultAddress);
  if (p.sido !== null && p.sido !== r.sido) return false;
  if (p.sido === null && p.sigungu[0] === "광주시") return r.sigungu.includes("광주시") || (r.sido === "광주" && !/[읍면]$/.test(addressTokens(placeAddress)[1] ?? ""));
  if (p.sigungu.length > 0 && !r.sigungu.includes(p.sigungu[0])) return false;
  return p.sigungu.length < 2 || r.sigungu.length < 2 || r.sigungu.includes(p.sigungu[1]);
}

/** 주소에서 시·도나 시·군·구를 하나라도 읽을 수 있는지 */
export function hasRegion(address: string | null): boolean {
  if (!address || address.trim() === "") return false;
  const r = parseRegion(address);
  return r.sido !== null || r.sigungu.length > 0;
}

/** 도로명과 건물 번호들 ("아차산로 9길 8" → "아차산로9길 8"). "을지로3가", "구로2동", "도보로 5분"의 숫자는 번호가 아니다 */
export function roadNumbers(address: string | null): string[] {
  const found = (address ?? "")
    .normalize("NFC")
    .replace(/(\d)\s*-\s*(?=\d)/g, "$1-")
    .replace(/(?<=[가-힣](?<![시군구읍면동리]))\s+(?=\d+번?[가-하]?길\s*\d)/g, "")
    .matchAll(/([가-힣A-Za-z0-9·]*[가-힣0-9](?:대로|로|길))\s*(?:지하\s*)?(\d+(?:-\d+)?)(?![\d-]|\s*(?:가|길|번(?!지)|동|층|호|분|시간|초|미터|[mM]|[kK][mM]))/g);
  return [...found].filter((m) => m[1] !== "도보로").map((m) => `${m[1]} ${m[2]}`);
}

/** 첫 도로명과 건물 번호. 없으면 null */
export const roadNumber = (address: string | null): string | null => roadNumbers(address)[0] ?? null;

/** 본번까지만 ("연무장길 8-1" → "연무장길 8") */
const mainNumber = (road: string): string => road.replace(/-\d+$/, "");

/** 가게와 이름이 겹치는 부속 시설 ("명동교자 본점 주차장") */
const ANNEX = /주차장$|정류장$|화장실$/;

interface Spot {
  result: SearchResult;
  /** 도로명·지번 주소 (동 이름은 지번에만 있다) */
  addresses: string[];
  /** 이름이 정확히 같은지. 아니면 포함 관계 */
  equal: boolean;
}

/** 찾은 곳. sure = 지역까지 확인해 원래 주소를 바꿔도 되는지 */
interface Located {
  result: SearchResult;
  sure: boolean;
}

const regionKey = (s: Spot): string => {
  const { sido, sigungu } = parseRegion(s.result.address ?? "");
  return [sido, ...sigungu].join(" ");
};
const sidoKey = (s: Spot): string => String(parseRegion(s.result.address ?? "").sido);

/** 같은 번호(없으면 같은 본번)가 있으면 그곳만. 없으면 같은 이름이 하나뿐일 때는 번호로 거르지 않고, 나머지는 양쪽 번호가 다른 곳을 뺀다 */
function byRoad(spots: Spot[], wanted: string[]): Spot[] {
  if (wanted.length === 0) return spots;
  const roads = (s: Spot) => s.addresses.flatMap(roadNumbers);
  const same = (key: (road: string) => string) => spots.filter((s) => roads(s).some((r) => wanted.some((w) => key(w) === key(r))));
  const exact = same((r) => r);
  const found = exact.length > 0 ? exact : same(mainNumber);
  if (found.length > 0) return found;
  const equal = spots.filter((s) => s.equal);
  return equal.length === 1 ? equal : (equal.length > 0 ? equal : spots).filter((s) => roads(s).length === 0);
}

/**
 * 장소와 맞는 곳. 확실히 다를 때만 거절한다 (계약 "좌표 보강").
 * - 주소가 없거나 한글이 없으면 같은 이름이 한 지역에만 있을 때.
 * - 시·도나 시·군·구를 읽었으면 지역이 같고 이름이 같거나 포함 관계(짧은 쪽 3자 이상).
 *   시·군·구만 읽었으면 뒤의 낱말이 결과 주소에 있는 곳(없으면 전체)이 한 시·도에만 있을 때.
 *   시·도만 읽었으면 뒤의 낱말이 결과 주소나 지점 이름에 있는 곳을 먼저 본다. 없으면 한 지역에만 있을 때.
 * - "제주성산", "광주양림"처럼 붙여 썼으면 시·도나 시·군이 같은 곳 가운데 낱말이 결과 주소에 있는 곳을 먼저 본다.
 * - 시·군 이름으로 시작하면("강릉", "전주한옥마을") 이름이 같고 결과의 시·군이 같아야 한다.
 * - 그 밖("성수동", "홍대")은 이름이 같고, 낱말이 결과 주소에 있는 곳이나 전체가 한 지역에만 있을 때.
 */
function locate(place: { place_name: string; address: string | null }, candidates: ReadonlyArray<Omit<Spot, "equal">>): Located | null {
  const spots: Spot[] = candidates.flatMap((c) => {
    const equal = namesEqual(place.place_name, c.result.place_name);
    if (!equal && (!namesMatch(place.place_name, c.result.place_name) || ANNEX.test(c.result.place_name) !== ANNEX.test(place.place_name))) return [];
    return [{ ...c, equal }];
  });
  const address = place.address ?? "";
  const tokens = /[가-힣]/.test(address) ? addressTokens(address) : [];
  const region = parseRegion(address);
  const roads = roadNumbers(address);
  const words = (from: number) => tokens.slice(from).map((t) => matchKey(t).replace(/(?<=..)역$/, "")).filter((w) => w.length >= 2 && !/^\d+$/.test(w));
  const near = (list: Spot[], ws: string[]) => list.filter((s) => s.addresses.some((a) => addressTokens(a).some((t) => ws.some((w) => sameArea(matchKey(t), w)))));
  /** 고를 곳이 한 지역(key)에만 있을 때 하나를 고른다. 같은 이름, 낱말이 맞는 곳 순 */
  const settle = (list: Spot[], o: { partial: boolean; key: (s: Spot) => string; words?: string[] }): SearchResult | null => {
    const usable = byRoad(o.partial ? list : list.filter((s) => s.equal), roads);
    const equal = usable.filter((s) => s.equal);
    const picked = equal.length > 0 ? equal : usable;
    if (new Set(picked.map(o.key)).size !== 1) return null;
    return (near(picked, o.words ?? [])[0] ?? picked[0]).result;
  };
  const located = (result: SearchResult | null, sure: boolean): Located | null => (result === null ? null : { result, sure });

  if (tokens.length === 0) return located(settle(spots, { partial: false, key: regionKey }), false);

  const city = cityOf(tokens[region.sido === null ? 0 : 1] ?? "");
  const inCity = (s: Spot, sido: string | null) => s.addresses.some((a) => {
    const r = parseRegion(a);
    return r.sigungu[0] !== undefined && r.sigungu[0].slice(0, -1) === city && (sido === null || r.sido === sido);
  });
  if (region.sido !== null || region.sigungu.length > 0) {
    const matched = spots.filter((s) => s.addresses.some((a) => regionsMatch(address, a)));
    const rest = words((region.sido === null ? 0 : 1) + region.sigungu.length);
    if (region.sido === null && region.sigungu[0] === "광주시") {
      const hits = near(matched, rest);
      return located(hits.length > 0 ? settle(hits, { partial: true, key: regionKey }) : settle(matched, { partial: rest.length === 0, key: regionKey }), true);
    }
    // "중구", "고성군"은 여러 시·도에 있다. 시·도가 없으면 뒤의 낱말이 결과 주소에 있는 곳을 먼저 본다
    if (region.sigungu.length > 0) {
      const hits = region.sido === null ? near(matched, rest) : [];
      return located(settle(hits.length > 0 ? hits : matched, { partial: true, key: region.sido === null ? sidoKey : () => "", words: rest }), true);
    }
    if (city !== null && (CITY_SIDOS.get(city) ?? []).includes(region.sido as string)) {
      return located(settle(matched.filter((s) => inCity(s, region.sido)), { partial: true, key: () => "", words: rest }), true);
    }
    // 동네 이름이 지점 이름에만 있기도 하다 ("서울 홍대", "카페 온도 홍대점")
    const branch = (s: Spot) => matchKey(s.result.place_name).replace(matchKey(place.place_name), "");
    const byAddress = near(matched, rest);
    const hits = byAddress.length > 0 ? byAddress : matched.filter((s) => !s.equal && rest.some((w) => branch(s).includes(w)));
    if (hits.length > 0) return located(settle(hits, { partial: true, key: regionKey }), true);
    // 시·도뿐이면("서울") 이름이 같은 첫 결과. 포함 관계는 한 지역에만 있을 때
    const only = rest.length === 0;
    return located(settle(matched, { partial: only, key: (s) => (only && s.equal ? "" : regionKey(s)) }), true);
  }
  // 시·도와 낱말을 붙여 쓴 주소 ("제주성산", "광주양림"). 시·군 이름이기도 해서 둘 다 맞다고 본다
  const joined = /^(제주|광주)(?!시)(?:특별자치도|도|광역시)?(.{2,})$/.exec(tokens[0]);
  if (joined !== null && (city === joined[1] || tokens[0].endsWith("동"))) {
    const matched = spots.filter((s) => inCity(s, null) || s.addresses.some((a) => parseRegion(a).sido === joined[1]));
    const hits = near(matched, [joined[2], ...words(1)]);
    return located(settle(hits.length > 0 ? hits : matched, { partial: hits.length > 0, key: regionKey }), true);
  }
  if (city !== null) return located(settle(spots.filter((s) => inCity(s, null)), { partial: false, key: sidoKey, words: words(1) }), true);
  const exact = spots.filter((s) => s.equal);
  const hits = near(exact, words(0));
  return located(settle(hits.length > 0 ? hits : exact, { partial: false, key: regionKey }), hits.length > 0);
}

export function resultMatches(place: { place_name: string; address: string | null }, result: SearchResult): boolean {
  return locate(place, [{ result, addresses: result.address === null ? [] : [result.address] }]) !== null;
}

function locateDocs(place: { place_name: string; address: string | null }, docs: readonly unknown[]): Located | null {
  return locate(place, docs.flatMap((doc) => {
    const result = toSearchResult(doc);
    if (result === null) return [];
    const d = doc as Record<string, unknown>;
    return [{ result, addresses: [nonEmpty(d.road_address_name), nonEmpty(d.address_name)].filter((a) => a !== null) }];
  }));
}

/** 검색 결과 가운데 장소와 맞는 곳. 이름이 같은 결과를 먼저 본다 */
export function pickResult(place: { place_name: string; address: string | null }, docs: readonly unknown[]): SearchResult | null {
  return locateDocs(place, docs)?.result ?? null;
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
 * 좌표 없는 장소마다 카카오 키워드 검색(병렬). 이름과 지역이 맞는 결과(pickResult)의 좌표를 채우고,
 * 주소가 비어 있거나, 한글 주소에 지역이 없는데("성수동", "강릉") 결과에서 지역을 확인했으면 결과 주소로 바꾼다. 이름·카테고리·메뉴는 그대로. 지도 링크는 호출한 쪽이 다시 만든다.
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
  const found = new Map<number, Located>();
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
      const r = locateDocs({ place_name: name, address: p.address }, docs);
      if (r) found.set(i, r);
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

  for (const [i, { result: r, sure }] of results) {
    const p = out[i];
    p.lat = r.lat;
    p.lng = r.lng;
    if (nonEmpty(p.address) === null || (sure && !hasRegion(p.address))) p.address = r.address ?? p.address;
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
