// 네이버 지도 리스트 가져오기 (계약 docs/api-contract.md "네이버 지도 리스트 가져오기", 설계 docs/product/naver-list-import.md).
// 링크 해석, 네이버 응답 해석, 가져올 항목 고르기는 순수 함수다. 네이버 호출 두 개(naver.me 리다이렉트, 리스트 조회)는 fetch를 주입받는다.
// 로그에는 링크·공유 ID·리스트 주인 정보·장소 이름을 남기지 않는다. 호출한 쪽은 공유 ID와 짧은 링크 코드를 마스킹 대상에 넣는다.
import { readBodyText } from "./body.ts";
import { wellFormed } from "./claude.ts";
import { buildMapLinks } from "./maps.ts";
import { haversineMeters } from "./nearby.ts";
import { errorName, redact, truncate } from "./types.ts";
import type { FetchLike } from "./types.ts";

/** 받는 링크 길이 상한 (앞뒤 공백을 뺀 문자 수) */
export const NAVER_LINK_MAX = 500;
/** 네이버 호출 시간 상한 (액션 한 번의 naver.me + 리스트 조회를 합친 시간) */
export const NAVER_TIMEOUT_MS = 8_000;
/** 리스트 응답 본문 상한. 5,000곳 × 약 1KB보다 넉넉하게 */
export const NAVER_BODY_MAX_BYTES = 12 * 1024 * 1024;
/** 한 번에 가져오는 수 */
export const NAVER_IMPORT_MAX = 300;
/** 게시물(리스트) 하나에 담기는 수 */
export const NAVER_POST_PLACES_MAX = 500;
/** 이름이 같을 때 같은 곳으로 보는 거리 (m) */
export const NAVER_SAME_PLACE_M = 100;
/** 리스트 이름(= 게시물 caption) 상한 */
export const NAVER_LIST_NAME_MAX = 100;
export const NAVER_LIST_NAME_FALLBACK = "네이버 지도 리스트";
/** 오류 로그에 남기는 네이버 응답 본문 길이 */
export const NAVER_LOG_BODY_MAX = 200;

/** 두 액션 합산 사용자 한도 (KST 고정 창). 다른 액션 버킷과 따로 센다 */
export const DEFAULT_NAVER_LIMITS = { perHour: 10, perDay: 20 } as const;
export const NAVER_QUOTA_PREFIX = "places-naver:user:";

/** 한국 범위 (parking·course anchor와 같은 값) */
export const KOREA_BOUNDS = { minLat: 32.9, maxLat: 38.7, minLng: 124.5, maxLng: 132 } as const;

const SHARE_ID_RE = /^[0-9a-f]{32}$/;
/** naver.me 코드 (영문·숫자·_·- 4~20자) */
const SHORT_CODE_RE = /^[A-Za-z0-9_-]{4,20}$/;
/** 공유 받는 리스트 주소의 호스트 */
const LIST_HOSTS: ReadonlySet<string> = new Set(["map.naver.com", "m.map.naver.com"]);
/** naver.me Location으로 받는 호스트 */
const LOCATION_HOSTS: ReadonlySet<string> = new Set(["map.naver.com", "m.map.naver.com", "pages.map.naver.com"]);
/**
 * 리스트 주소 경로: .../favorite/.../folder/{공유 ID}. 앞부분(/v5/·/p/ 등)과 공유 ID 뒤의 경로는 상관없다.
 * 공유 ID는 대소문자를 가리지 않고 받아 소문자로 맞춘다 (33자리 이상은 받지 않는다)
 */
const LIST_PATH_RE = /^\/(?:[^/]+\/)*favorite\/(?:[^/]+\/)*folder\/([0-9A-Fa-f]{32})(?:\/.*)?$/;
/** naver.me Location 경로: /folder/{공유 ID} 또는 /detail-list/{공유 ID} 가 어딘가에 있으면 리스트 */
const LOCATION_PATH_RE = /\/(?:folder|detail-list)\/([0-9A-Fa-f]{32})(?=\/|$)/;
const SID_RE = /^[0-9]{1,20}$/;
// 제어 문자(C0·C1)와 보이지 않는 글자(U+200B~U+200F, U+202A~U+202E, U+2060~U+206F, BOM)는 지운다 (저장·표시용).
// DB의 public.naver_list_clean과 같은 글자다
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

