/**
 * `places` Edge Function 클라이언트 (장소 검색·추가·수정) — 순수 로직 + fetch 주입 (Node 테스트용)
 * 계약: docs/api-contract.md "장소 편집 — `places` 함수". 삭제는 함수를 거치지 않는다 (화면이 supabase-js 로 직접).
 */
import { parseRetryAfter } from './analyzeClient.ts';
import { toSavedPlace, type SavedPlace } from './myPosts.ts';
import { parseCourseBody, type CoursePlan, type CourseSlot, type Transport } from './course.ts';
import { parseParkingBody, type ParkingPoint, type ParkingSpot } from './parking.ts';
import { parseImportBody, parsePreviewBody, parseStatusBody, NAVER_LIST_STATUS_TIMEOUT_MS, type NaverListImport, type NaverListPreview } from './naverList.ts';

// ---- 계약 타입 ----
export type PlacesErrorCode =
  | 'BAD_REQUEST'
  | 'AUTH_REQUIRED'
  | 'NOT_FOUND'
  | 'LIMIT_EXCEEDED'
  | 'RATE_LIMITED'
  | 'SEARCH_FAILED'
  | 'CONFIG_MISSING'
  | 'SERVICE_UNAVAILABLE'
  // 네이버 지도 리스트 가져오기
  | 'NOT_A_LIST'
  | 'LIST_UNAVAILABLE'
  | 'NAVER_FAILED'
  /** 503: 관리자가 네이버 가져오기를 껐다 (app_settings naver_list.enabled = 0) */
  | 'NAVER_LIST_UNAVAILABLE';

/** 앱 쪽에서만 생기는 실패 (계약 형식의 응답을 못 받음) */
export type PlacesClientErrorCode =
  | 'NOT_DEPLOYED' // 계약 형식이 아닌 404 (서버에 places 함수가 아직 없음)
  | 'UNAUTHORIZED' // 계약 형식이 아닌 401/403 (앱 anon 키가 틀림)
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE';

export type PlacesFailureCode = PlacesErrorCode | PlacesClientErrorCode;

export interface PlacesFailure {
  ok: false;
  error: { code: PlacesFailureCode; message: string; httpStatus?: number };
  /** 429 응답의 Retry-After(초) */
  retryAfterSeconds?: number;
}

export interface SearchResult {
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number | null;
  lng: number | null;
}

export interface PlaceInput {
  place_name: string;
  address?: string;
  category?: string;
  lat?: number;
  lng?: number;
  recommended_menu?: string[];
  mood?: string;
}

export type SearchOutcome = { ok: true; results: SearchResult[] } | PlacesFailure;
export type PlaceOutcome = { ok: true; place: SavedPlace } | PlacesFailure;

/** nearby 기준 장소 */
export interface NearbyCenter {
  place_name: string;
  lat: number;
  lng: number;
}

/** nearby `saved` 한 개: 같은 사용자가 다른 게시물에 저장한 근처 장소 */
export interface NearbySaved {
  id: string;
  post_id: string;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number | null;
  lng: number | null;
  /** 기준 장소에서의 거리(m). 없거나 이상하면 null (거리 표시만 숨긴다) */
  distance_m: number | null;
}

/** nearby `suggestions` 한 개: 카카오 카테고리 검색 결과 + 거리 */
export interface NearbySuggestion extends SearchResult {
  distance_m: number | null;
}

export interface NearbyResult {
  /** 형식이 어긋나면 null (화면은 지금 보고 있는 장소 이름을 쓴다) */
  center: NearbyCenter | null;
  saved: NearbySaved[];
  suggestions: NearbySuggestion[];
}

export type NearbyOutcome = ({ ok: true } & NearbyResult) | PlacesFailure;

/** course action 결과 (계약 "코스 만들기 — course action") */
export type CourseOutcome = { ok: true; plan: CoursePlan } | PlacesFailure;

/** parking action 결과 (계약 "주차장 — parking action"). spots 는 points 순서와 같다 */
export type ParkingOutcome = { ok: true; spots: ParkingSpot[] } | PlacesFailure;

