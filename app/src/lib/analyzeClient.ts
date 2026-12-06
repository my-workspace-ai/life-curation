/**
 * `analyze` Edge Function 클라이언트. 계약: docs/api-contract.md (그대로 따름)
 */

// ---- 계약 타입 (docs/api-contract.md 그대로) ----
export type Platform = 'youtube' | 'tiktok' | 'instagram';
/**
 * 저장한 게시물의 출처 (analyze 응답에는 없다).
 * friend 는 친구 초대에서 저장해 원본 영상이 없다. naver_list 는 네이버 지도 리스트를 가져온 게시물이다
 * (caption = 리스트 이름, 썸네일 없음, source_url = 네이버 지도 리스트 주소)
 */
export type SavedPlatform = Platform | 'friend' | 'naver_list';

export type AnalyzeErrorCode =
  | 'UNSUPPORTED_URL'
  | 'CAPTION_FETCH_FAILED'
  | 'LLM_FAILED'
  | 'BAD_REQUEST'
  | 'RATE_LIMITED' // 429, 호출 한도 초과 (message에 언제 다시 할 수 있는지 들어 있음)
  | 'AUTH_INVALID'
  | 'SERVICE_UNAVAILABLE'; // 503, 일시적으로 처리할 수 없음 (message를 그대로 보여 준다)

export interface AnalyzeRequest {
  url: string;
}

export interface PlaceResult {
  place_name: string | null;
  address: string | null;
  category: string | null;
  recommended_menu: string[];
  mood: string | null;
}

/**
 * places[] 의 한 항목. 좌표는 Instagram 위치 태그와 이름이 맞을 때만.
 * 지도 링크는 서버가 항상 주지만, 구버전 서버이거나 허용 호스트가 아니면 null (버튼 숨김).
 */
export interface Place extends PlaceResult {
  lat: number | null;
  lng: number | null;
  naver_map_url: string | null;
  kakao_map_url: string | null;
}

/** 지도 버튼으로 열어도 되는 호스트 (서버 응답이 이상해도 엉뚱한 곳을 열지 않게) */
const MAP_HOSTS: Record<'naver_map_url' | 'kakao_map_url', string> = {
  naver_map_url: 'map.naver.com',
  kakao_map_url: 'map.kakao.com',
};

/** https URL 이면 그대로, 아니면 null (썸네일용. CDN 호스트가 다양해 호스트는 검사하지 않음) */
export function safeHttpsUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password ? v : null;
  } catch {
    return null;
  }
}

/** https 이고 지정 호스트일 때만 그대로, 아니면 null */
export function safeMapUrl(v: unknown, host: string): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname === host && !u.username && !u.password && !u.port ? v : null;
  } catch {
    return null;
  }
}

/** 저장 결과 (로그인 호출일 때만). existing: 이 사용자가 같은 sourceUrl 을 이미 저장해 둠 */
export interface SavedInfo {
  postId: string;
  existing: boolean;
}

export interface AnalyzeOptions {
  /** 로그인 사용자의 access token. 있으면 Authorization 에 싣고, 없으면 anon 키 (비로그인 → 저장 안 함) */
  accessToken?: string | null;
}

export interface AnalyzeSuccess {
  ok: true;
  platform: Platform;
  sourceUrl: string;
  caption: string;
  /** 게시물 썸네일 (https 만, 없거나 구버전 서버면 null). CDN 주소라 만료될 수 있어 로드 실패를 처리해야 한다 */
  thumbnailUrl: string | null;
  /** 캡션에서 찾은 장소들 (0개 이상). 구버전 서버 응답(result만)도 analyze()가 채워 준다 */
  places: Place[];
  /** 저장 결과. 비로그인·저장 실패·구버전 서버·형식 오류면 null */
  saved: SavedInfo | null;
  /** @deprecated 서버 호환용 (places[0]). 화면은 places 를 쓴다 */
  result?: PlaceResult;
}