/** 리스트 조회용 (pages.map.naver.com 모바일 페이지와 같은 요청) */
const BROWSER_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
/** naver.me 해석용. 모바일 User-Agent면 앱 이동 페이지를 줄 수 있어 데스크톱 브라우저로 묻는다 */
const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// ---------------------------------------------------------------- 링크

export type NaverLink = { kind: "share"; shareId: string } | { kind: "short"; url: string; code: string };

/** 공유 ID 형식 (32자리 소문자 16진수) */
export function isShareId(v: unknown): v is string {
  return typeof v === "string" && SHARE_ID_RE.test(v);
}

/** URL이고 계정 정보·포트가 없으면 URL, 아니면 null. allowHttp면 http도 받는다 (기본 포트만) */
function webUrl(raw: string, opts: { base?: string; allowHttp?: boolean } = {}): URL | null {
  let u: URL;
  try {
    u = opts.base ? new URL(raw, opts.base) : new URL(raw);
  } catch {
    return null;
  }
  const okProtocol = u.protocol === "https:" || (opts.allowHttp === true && u.protocol === "http:");
  if (!okProtocol || u.username || u.password || u.port) return null;
  return u;
}

/** 리스트 주소(map.naver.com·m.map.naver.com)에서 공유 ID(소문자). 리스트 주소가 아니면 null */
export function shareIdFromMapUrl(u: URL): string | null {
  if (!LIST_HOSTS.has(u.hostname)) return null;
  const m = LIST_PATH_RE.exec(u.pathname);
  return m ? m[1].toLowerCase() : null;
}

/**
 * 앱이 보낸 링크 해석. naver.me/{코드} 또는 map.naver.com·m.map.naver.com 리스트 주소만 받는다.
 * 앞뒤 공백을 빼고 500자까지. http는 https로 본다. 다른 호스트·형식이면 null (BAD_REQUEST)
 */
export function parseNaverListLink(raw: unknown): NaverLink | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  if (t === "" || Array.from(t).length > NAVER_LINK_MAX) return null;
  const u = webUrl(t, { allowHttp: true });
  if (!u) return null;
  if (u.hostname === "naver.me") {
    const code = u.pathname.replace(/^\/|\/$/g, "");
    if (!SHORT_CODE_RE.test(code)) return null;
    return { kind: "short", url: `https://naver.me/${code}`, code };
  }
  const shareId = shareIdFromMapUrl(u);
  return shareId ? { kind: "share", shareId } : null;
}

/**
 * naver.me 응답의 Location → 공유 ID(소문자). https이고 호스트가 map.naver.com·m.map.naver.com·pages.map.naver.com이며
 * 경로에 /folder/{공유 ID} 또는 /detail-list/{공유 ID}가 있어야 리스트다. 아니면 null (NOT_A_LIST)
 */
export function shareIdFromLocation(location: string, from: string): string | null {
  const u = webUrl(location.trim(), { base: from });
  if (!u || !LOCATION_HOSTS.has(u.hostname)) return null;
  const m = LOCATION_PATH_RE.exec(u.pathname);
  return m ? m[1].toLowerCase() : null;
}

/** 게시물 source_url (계약 고정 형식) */
export function listSourceUrl(shareId: string): string {
  return `https://map.naver.com/p/favorite/myPlace/folder/${shareId}`;
}

/** 게시물 post_key */
export function listPostKey(shareId: string): string {
  return `naver_list:${shareId}`;
}

/** 전체 목록 조회 경로 (미리보기용 map.naver.com/p/api/bookmark/shares 는 10곳만 줘서 쓰지 않는다) */
export function listApiUrl(shareId: string): string {
  return `https://pages.map.naver.com/save-pages/api/maps-bookmark/v3/shares/${shareId}/bookmarks?start=0&limit=5000&sort=lastUseTime&createIdNo=false`;
}

export function listApiHeaders(shareId: string): Record<string, string> {
  return {
    "User-Agent": BROWSER_UA,
    Referer: `https://pages.map.naver.com/save-pages/mobile/detail-list/${shareId}`,
    Accept: "application/json",
  };
}

/** 장소 하나의 네이버 지도 주소 */
export function naverPlaceUrl(sid: string): string {
  return `https://map.naver.com/p/entry/place/${sid}`;
}