/** naver-list-preview·naver-list-import 결과 (계약 "네이버 지도 리스트 가져오기") */
export type NaverPreviewOutcome = { ok: true; list: NaverListPreview } | PlacesFailure;
export type NaverImportOutcome = ({ ok: true } & NaverListImport) | PlacesFailure;
/** naver-list-status 결과. 온보딩 입구를 보일지 정한다 */
export type NaverStatusOutcome = { ok: true; enabled: boolean } | PlacesFailure;

/** 코스에 반드시 넣고 남은 칸을 그 주변에서 채울 곳 (계약 "약속 장소 주변") */
export interface CourseAnchor {
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
}

/** 입력 상한 (계약: 저장과 같음) */
export const LIMITS = {
  query: 100,
  place_name: 200,
  address: 300,
  category: 50,
  mood: 100,
  menuCount: 20,
  menuItem: 100,
  /** 게시물당 장소 수 */
  placesPerPost: 20,
} as const;

/** 서버 카카오 검색 3초 + 사용자 확인 + 여유 */
export const PLACES_TIMEOUT_MS = 15_000;
/** 취향 문장을 넣은 course 요청 시간 상한 */
export const COURSE_TASTE_TIMEOUT_MS = 25_000;
/** 네이버 호출 8초 + 리스트 전체 읽기 + 여유 */
export const NAVER_PREVIEW_TIMEOUT_MS = 20_000;
/** 미리보기 + 최대 300곳 저장 RPC */
export const NAVER_IMPORT_TIMEOUT_MS = 40_000;
export const PLACES_NETWORK_RETRY_DELAYS_MS = [700, 2000];