export interface AnalyzeFailure {
  ok: false;
  platform: Platform | null;
  error: { code: AnalyzeErrorCode; message: string };
  /** 앱이 채움: 429 응답의 Retry-After(초). 숫자가 아니거나 없으면 undefined */
  retryAfterSeconds?: number;
}

/** Retry-After 헤더(초) → 숫자. HTTP-date 형식 등은 무시 */
export function parseRetryAfter(v: string | null | undefined): number | undefined {
  if (!v || !/^\s*\d+\s*$/.test(v)) return undefined;
  return Number(v.trim());
}

/** 이보다 오래 기다려야 하는 한도(일일·전체)는 "다시 시도" 버튼을 숨긴다 */
export const RETRY_AFTER_RETRYABLE_MAX_SECONDS = 3600;

export type AnalyzeResponse = AnalyzeSuccess | AnalyzeFailure;

// ---- 앱 쪽에서만 생기는 실패 (계약 밖, 서버 응답을 못 받은 경우) ----
export type ClientErrorCode =
  | 'CONFIG_MISSING' // .env 값 없음
  | 'UNAUTHORIZED' // 게이트웨이 401/403 (키가 틀렸거나 함수가 JWT 검증 중)
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'; // 계약 형식이 아닌 응답 (게이트웨이 504 HTML 등)

export interface ClientFailure {
  ok: false;
  platform: null;
  error: { code: ClientErrorCode; message: string; httpStatus?: number };
}

export type AnalyzeOutcome = AnalyzeResponse | ClientFailure;

/** 백엔드 Claude 타임아웃(20초) + 캡션 수집(최대 10초) + 여유 */
export const TIMEOUT_MS = 45_000;

// EXPO_PUBLIC_* 는 빌드 시 인라인되므로 반드시 process.env.X 형태로 직접 접근해야 한다.
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

