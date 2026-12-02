// analyze 계약(docs/api-contract.md)의 공통 타입과 에러.
// Deno/Node 양쪽에서 타입 제거만으로 실행되도록 enum·namespace·파라미터 프로퍼티를 쓰지 않는다.

export type Platform = "youtube" | "tiktok" | "instagram";

export type ErrorCode =
  | "BAD_REQUEST"
  | "UNSUPPORTED_URL"
  | "CAPTION_FETCH_FAILED"
  | "LLM_FAILED"
  | "RATE_LIMITED"
  | "AUTH_INVALID"
  /** 일시적으로 처리할 수 없음 (로그인 확인 불가, Instagram 수집 API 잔액 소진·호출 초과). 구버전 앱은 모르는 코드라 message와 "다시 시도"를 보여 준다 */
  | "SERVICE_UNAVAILABLE";

export const ERROR_STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  UNSUPPORTED_URL: 422,
  CAPTION_FETCH_FAILED: 502,
  LLM_FAILED: 502,
  RATE_LIMITED: 429,
  AUTH_INVALID: 401,
  SERVICE_UNAVAILABLE: 503,
};

export interface PlaceResult {
  place_name: string | null;
  address: string | null;
  category: string | null;
  recommended_menu: string[];
  mood: string | null;
  /**
   * 마감일 YYYY-MM-DD (KST 달력 날짜). 캡션에 숫자로 적힌 끝 날짜가 있을 때만 붙는다 (_shared/endsOn.ts).
   * 없으면 필드 자체를 생략한다 (구버전 응답·캐시와 같은 모양)
   */
  ends_on?: string;
  /** 마감 이유. ends_on 이 있을 때만 붙고, 이유를 알 수 없으면 null */
  ends_reason?: "popup" | "limited" | "seasonal" | null;
}

/** PlaceResult + 좌표 (Instagram 위치 태그와 이름이 맞을 때만 채움) */
export interface LocatedPlace extends PlaceResult {
  lat: number | null;
  lng: number | null;
}

/** 응답 places[] 의 한 항목: 좌표 + 지도 링크 (_shared/maps.ts) */
export interface Place extends LocatedPlace {
  naver_map_url: string;
  kakao_map_url: string;
}

/** 게시물에 달린 위치 태그 (현재 Instagram만 제공) */
export interface TaggedLocation {
  name: string;
  address: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
}

/** 수집기 결과: Claude에 보낼 캡션 + 구조화된 부가 정보 */
export interface CollectedPost {
  caption: string;
  location: TaggedLocation | null;
  /** 게시물 썸네일 (https만). 플랫폼 CDN 주소라 만료될 수 있음 (특히 Instagram) */
  thumbnailUrl: string | null;
}

/** https URL 문자열이면 그대로, 아니면 null (썸네일 등 외부 응답의 URL 검증용) */
export function httpsUrlOrNull(v: unknown): string | null {
  if (typeof v !== "string" || v.trim() === "") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** 외부 호출 주입용 fetch 타입 (테스트에서 가짜 fetch로 대체) */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * message: 사용자 응답 error.message에 실리는 설명 (외부 응답 본문·URL·키 금지)
 * detail:  로그에만 남기는 진단 정보 (외부 응답 본문, 예외 메시지 등. URL은 지우고 잘라서)
 */
export class AnalyzeError extends Error {
  code: ErrorCode;
  detail: string | undefined;
  /** 이 시간(초) 동안 같은 외부 API를 다시 부르지 않는다. 호출 자체가 거절된 경우(HikerAPI 402·429)만 */
  retryAfterSeconds: number | undefined;
  constructor(code: ErrorCode, message: string, detail?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "AnalyzeError";
    this.code = code;
    this.detail = detail;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** 기본 외부 호출 타임아웃(ms). Edge Function 실행 시간 제한 안에서 끝나도록 짧게 잡는다. */
export const DEFAULT_TIMEOUT_MS = 10_000;

/** 로그 detail 최대 길이 */
export const DETAIL_MAX = 300;

/** 코드포인트 기준으로 앞 n자 (이모지 서로게이트 쌍이 깨지지 않게) */
export function truncate(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length <= n ? s : chars.slice(0, n).join("");
}

export function charLength(s: string): number {
  return Array.from(s).length;
}

/** 문자열에서 URL을 지운다 (fetch 예외 메시지에 요청 URL·쿼리가 들어가는 경우 대비) */
export function stripUrls(s: string): string {
  return s.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s)"'<>]*/gi, "<url>");
}

/** 예외 → 로그용 안전한 한 줄 (URL 제거, 비밀값 마스킹, 길이 제한) */
export function safeDetail(e: unknown, secrets: Array<string | undefined> = []): string {
  const raw = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return redact(raw, secrets);
}

/** 외부 응답 본문 등 임의 문자열 → 로그용 (URL 제거, 비밀값 마스킹, 길이 제한) */
export function redact(s: string, secrets: Array<string | undefined> = []): string {
  let out = stripUrls(s);
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("***");
  }
  return truncate(out, DETAIL_MAX);
}

/** 예외 이름만 (TimeoutError, TypeError 등) — 사용자 메시지에 넣어도 안전 */
export function errorName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}