// ---------------------------------------------------------------- 응답 해석

/** 가져올 수 있는 항목 (저장 값으로 정리한 것) */
export interface NaverListItem {
  sid: string;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
}

export interface ParsedNaverList {
  name: string;
  /** 리스트의 전체 항목 수 */
  total: number;
  /** 가져올 수 있는 항목 (리스트 순서 = 네이버 lastUseTime 최근순) */
  items: NaverListItem[];
  /** 영업 종료·주소만 저장한 항목·좌표 이상 등으로 뺀 수 */
  skipped: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 앞뒤 공백·제어 문자·짝 없는 서로게이트를 정리한 문자열. 문자열이 아니면 "" */
export function cleanText(v: unknown): string {
  if (typeof v !== "string") return "";
  // 짝 없는 서로게이트는 Postgres jsonb가 받지 않는다 (22P02로 리스트 전체가 실패). wellFormed가 U+FFFD로 바꾼 것을 지운다
  const s = wellFormed(v).replace(/\uFFFD/g, "");
  // 줄바꿈·탭은 띄어쓰기로, 그 밖의 제어 문자와 보이지 않는 글자는 지운다
  return s.replace(/\s+/g, " ").replace(CONTROL_RE, "").replace(/ {2,}/g, " ").trim();
}

function coord(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function inKorea(lat: number, lng: number): boolean {
  return lat >= KOREA_BOUNDS.minLat && lat <= KOREA_BOUNDS.maxLat && lng >= KOREA_BOUNDS.minLng && lng <= KOREA_BOUNDS.maxLng;
}

/** 항목 하나 → 저장 값. 가져오지 않는 항목이면 null */
export function toNaverListItem(raw: unknown): NaverListItem | null {
  if (!isObject(raw)) return null;
  if (raw.type !== "place" || raw.available !== true) return null;
  const sid = typeof raw.sid === "string" ? raw.sid.trim() : "";
  if (!SID_RE.test(sid)) return null;
  const name = cleanText(raw.name);
  const nameLen = Array.from(name).length;
  if (nameLen < 1 || nameLen > 200) return null;
  const lat = coord(raw.py);
  const lng = coord(raw.px);
  if (lat === null || lng === null || !inKorea(lat, lng)) return null;
  const address = truncate(cleanText(raw.address), 300);
  const category = truncate(cleanText(raw.mcidName), 50);
  return { sid, place_name: name, address: address === "" ? null : address, category: category === "" ? null : category, lat, lng };
}

/** 리스트 이름 → caption (1~100자, 비면 기본 이름) */
export function listName(raw: unknown): string {
  const t = truncate(cleanText(raw), NAVER_LIST_NAME_MAX);
  return t === "" ? NAVER_LIST_NAME_FALLBACK : t;
}

/** 네이버가 돌려준 오류 본문인지 (`{"statusCode":"400","apiErrorCode":1603,...}`) */
export function isNaverApiError(body: unknown): boolean {
  return isObject(body) && body.apiErrorCode !== undefined && body.apiErrorCode !== null;
}

/** 전체 목록 응답 → 리스트. 모양이 예상과 다르면 null (NAVER_FAILED) */
export function parseNaverList(body: unknown): ParsedNaverList | null {
  if (!isObject(body) || !isObject(body.folder) || !Array.isArray(body.bookmarkList)) return null;
  const items: NaverListItem[] = [];
  let skipped = 0;
  for (const raw of body.bookmarkList) {
    const item = toNaverListItem(raw);
    if (item) items.push(item);
    else skipped++;
  }
  return { name: listName(body.folder.name), total: body.bookmarkList.length, items, skipped };
}

/** 오류 로그용 모양 설명 (값은 남기지 않는다: 리스트 주인 정보가 들어 있다) */
export function describeShape(body: unknown): string {
  if (Array.isArray(body)) return "array";
  if (!isObject(body)) return typeof body;
  return `keys=${Object.keys(body).slice(0, 10).join(",")}`;
}

// ---------------------------------------------------------------- 고르기

/** 이미 저장한 장소 (중복 판정용) */
export interface SavedRef {
  post_id: string | null;
  naver_place_id: string | null;
  place_name: string;
  lat: number | null;
  lng: number | null;
}

/**
 * 이름 정규화 키: NFKC → 소문자 → 한글·영문 소문자·숫자·가나·한자·'+' 밖의 글자(공백·기호) 제거.
 * DB의 public.friend_name_key와 같은 규칙이다 (import_naver_list가 같은 함수로 판정한다).
 */
export function nameKey(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^0-9a-z+가-힣ㄱ-ㅎㅏ-ㅣぁ-ヿ一-龥]+/gu, "");
}

