// analyze 계약(docs/api-contract.md)의 공통 타입과 에러.
// Deno/Node 양쪽에서 타입 제거만으로 실행되도록 enum·namespace·파라미터 프로퍼티를 쓰지 않는다.

export type Platform = "youtube" | "tiktok" | "instagram";

export type ErrorCode =
  | "BAD_REQUEST"
  | "UNSUPPORTED_URL"
  | "CAPTION_FETCH_FAILED"
  | "LLM_FAILED";

export const ERROR_STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  UNSUPPORTED_URL: 422,
  CAPTION_FETCH_FAILED: 502,
  LLM_FAILED: 502,
};

export interface PlaceResult {
  place_name: string | null;
  address: string | null;
  category: string | null;
  recommended_menu: string[];
  mood: string | null;
}

/** 외부 호출 주입용 fetch 타입 (테스트에서 가짜 fetch로 대체) */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class AnalyzeError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "AnalyzeError";
    this.code = code;
  }
}

/** 기본 외부 호출 타임아웃(ms). Edge Function 실행 시간 제한 안에서 끝나도록 짧게 잡는다. */
export const DEFAULT_TIMEOUT_MS = 10_000;

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