export interface PlacesConfig {
  supabaseUrl: string | null | undefined;
  anonKey: string | null | undefined;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  /** NETWORK_ERROR 때 다시 보내기 전 대기 (search·update 만. add 는 중복 추가될 수 있어 다시 보내지 않는다) */
  networkRetryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function failure(code: PlacesFailureCode, message: string, httpStatus?: number): PlacesFailure {
  return { ok: false, error: httpStatus === undefined ? { code, message } : { code, message, httpStatus } };
}

const SERVER_CODES: ReadonlySet<string> = new Set<PlacesErrorCode>([
  'BAD_REQUEST',
  'AUTH_REQUIRED',
  'NOT_FOUND',
  'LIMIT_EXCEEDED',
  'RATE_LIMITED',
  'SEARCH_FAILED',
  'CONFIG_MISSING',
  'SERVICE_UNAVAILABLE',
  'NOT_A_LIST',
  'LIST_UNAVAILABLE',
  'NAVER_FAILED',
  'NAVER_LIST_UNAVAILABLE',
]);

/** 검색 결과 하나 → SearchResult. 이름이 없으면 null. 좌표는 둘 다 있을 때만 */
export function toSearchResult(raw: unknown): SearchResult | null {
  if (!isObject(raw)) return null;
  const place_name = str(raw.place_name);
  if (place_name === null) return null;
  let lat = num(raw.lat);
  let lng = num(raw.lng);
  if (lat === null || lng === null) lat = lng = null;
  return { place_name, address: str(raw.address), category: str(raw.category), lat, lng };
}

function distance(v: unknown): number | null {
  const n = num(v);
  return n !== null && n >= 0 ? n : null;
}

/** nearby `saved` 한 개 → NearbySaved. 게시물로 이동해야 하므로 id·post_id·이름이 없으면 null */
export function toNearbySaved(raw: unknown): NearbySaved | null {
  if (!isObject(raw)) return null;
  const base = toSearchResult(raw);
  const id = str(raw.id);
  const post_id = str(raw.post_id);
  if (base === null || id === null || post_id === null) return null;
  return { id, post_id, ...base, distance_m: distance(raw.distance_m) };
}

/** nearby `suggestions` 한 개 → NearbySuggestion. 이름이 없으면 null */
export function toNearbySuggestion(raw: unknown): NearbySuggestion | null {
  if (!isObject(raw)) return null;
  const base = toSearchResult(raw);
  if (base === null) return null;
  return { ...base, distance_m: distance(raw.distance_m) };
}

function toNearbyCenter(raw: unknown): NearbyCenter | null {
  if (!isObject(raw)) return null;
  const place_name = str(raw.place_name);
  const lat = num(raw.lat);
  const lng = num(raw.lng);
  return place_name !== null && lat !== null && lng !== null ? { place_name, lat, lng } : null;
}

/**
 * nearby 성공 본문 → NearbyResult. `saved`·`suggestions`가 배열이 아니면 null (INVALID_RESPONSE).
 * 항목 하나가 어긋나면 그 항목만 뺀다 (search 와 같은 기준).
 */
export function parseNearbyBody(body: Record<string, unknown>): NearbyResult | null {
  if (!Array.isArray(body.saved) || !Array.isArray(body.suggestions)) return null;
  return {
    center: toNearbyCenter(body.center),
    saved: body.saved.map(toNearbySaved).filter((x): x is NearbySaved => x !== null),
    suggestions: body.suggestions.map(toNearbySuggestion).filter((x): x is NearbySuggestion => x !== null),
  };
}

type Parsed = { kind: 'ok'; body: Record<string, unknown> } | { kind: 'fail'; failure: PlacesFailure };

export function createPlacesClient(config: PlacesConfig) {
  const timeoutMs = config.timeoutMs ?? PLACES_TIMEOUT_MS;
  const delays = config.networkRetryDelaysMs ?? PLACES_NETWORK_RETRY_DELAYS_MS;
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  /** accessToken 이 null 이면 Authorization 없이 apikey 만 보낸다 (비로그인으로 부를 수 있는 액션) */
  async function once(body: Record<string, unknown>, accessToken: string | null, callTimeoutMs = timeoutMs): Promise<Parsed> {
    if (!config.supabaseUrl || !config.anonKey) {
      return {
        kind: 'fail',
        failure: failure('CONFIG_MISSING', '.env 에 EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY 를 설정한 뒤 앱을 다시 빌드하세요.'),
      };
    }
    const endpoint = `${config.supabaseUrl.replace(/\/+$/, '')}/functions/v1/places`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), callTimeoutMs);
    try {
      const res = await config.fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          apikey: config.anonKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      if (isObject(json) && json.ok === true) return { kind: 'ok', body: json };
      if (isObject(json) && json.ok === false && isObject(json.error) && typeof json.error.code === 'string' && SERVER_CODES.has(json.error.code)) {
        const code = json.error.code as PlacesErrorCode;
        const message = typeof json.error.message === 'string' ? json.error.message : '';
        const f = failure(code, message, res.status);
        if (code === 'RATE_LIMITED') {
          const retryAfterSeconds = parseRetryAfter(res.headers.get('retry-after'));
          if (retryAfterSeconds !== undefined) f.retryAfterSeconds = retryAfterSeconds;
        }
        return { kind: 'fail', failure: f };
      }
      if (res.status === 404) {
        return { kind: 'fail', failure: failure('NOT_DEPLOYED', '서버에 장소 편집 기능이 아직 없어요.', 404) };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          kind: 'fail',
          failure: failure('UNAUTHORIZED', '앱을 업데이트한 뒤 다시 시도해 주세요.', res.status),
        };
      }
      return {
        kind: 'fail',
        failure: failure(
          'INVALID_RESPONSE',
          '잠시 후 다시 시도해 주세요.',
          res.status,
        ),
      };
    } catch {
      if (controller.signal.aborted) {
        return { kind: 'fail', failure: failure('TIMEOUT', `${callTimeoutMs / 1000}초 안에 응답이 없었어요.`) };
      }
      return { kind: 'fail', failure: failure('NETWORK_ERROR', '인터넷 연결을 확인해 주세요.') };
    } finally {
      clearTimeout(timer);
    }
  }

  async function call(body: Record<string, unknown>, accessToken: string | null, retryNetwork: boolean, callTimeoutMs = timeoutMs): Promise<Parsed> {
    if (!accessToken) {
      return { kind: 'fail', failure: failure('AUTH_REQUIRED', '로그인이 필요해요.') };
    }
    let r = await once(body, accessToken, callTimeoutMs);
    if (!retryNetwork) return r;
    for (const ms of delays) {
      if (r.kind === 'ok' || r.failure.error.code !== 'NETWORK_ERROR') break;
      await sleep(ms);
      r = await once(body, accessToken, callTimeoutMs);
    }
    return r;
  }

  function placeOutcome(r: Parsed): PlaceOutcome {
    if (r.kind === 'fail') return r.failure;
    const place = toSavedPlace(r.body.place);
    if (place === null || place.id === null) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
    return { ok: true, place };
  }

  return {
    async search(query: string, accessToken: string | null): Promise<SearchOutcome> {
      const r = await call({ action: 'search', query }, accessToken, true);
      if (r.kind === 'fail') return r.failure;
      if (!Array.isArray(r.body.results)) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
      return { ok: true, results: r.body.results.map(toSearchResult).filter((x): x is SearchResult => x !== null) };
    },
    async add(postId: string, place: PlaceInput, accessToken: string | null): Promise<PlaceOutcome> {
      return placeOutcome(await call({ action: 'add', postId, place }, accessToken, false));
    },
    async update(placeId: string, place: PlaceInput, accessToken: string | null): Promise<PlaceOutcome> {
      return placeOutcome(await call({ action: 'update', placeId, place }, accessToken, true));
    },
    /** 주변 추천 (읽기만 하므로 네트워크 오류는 짧게 다시 보낸다) */
    async nearby(placeId: string, accessToken: string | null): Promise<NearbyOutcome> {
      const r = await call({ action: 'nearby', placeId }, accessToken, true);
      if (r.kind === 'fail') return r.failure;
      const parsed = parseNearbyBody(r.body);
      if (parsed === null) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
      return { ok: true, ...parsed };
    },
    /** 코스 미리보기 (읽기만 하므로 네트워크 오류는 짧게 다시 보낸다. 카카오 호출이 여러 번이라 응답이 늦을 수 있다) */
    async course(
      placeIds: string[],
      slots: CourseSlot[],
      transport: Transport,
      accessToken: string | null,
      taste: string | null = null,
      anchor: CourseAnchor | null = null,
    ): Promise<CourseOutcome> {
      const body: Record<string, unknown> = { action: 'course', placeIds, slots, transport };
      if (anchor) body.anchor = anchor;
      if (taste) body.taste = taste;
      // 취향 문장(Claude 8초) + 카카오(칸마다 최대 6초)까지 기다린다
      const r = await call(body, accessToken, true, taste ? COURSE_TASTE_TIMEOUT_MS : timeoutMs);
      if (r.kind === 'fail') return r.failure;
      const plan = parseCourseBody(r.body);
      if (plan === null) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
      return { ok: true, plan };
    },
    /** 주차장 (읽기만 하므로 네트워크 오류는 짧게 다시 보낸다). 받은 개수가 points 와 다르면 INVALID_RESPONSE */
    async parking(points: ParkingPoint[], accessToken: string | null): Promise<ParkingOutcome> {
      const r = await call({ action: 'parking', points: points.map((p) => ({ lat: p.lat, lng: p.lng })) }, accessToken, true);
      if (r.kind === 'fail') return r.failure;
      const spots = parseParkingBody(r.body);
      if (spots === null || spots.length !== points.length) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
      return { ok: true, spots };
    },
    /**
     * 네이버 가져오기가 켜져 있는지 (서버 스위치). 비로그인이면 토큰 없이 부른다.
     * 온보딩 입구만 쓰므로 다시 보내지 않고 짧게(3초) 기다린다. 실패하면 화면이 입구를 숨긴다 (naverEntryVisible)
     */
    async naverListStatus(accessToken: string | null): Promise<NaverStatusOutcome> {
      const r = await once({ action: 'naver-list-status' }, accessToken, NAVER_LIST_STATUS_TIMEOUT_MS);
      if (r.kind === 'fail') return r.failure;
      const enabled = parseStatusBody(r.body);
      if (enabled === null) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
      return { ok: true, enabled };
    },
    /** 네이버 지도 리스트 미리보기 (읽기만 하므로 네트워크 오류는 짧게 다시 보낸다) */
    async naverListPreview(url: string, accessToken: string | null): Promise<NaverPreviewOutcome> {
      const r = await call({ action: 'naver-list-preview', url }, accessToken, true, NAVER_PREVIEW_TIMEOUT_MS);
      if (r.kind === 'fail') return r.failure;
      const list = parsePreviewBody(r.body);
      if (list === null) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
      return { ok: true, list };
    },
    /** 네이버 지도 리스트 가져오기. 저장이라 자동으로 다시 보내지 않는다 (한도를 쓰고, 화면에서 다시 누를 수 있다) */
    async naverListImport(url: string, accessToken: string | null): Promise<NaverImportOutcome> {
      const r = await call({ action: 'naver-list-import', url }, accessToken, false, NAVER_IMPORT_TIMEOUT_MS);
      if (r.kind === 'fail') return r.failure;
      const done = parseImportBody(r.body);
      if (done === null) return failure('INVALID_RESPONSE', '잠시 후 다시 시도해 주세요.');
      return { ok: true, ...done };
    },
  };
}

