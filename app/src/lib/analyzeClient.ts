/**
 * `analyze` Edge Function 클라이언트. 계약: docs/api-contract.md (그대로 따름)
 */

// ---- 계약 타입 (docs/api-contract.md 그대로) ----
export type Platform = 'youtube' | 'tiktok' | 'instagram';

export type AnalyzeErrorCode =
  | 'UNSUPPORTED_URL'
  | 'CAPTION_FETCH_FAILED'
  | 'LLM_FAILED'
  | 'BAD_REQUEST';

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

export interface AnalyzeSuccess {
  ok: true;
  platform: Platform;
  sourceUrl: string;
  caption: string;
  result: PlaceResult;
}

export interface AnalyzeFailure {
  ok: false;
  platform: Platform | null;
  error: { code: AnalyzeErrorCode; message: string };
}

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

function isAnalyzeResponse(body: unknown): body is AnalyzeResponse {
  if (typeof body !== 'object' || body === null) return false;
  const b = body as Record<string, unknown>;
  if (b.ok === true) return typeof b.result === 'object' && b.result !== null;
  if (b.ok === false) return typeof b.error === 'object' && b.error !== null;
  return false;
}

export async function analyze(url: string): Promise<AnalyzeOutcome> {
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

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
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
    if (isAnalyzeResponse(json)) return json;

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

export const PLATFORM_LABEL: Record<Platform, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
};

// ---- 오류 표시용 (순수 함수) ----
export type FailureCode = AnalyzeErrorCode | ClientErrorCode;

const ERROR_TITLE: Record<FailureCode, string> = {
  UNSUPPORTED_URL: '지원하지 않는 링크예요',
  BAD_REQUEST: '링크를 보내지 못했어요',
  CAPTION_FETCH_FAILED: '영상 캡션을 가져오지 못했어요',
  LLM_FAILED: '캡션을 분석하지 못했어요',
  CONFIG_MISSING: '앱 설정(Supabase 주소·키)이 비어 있어요',
  UNAUTHORIZED: '앱 설정(Supabase 키)을 확인하세요',
  TIMEOUT: '분석 시간이 너무 오래 걸렸어요',
  NETWORK_ERROR: '서버에 연결하지 못했어요',
  INVALID_RESPONSE: '서버 응답을 이해하지 못했어요',
};

/** 같은 요청을 다시 보내도 결과가 바뀌지 않는 오류 (입력이나 앱 설정을 고쳐야 함) */
const NON_RETRYABLE: ReadonlySet<FailureCode> = new Set<FailureCode>([
  'UNSUPPORTED_URL',
  'BAD_REQUEST',
  'CONFIG_MISSING',
  'UNAUTHORIZED',
]);

export function isRetryable(code: FailureCode): boolean {
  return !NON_RETRYABLE.has(code);
}

export function describeFailure(failure: AnalyzeFailure | ClientFailure): {
  title: string;
  message: string;
  code: FailureCode;
  retryable: boolean;
} {
  const code = failure.error.code;
  return {
    title: ERROR_TITLE[code] ?? '분석하지 못했어요',
    message: failure.error.message,
    code,
    retryable: isRetryable(code),
  };
}