export interface ImportPlan {
  /** 이번에 저장할 항목 (상한 적용 뒤) */
  toImport: NaverListItem[];
  /** 이미 내 장소에 있는 수 */
  alreadySaved: number;
  /** 리스트 안에서 같은 sid가 다시 나온 수 (skipped에 더한다) */
  duplicates: number;
  /** 상한(한 번에 300곳, 게시물 하나에 500곳) 때문에 뺀 수 */
  truncated: number;
}

/**
 * 가져올 항목 고르기. import_naver_list와 같은 순서로 판정한다:
 * 리스트 안 같은 sid → 이미 저장(같은 naver_place_id, 또는 이름 키가 같고 100m 안. 이번에 넣을 곳 포함) → 상한.
 * postPlaceCount = 이미 이 리스트 게시물에 있는 장소 수.
 */
export function planImport(items: readonly NaverListItem[], saved: readonly SavedRef[], postPlaceCount: number): ImportPlan {
  const savedSids = new Set(saved.map((s) => s.naver_place_id).filter((s): s is string => typeof s === "string"));
  const byKey = new Map<string, Array<{ lat: number; lng: number }>>();
  const remember = (name: string, lat: number | null, lng: number | null) => {
    if (lat === null || lng === null) return;
    const k = nameKey(name);
    if (k === "") return;
    const list = byKey.get(k);
    if (list) list.push({ lat, lng });
    else byKey.set(k, [{ lat, lng }]);
  };
  for (const s of saved) remember(s.place_name, s.lat, s.lng);

  const room = Math.max(0, Math.min(NAVER_IMPORT_MAX, NAVER_POST_PLACES_MAX - postPlaceCount));
  const seen = new Set<string>();
  const toImport: NaverListItem[] = [];
  let alreadySaved = 0;
  let duplicates = 0;
  let truncated = 0;
  for (const item of items) {
    if (seen.has(item.sid)) {
      duplicates++;
      continue;
    }
    seen.add(item.sid);
    const k = nameKey(item.place_name);
    const near = k !== "" && (byKey.get(k) ?? []).some((p) => haversineMeters(p.lat, p.lng, item.lat, item.lng) <= NAVER_SAME_PLACE_M);
    if (savedSids.has(item.sid) || near) {
      alreadySaved++;
      continue;
    }
    if (toImport.length >= room) {
      truncated++;
      continue;
    }
    toImport.push(item);
    savedSids.add(item.sid);
    remember(item.place_name, item.lat, item.lng);
  }
  return { toImport, alreadySaved, duplicates, truncated };
}

/** RPC p_places 원소. 네이버 지도 링크는 DB가 sid로 만든다 */
export interface ImportPlaceInput extends NaverListItem {
  kakao_map_url: string;
}

/** 카카오 링크 (buildMapLinks와 같다). URL 상한(2,048자)을 넘으면 이름을 줄인다 */
export function importPlaceInput(item: NaverListItem): ImportPlaceInput {
  let kakao = buildMapLinks(item.place_name, item.address, item.lat, item.lng).kakao_map_url;
  if (kakao.length > 2048) kakao = buildMapLinks(truncate(item.place_name, 60), null, item.lat, item.lng).kakao_map_url;
  return { ...item, kakao_map_url: kakao };
}

// ---------------------------------------------------------------- 네이버 호출

export type NaverFailCode = "NOT_A_LIST" | "LIST_UNAVAILABLE" | "NAVER_FAILED";

/** 네이버 호출 실패. detail은 로그용 (상태 코드·본문 앞 200자, URL 제거). 호출한 쪽이 공유 ID·짧은 링크 코드를 다시 마스킹한다 */
export class NaverListError extends Error {
  code: NaverFailCode;
  detail: string;
  constructor(code: NaverFailCode, message: string, detail: string) {
    super(message);
    this.name = "NaverListError";
    this.code = code;
    this.detail = detail;
  }
}