export type PlacesClient = ReturnType<typeof createPlacesClient>;

// EXPO_PUBLIC_* 는 빌드 시 인라인되므로 반드시 process.env.X 형태로 직접 접근해야 한다.
export const placesClient: PlacesClient = createPlacesClient({
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
  anonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
  fetch: (input, init) => fetch(input, init),
});

// ---- 로그인 토큰 ----
export interface PlacesAuthDeps {
  getAccessToken: () => Promise<string | null>;
  /** refreshSession() 후 새 access token (실패하면 null) */
  refreshAccessToken: () => Promise<string | null>;
}

/**
 * 현재 토큰으로 호출하고, AUTH_REQUIRED 면 세션을 새로 고쳐 한 번 더 호출한다.
 * (analyze 와 달리 로그아웃하지 않는다. 편집은 로그인이 필요하니 화면이 다시 로그인하라고 안내한다)
 */
export async function withPlacesAuth<T extends { ok: boolean }>(
  run: (accessToken: string | null) => Promise<T | PlacesFailure>,
  deps: PlacesAuthDeps,
): Promise<T | PlacesFailure> {
  const token = await safe(deps.getAccessToken);
  const first = await run(token);
  if (first.ok || !token || (first as PlacesFailure).error.code !== 'AUTH_REQUIRED') return first;
  const refreshed = await safe(deps.refreshAccessToken);
  return refreshed ? run(refreshed) : first;
}