function clientFailure(code: ClientErrorCode, message: string, httpStatus?: number): ClientFailure {
  return { ok: false, platform: null, error: { code, message, httpStatus } };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isAnalyzeResponse(body: unknown): body is AnalyzeResponse {
  if (!isObject(body)) return false;
  if (body.ok === true) return Array.isArray(body.places) || isObject(body.result);
  if (body.ok === false) return isObject(body.error);
  return false;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 서버 항목(또는 저장된 places 행) 하나 → Place (형식이 어긋난 필드는 null/빈 배열로). place_name 이 없으면 null */
export function toPlace(raw: unknown): Place | null {
  if (!isObject(raw)) return null;
  const place_name = str(raw.place_name);
  if (place_name === null) return null;
  const menu = Array.isArray(raw.recommended_menu)
    ? raw.recommended_menu.filter((m): m is string => typeof m === 'string' && m.trim() !== '')
    : [];
  let lat = num(raw.lat);
  let lng = num(raw.lng);
  if (lat === null || lng === null) lat = lng = null;
  return {
    place_name,
    address: str(raw.address),
    category: str(raw.category),
    recommended_menu: menu,
    mood: str(raw.mood),
    lat,
    lng,
    naver_map_url: safeMapUrl(raw.naver_map_url, MAP_HOSTS.naver_map_url),
    kakao_map_url: safeMapUrl(raw.kakao_map_url, MAP_HOSTS.kakao_map_url),
  };
}

export function isPlatform(v: unknown): v is Platform {
  return v === 'youtube' || v === 'tiktok' || v === 'instagram';
}

export function isSavedPlatform(v: unknown): v is SavedPlatform {
  return v === 'friend' || v === 'naver_list' || isPlatform(v);
}

/** 성공 응답의 각 필드를 화면이 믿고 쓸 수 있게 정규화 (형식이 어긋난 값은 빈 값으로) */
function normalizeSuccess(json: AnalyzeSuccess): AnalyzeSuccess | ClientFailure {
  const raw = json as unknown as Record<string, unknown>;
  if (!isPlatform(raw.platform)) {
    return clientFailure('INVALID_RESPONSE', '예상하지 못한 응답 형식이에요 (platform).');
  }
  return {
    ...json,
    sourceUrl: typeof raw.sourceUrl === 'string' ? raw.sourceUrl : '',
    caption: typeof raw.caption === 'string' ? raw.caption : '',
    thumbnailUrl: safeHttpsUrl(raw.thumbnailUrl),
    places: placesOf(raw),
    saved: savedOf(raw.saved),
  };
}

/** 응답 saved → SavedInfo. 형식이 어긋나면 null */
export function savedOf(v: unknown): SavedInfo | null {
  if (!isObject(v)) return null;
  const postId = str(v.postId);
  if (postId === null || typeof v.existing !== 'boolean') return null;
  return { postId, existing: v.existing };
}

/**
 * 성공 응답의 장소 목록. places 가 있으면 그것을, 없으면(구버전 서버) result 를 1개짜리 목록으로.
 * 이름 없는 항목은 뺀다 → 화면은 places.length === 0 이면 "장소 없음".
 */
export function placesOf(body: { places?: unknown; result?: unknown }): Place[] {
  const list = Array.isArray(body.places) ? body.places : body.result !== undefined ? [body.result] : [];
  return list.map(toPlace).filter((p): p is Place => p !== null);
}

export async function analyze(url: string, opts: AnalyzeOptions = {}): Promise<AnalyzeOutcome> {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return clientFailure(
      'CONFIG_MISSING',
      '.env 에 EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY 를 설정한 뒤 앱을 다시 빌드하세요.',
    );
  }

  const endpoint = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/analyze`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const body: AnalyzeRequest = { url };
  const bearer = opts.accessToken ? opts.accessToken : SUPABASE_ANON_KEY;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
        apikey: SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await res.text();
    let json: unknown = undefined;
    try {
      json = JSON.parse(text);
    } catch {
      // JSON 이 아님 (게이트웨이 HTML 등) → 아래에서 처리
    }
    if (isAnalyzeResponse(json)) {
      if (json.ok) return normalizeSuccess(json);
      const retryAfterSeconds = json.error.code === 'RATE_LIMITED' ? parseRetryAfter(res.headers.get('retry-after')) : undefined;
      return retryAfterSeconds === undefined ? json : { ...json, retryAfterSeconds };
    }

    if (res.status === 401 || res.status === 403) {
      return clientFailure(
        'UNAUTHORIZED',
        `서버가 요청을 거부했어요 (HTTP ${res.status}). .env 의 EXPO_PUBLIC_SUPABASE_URL·EXPO_PUBLIC_SUPABASE_ANON_KEY 가 같은 프로젝트 값인지, analyze 함수가 --no-verify-jwt 로 배포됐는지 확인하세요.`,
        res.status,
      );
    }
    return clientFailure(
      'INVALID_RESPONSE',
      json === undefined
        ? `서버 응답을 읽을 수 없어요 (HTTP ${res.status}).`
        : `예상하지 못한 응답 형식이에요 (HTTP ${res.status}).`,
      res.status,
    );
  } catch (e) {
    if (controller.signal.aborted) {
      return clientFailure('TIMEOUT', `분석이 ${TIMEOUT_MS / 1000}초 안에 끝나지 않았어요.`);
    }
    return clientFailure('NETWORK_ERROR', `네트워크 오류: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

export const PLATFORM_LABEL: Record<SavedPlatform, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  friend: '친구',
  naver_list: '네이버 지도',
};

// ---- 오류 표시용 (순수 함수) ----
export type FailureCode = AnalyzeErrorCode | ClientErrorCode;

const ERROR_TITLE: Record<FailureCode, string> = {
  UNSUPPORTED_URL: '지원하지 않는 링크예요',
  BAD_REQUEST: '링크를 보내지 못했어요',
  CAPTION_FETCH_FAILED: '영상 캡션을 가져오지 못했어요',
  LLM_FAILED: '캡션을 분석하지 못했어요',
  RATE_LIMITED: '잠시 후 다시 시도해 주세요',
  AUTH_INVALID: '로그인이 만료됐어요. 다시 로그인해 주세요',
  SERVICE_UNAVAILABLE: '분석하지 못했어요',
  CONFIG_MISSING: '앱 설정(Supabase 주소·키)이 비어 있어요',
  UNAUTHORIZED: '앱 설정(Supabase 키)을 확인하세요',
  TIMEOUT: '분석 시간이 너무 오래 걸렸어요',
  NETWORK_ERROR: '서버에 연결하지 못했어요',
  INVALID_RESPONSE: '서버 응답을 이해하지 못했어요',
};

/**
 * 사용자가 다음에 할 일 (오류 화면 본문). null 이면 서버·클라이언트 메시지를 그대로 보여 준다.
 * RATE_LIMITED 는 서버 메시지가 언제 다시 할 수 있는지 알려 주고, 설정 오류는 개발자용 안내가 필요하다.
 */
const ERROR_HINT: Record<FailureCode, string | null> = {
  UNSUPPORTED_URL: 'YouTube 쇼츠, Instagram 릴스, TikTok 영상 링크만 분석할 수 있어요.',
  BAD_REQUEST: '영상 앱에서 링크를 다시 복사해 붙여 넣어 주세요.',
  CAPTION_FETCH_FAILED: '비공개이거나 삭제된 영상일 수 있어요. 잠시 뒤 다시 시도하거나 다른 영상으로 해 보세요.',
  LLM_FAILED: '잠시 뒤 다시 시도해 주세요.',
  RATE_LIMITED: null,
  AUTH_INVALID: '내 장소에서 카카오로 다시 로그인해 주세요.',
  SERVICE_UNAVAILABLE: null,
  CONFIG_MISSING: null,
  UNAUTHORIZED: null,
  TIMEOUT: '서버가 붐비고 있을 수 있어요. 잠시 뒤 다시 시도해 주세요.',
  NETWORK_ERROR: '인터넷 연결을 확인한 뒤 다시 시도해 주세요.',
  INVALID_RESPONSE: '잠시 뒤 다시 시도해 주세요.',
};

/** 같은 요청을 다시 보내도 결과가 바뀌지 않는 오류 (입력이나 앱 설정을 고쳐야 함) */
const NON_RETRYABLE: ReadonlySet<FailureCode> = new Set<FailureCode>([
  'UNSUPPORTED_URL',
  'BAD_REQUEST',
  'CONFIG_MISSING',
  'UNAUTHORIZED',
  // 같은 토큰으로는 다시 해도 같다. 공유 화면이 세션 갱신 → 비로그인 재시도를 자동으로 한다 (analyzeWithAuth.ts)
  'AUTH_INVALID',
]);

export function isRetryable(code: FailureCode): boolean {
  return !NON_RETRYABLE.has(code);
}

export function describeFailure(failure: AnalyzeFailure | ClientFailure): {
  title: string;
  /** 서버·클라이언트 원문 메시지 (로그·개발용) */
  message: string;
  /** 화면 본문: 사용자가 다음에 할 일 */
  hint: string;
  code: FailureCode;
  retryable: boolean;
} {
  const code = failure.error.code;
  const retryAfter = 'retryAfterSeconds' in failure ? failure.retryAfterSeconds : undefined;
  // RATE_LIMITED: 시간 한도(1시간 이내)는 다시 시도 가능, 일일·전체 한도(더 김)는 오늘은 소용없음
  const longWait = code === 'RATE_LIMITED' && retryAfter !== undefined && retryAfter > RETRY_AFTER_RETRYABLE_MAX_SECONDS;
  return {
    title: ERROR_TITLE[code] ?? '분석하지 못했어요',
    message: failure.error.message,
    hint: ERROR_HINT[code] ?? failure.error.message,
    code,
    retryable: isRetryable(code) && !longWait,
  };
}
