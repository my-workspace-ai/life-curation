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
export type ClientErrorCode = 'CONFIG_MISSING' | 'TIMEOUT' | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

export interface ClientFailure {
  ok: false;
  platform: null;
  error: { code: ClientErrorCode; message: string; httpStatus?: number };
}

export type AnalyzeOutcome = AnalyzeResponse | ClientFailure;

const TIMEOUT_MS = 30_000;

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

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return clientFailure('INVALID_RESPONSE', `서버 응답을 읽을 수 없어요 (HTTP ${res.status}).`, res.status);
    }
    if (!isAnalyzeResponse(json)) {
      return clientFailure('INVALID_RESPONSE', `예상하지 못한 응답 형식이에요 (HTTP ${res.status}).`, res.status);
    }
    return json;
  } catch (e) {
    if (controller.signal.aborted) {
      return clientFailure('TIMEOUT', '분석이 30초 안에 끝나지 않았어요.');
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