async function safe(fn: () => Promise<string | null>): Promise<string | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

// ---- 오류 표시용 ----
const ERROR_TITLE: Record<PlacesFailureCode, string> = {
  BAD_REQUEST: '입력한 내용을 확인해 주세요',
  AUTH_REQUIRED: '로그인이 필요해요. 다시 로그인해 주세요',
  NOT_FOUND: '게시물이나 장소를 찾을 수 없어요',
  LIMIT_EXCEEDED: `게시물 하나에는 장소를 ${LIMITS.placesPerPost}곳까지 저장할 수 있어요`,
  RATE_LIMITED: '검색을 너무 많이 했어요',
  SEARCH_FAILED: '장소를 검색하지 못했어요',
  CONFIG_MISSING: '서버 설정이 비어 있어요',
  SERVICE_UNAVAILABLE: '잠시 후 다시 시도해 주세요',
  NOT_A_LIST: '리스트 링크가 아니에요',
  LIST_UNAVAILABLE: '리스트를 열 수 없어요',
  NAVER_FAILED: '네이버 지도에 연결하지 못했어요',
  NAVER_LIST_UNAVAILABLE: '지금은 네이버 리스트를 가져올 수 없어요',
  NOT_DEPLOYED: '장소 편집을 아직 쓸 수 없어요',
  UNAUTHORIZED: '서버가 요청을 거부했어요',
  TIMEOUT: '응답이 너무 늦어요',
  NETWORK_ERROR: '서버에 연결하지 못했어요',
  INVALID_RESPONSE: '서버 응답을 이해하지 못했어요',
};

/** 앱 문구를 우선하는 코드의 본문. 여기 없는 코드는 message 를 그대로 보여 준다 (RATE_LIMITED 는 다시 할 수 있는 때, BAD_REQUEST 는 어떤 칸이 문제인지 서버만 안다) */
const DEFAULT_MESSAGE: Partial<Record<PlacesFailureCode, string>> = {
  AUTH_REQUIRED: '내 장소 화면에서 카카오로 다시 로그인해 주세요.',
  CONFIG_MISSING: '서버 설정을 마친 뒤 다시 시도해 주세요.',
  NOT_FOUND: '이미 삭제됐을 수 있어요. 목록을 새로 고쳐 주세요.',
  LIMIT_EXCEEDED: '필요 없는 장소를 지운 뒤 다시 추가해 주세요.',
  SEARCH_FAILED: '잠시 후 다시 검색하거나, 이름과 주소를 직접 입력해 주세요.',
  NOT_DEPLOYED: '서버 업데이트가 끝나면 쓸 수 있어요.',
  SERVICE_UNAVAILABLE: '서버에 일시적인 문제가 있어요. 잠시 뒤 다시 시도해 주세요.',
  TIMEOUT: '잠시 후 다시 시도해 주세요.',
};