/** 비정상 상태 코드(4xx·5xx)일 때만 쓴다: 상태 코드와 본문 앞 200자 (공유 ID·짧은 링크 코드는 가린다) */
function bodyDetail(status: number, text: string, secrets: Array<string | undefined>): string {
  return `HTTP ${status}: ${truncate(redact(text.replace(/\s+/g, " "), secrets), NAVER_LOG_BODY_MAX)}`;
}

/** 본문을 남기지 않는 설명 (정상 상태 응답에는 리스트 이름·주인 아이디가 들어 있을 수 있다): 길이와 앞 글자 모양만 */
function bodyShape(status: number, text: string): string {
  const head = text.trimStart().charAt(0);
  const shape = head === "{" ? "object" : head === "[" ? "array" : head === "<" ? "html" : head === "" ? "empty" : "text";
  return `HTTP ${status} len=${text.length} starts=${shape}`;
}

/**
 * 리스트 응답 상태 → 실패 코드. 4xx는 없거나 비공개. 5xx 중 500은 공유 ID 형식이 맞는데 없는 리스트에 네이버가 실제로 돌려준 값이라
 * (2026-12-06 확인) 없거나 비공개로 본다. 502·503·504와 그 밖의 5xx는 네이버 장애로 본다.
 */
export function listStatusCode(status: number): NaverFailCode {
  if (status >= 400 && status < 500) return "LIST_UNAVAILABLE";
  if (status === 500) return "LIST_UNAVAILABLE";
  return "NAVER_FAILED";
}

/** naver.me/{코드} → 공유 ID. 리다이렉트는 따라가지 않고 Location만 읽는다 */
export async function resolveShortLink(link: { url: string; code: string }, fetch: FetchLike, signal: AbortSignal): Promise<string> {
  const secrets = [link.code];
  let res: Response;
  try {
    res = await fetch(link.url, { method: "GET", redirect: "manual", headers: { "User-Agent": DESKTOP_UA, Accept: "text/html" }, signal });
  } catch (e) {
    throw new NaverListError("NAVER_FAILED", "naver.me 호출 실패", `naver.me ${errorName(e)}`);
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    const location = res.headers.get("location");
    if (!location) throw new NaverListError("NAVER_FAILED", "naver.me 응답에 Location 없음", `naver.me HTTP ${res.status} no location`);
    const shareId = shareIdFromLocation(location, link.url);
    if (!shareId) throw new NaverListError("NOT_A_LIST", "리스트 링크가 아님", `naver.me HTTP ${res.status} location=other`);
    return shareId;
  }
  const text = await res.text().catch(() => "");
  if (res.status >= 400 && res.status < 500) {
    throw new NaverListError("LIST_UNAVAILABLE", "naver.me 링크 없음", `naver.me ${bodyDetail(res.status, text, secrets)}`);
  }
  // 2xx 본문은 남기지 않는다 (다른 사람의 공유 페이지일 수 있다)
  const detail = res.status >= 500 ? bodyDetail(res.status, text, secrets) : bodyShape(res.status, text);
  throw new NaverListError("NAVER_FAILED", "naver.me 응답이 리다이렉트가 아님", `naver.me ${detail}`);
}

/**
 * 공유 ID → 전체 목록. 리다이렉트는 따라가지 않는다 (3xx = NAVER_FAILED).
 * 로그 detail: 4xx·5xx만 본문 앞 200자, 정상 상태 응답은 길이·모양만 (리스트 이름·주인 아이디가 들어 있다)
 */