/** 서버 message 가 비었을 때의 본문 */
const FALLBACK_MESSAGE: Partial<Record<PlacesFailureCode, string>> = {
  RATE_LIMITED: '잠시 후 다시 검색해 주세요.',
  BAD_REQUEST: '입력한 내용을 확인한 뒤 다시 시도해 주세요.',
};

const NON_RETRYABLE: ReadonlySet<PlacesFailureCode> = new Set<PlacesFailureCode>([
  'BAD_REQUEST',
  'AUTH_REQUIRED',
  'NOT_FOUND',
  'LIMIT_EXCEEDED',
  'CONFIG_MISSING',
  'NOT_DEPLOYED',
  'UNAUTHORIZED',
]);

/** 화면 문구 (제목 + 본문). 대부분 앱 문구(해요체)를 쓰고, RATE_LIMITED·BAD_REQUEST·앱 자체 오류만 message 를 보여 준다 */
export function describePlacesFailure(f: PlacesFailure): { title: string; message: string; code: PlacesFailureCode; retryable: boolean } {
  const code = f.error.code;
  const message = f.error.message.trim();
  return {
    title: ERROR_TITLE[code] ?? '처리하지 못했어요',
    message: DEFAULT_MESSAGE[code] ?? (message !== '' ? message : (FALLBACK_MESSAGE[code] ?? '')),
    code,
    retryable: !NON_RETRYABLE.has(code),
  };
}

// ---- 편집 폼 (순수 함수) ----
export interface Coords {
  lat: number;
  lng: number;
}

/** 편집 시트의 입력 상태 */
export interface PlaceDraft {
  place_name: string;
  address: string;
  category: string;
  /** 추천 메뉴 (쉼표 구분 문자열) */
  menuText: string;
  mood: string;
  coords: Coords | null;
  /** 좌표를 얻었을 때의 이름·주소. 사용자가 이 둘을 바꾸면 좌표가 맞지 않으므로 보내지 않는다 */
  coordsFor: { place_name: string; address: string } | null;
}

export function emptyDraft(place_name = ''): PlaceDraft {
  return { place_name, address: '', category: '', menuText: '', mood: '', coords: null, coordsFor: null };
}

type PlaceLike = {
  place_name: string | null;
  address: string | null;
  category: string | null;
  recommended_menu?: string[];
  mood?: string | null;
  lat: number | null;
  lng: number | null;
};

export function draftFromPlace(p: PlaceLike): PlaceDraft {
  const place_name = p.place_name ?? '';
  const address = p.address ?? '';
  const coords = p.lat !== null && p.lng !== null ? { lat: p.lat, lng: p.lng } : null;
  return {
    place_name,
    address,
    category: p.category ?? '',
    menuText: (p.recommended_menu ?? []).join(', '),
    mood: p.mood ?? '',
    coords,
    coordsFor: coords ? { place_name: place_name.trim(), address: address.trim() } : null,
  };
}

/** 검색 결과를 골랐을 때: 이름·주소·카테고리·좌표를 채우고 메뉴·분위기는 그대로 둔다 */
export function applySearchResult(draft: PlaceDraft, r: SearchResult): PlaceDraft {
  const coords = r.lat !== null && r.lng !== null ? { lat: r.lat, lng: r.lng } : null;
  const address = r.address ?? '';
  return {
    ...draft,
    place_name: r.place_name,
    address,
    category: r.category ?? '',
    coords,
    coordsFor: coords ? { place_name: r.place_name.trim(), address: address.trim() } : null,
  };
}

/** "김치찌개, 계란말이,, " → ["김치찌개", "계란말이"] (쉼표·전각 쉼표·줄바꿈 구분, 중복 제거) */
export function parseMenu(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[,，、\n]/)) {
    const m = raw.trim();
    if (m !== '' && !out.includes(m)) out.push(m);
  }
  return out;
}