export async function fetchNaverList(shareId: string, fetch: FetchLike, signal: AbortSignal): Promise<ParsedNaverList> {
  const secrets = [shareId];
  let res: Response;
  try {
    res = await fetch(listApiUrl(shareId), { method: "GET", redirect: "manual", headers: listApiHeaders(shareId), signal });
  } catch (e) {
    throw new NaverListError("NAVER_FAILED", "리스트 조회 실패", `list ${errorName(e)}`);
  }
  // redirect: manual이면 런타임에 따라 status 0(opaqueredirect)으로 올 수 있다
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400) || res.status === 0) {
    await res.body?.cancel().catch(() => {});
    throw new NaverListError("NAVER_FAILED", "리스트 조회가 리다이렉트됨", `list HTTP ${res.status} redirect`);
  }
  let text: string | null;
  try {
    text = await readBodyText(res, NAVER_BODY_MAX_BYTES);
  } catch (e) {
    throw new NaverListError("NAVER_FAILED", "리스트 응답을 읽지 못함", `list HTTP ${res.status} read ${errorName(e)}`);
  }
  if (text === null) throw new NaverListError("NAVER_FAILED", "리스트 응답이 너무 큼", `list HTTP ${res.status} body>${NAVER_BODY_MAX_BYTES}`);
  let body: unknown = undefined;
  try {
    body = JSON.parse(text);
  } catch {
    // 아래에서 상태로 판단
  }
  if (!res.ok) {
    const code = isNaverApiError(body) ? "LIST_UNAVAILABLE" : listStatusCode(res.status);
    throw new NaverListError(code, "리스트를 열 수 없음", `list ${bodyDetail(res.status, text, secrets)}`);
  }
  // 정상 상태인데 JSON이 아니면(중간에 잘림 등) 본문을 남기지 않는다
  if (body === undefined) throw new NaverListError("NAVER_FAILED", "리스트 응답이 JSON이 아님", `list ${bodyShape(res.status, text)} invalid-json`);
  if (isNaverApiError(body)) {
    const apiCode = (body as Record<string, unknown>).apiErrorCode;
    const shown = typeof apiCode === "number" || (typeof apiCode === "string" && /^[0-9]{1,6}$/.test(apiCode)) ? String(apiCode) : "?";
    throw new NaverListError("LIST_UNAVAILABLE", "리스트를 열 수 없음", `list HTTP ${res.status} apiErrorCode=${shown}`);
  }
  const parsed = parseNaverList(body);
  // 정상 모양이 아닐 때는 본문을 남기지 않는다 (리스트 주인 정보가 들어 있을 수 있다)
  if (!parsed) throw new NaverListError("NAVER_FAILED", "리스트 응답 형식이 다름", `list HTTP ${res.status} shape ${describeShape(body)}`);
  return parsed;
}

// ---------------------------------------------------------------- 분석 증거 (친구 겹침)

/**
 * 가져온 장소를 친구 겹침에 넣기 위한 서버 증거 기록 (service_role 전용 RPC naver_list_evidence).
 * 회원이 import_naver_list를 직접 불러 꾸며 낸 장소는 증거가 없어 겹침 비교에 들어가지 않는다 (analyze의 friend_place_evidence와 같은 이유).
 */
export interface NaverEvidenceSink {
  add(shareId: string, places: ReadonlyArray<Pick<NaverListItem, "place_name" | "address" | "lat" | "lng">>): Promise<void>;
}

export const EVIDENCE_TIMEOUT_MS = 5_000;

export function createNaverEvidenceSink(cfg: { supabaseUrl?: string | null; serviceRoleKey?: string; fetch: FetchLike }): NaverEvidenceSink | null {
  const base = cfg.supabaseUrl;
  const key = cfg.serviceRoleKey;
  if (!base || !key) return null;
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json", Accept: "application/json" };
  // 레거시 service_role 키는 JWT라 Authorization에도 싣는다 (_shared/store.ts와 같다)
  if (!key.startsWith("sb_")) headers.Authorization = `Bearer ${key}`;
  return {
    async add(shareId, places) {
      if (places.length === 0) return;
      const p_places = places.map((p) => ({ place_name: p.place_name, address: p.address, lat: p.lat, lng: p.lng }));
      const res = await cfg.fetch(`${base}/rest/v1/rpc/naver_list_evidence`, {
        method: "POST",
        headers,
        body: JSON.stringify({ p_share_id: shareId, p_places }),
        signal: AbortSignal.timeout(EVIDENCE_TIMEOUT_MS),
      });
      if (!res.ok) {
        // 본문은 남기지 않는다 (오류 문구에 입력 값이 들어갈 수 있다)
        await res.body?.cancel().catch(() => {});
        throw new Error(`naver_list_evidence HTTP ${res.status}`);
      }
      await res.body?.cancel().catch(() => {});
    },
  };
}