/** 지금 입력에 좌표를 실어도 되는지 (이름·주소가 좌표를 얻을 때와 같을 때만) */
export function draftCoords(draft: PlaceDraft): Coords | null {
  if (!draft.coords || !draft.coordsFor) return null;
  const sameName = draft.place_name.trim() === draft.coordsFor.place_name;
  const sameAddress = draft.address.trim() === draft.coordsFor.address;
  return sameName && sameAddress ? draft.coords : null;
}

/** 글자 수 = 코드 포인트 수 (서버·DB length() 와 같은 기준. 이모지 하나 = 1자) */
export function charCount(s: string): number {
  return [...s].length;
}

/**
 * 편집 상태 → 요청 PlaceInput. update 는 통째로 바꾸므로 빈 값이 아닌 필드를 모두 싣는다.
 * 입력 상한을 넘으면 화면 문구와 함께 실패.
 */
export function placeInputFromDraft(draft: PlaceDraft): { ok: true; input: PlaceInput } | { ok: false; message: string } {
  const place_name = draft.place_name.trim();
  const address = draft.address.trim();
  const category = draft.category.trim();
  const mood = draft.mood.trim();
  const menu = parseMenu(draft.menuText);

  if (place_name === '') return { ok: false, message: '장소 이름을 입력해 주세요.' };
  if (charCount(place_name) > LIMITS.place_name) return { ok: false, message: `장소 이름은 ${LIMITS.place_name}자까지 쓸 수 있어요.` };
  if (charCount(address) > LIMITS.address) return { ok: false, message: `주소는 ${LIMITS.address}자까지 쓸 수 있어요.` };
  if (charCount(category) > LIMITS.category) return { ok: false, message: `카테고리는 ${LIMITS.category}자까지 쓸 수 있어요.` };
  if (charCount(mood) > LIMITS.mood) return { ok: false, message: `분위기는 ${LIMITS.mood}자까지 쓸 수 있어요.` };
  if (menu.length > LIMITS.menuCount) return { ok: false, message: `추천 메뉴는 ${LIMITS.menuCount}개까지 넣을 수 있어요.` };
  if (menu.some((m) => charCount(m) > LIMITS.menuItem)) return { ok: false, message: `추천 메뉴 하나는 ${LIMITS.menuItem}자까지 쓸 수 있어요.` };

  const input: PlaceInput = { place_name };
  if (address) input.address = address;
  if (category) input.category = category;
  const coords = draftCoords(draft);
  if (coords) {
    input.lat = coords.lat;
    input.lng = coords.lng;
  }
  if (menu.length > 0) input.recommended_menu = menu;
  if (mood) input.mood = mood;
  return { ok: true, input };
}

/** 검색 결과를 바로 추가할 때의 PlaceInput */
export function placeInputFromSearchResult(r: SearchResult): PlaceInput {
  const result = placeInputFromDraft(applySearchResult(emptyDraft(), r));
  // 검색 결과는 서버가 준 값이라 상한을 넘을 일이 거의 없다. 넘으면 이름만이라도 (서버가 다시 검증)
  return result.ok ? result.input : { place_name: r.place_name };
}

/** 이름·주소·위치가 바뀌는지. 바뀌면 이 장소로 정한 약속이 끝난다 */
export function changesPlace(place: Pick<SavedPlace, 'place_name' | 'address' | 'lat' | 'lng'>, input: PlaceInput): boolean {
  return place.place_name !== input.place_name || (place.address || null) !== (input.address || null)
    || (place.lat ?? null) !== (input.lat ?? null) || (place.lng ?? null) !== (input.lng ?? null);
}

/** 검색어 확인: 앞뒤 공백 제거, 1~100자 */
export function checkSearchQuery(query: string): { ok: true; query: string } | { ok: false; message: string } {
  const q = query.trim();
  if (q === '') return { ok: false, message: '가게 이름을 입력해 주세요.' };
  if (charCount(q) > LIMITS.query) return { ok: false, message: `검색어는 ${LIMITS.query}자까지 쓸 수 있어요.` };
  return { ok: true, query: q };
}
