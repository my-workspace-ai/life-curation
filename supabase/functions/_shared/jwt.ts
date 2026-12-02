// 사용자 access token 서명 검증 (ES256, Web Crypto). 외부 의존성 없이 Deno·Node에서 함께 동작한다.
// 공개키는 {SUPABASE_URL}/auth/v1/.well-known/jwks.json 에서 받아 인스턴스 메모리에 캐시한다.
// 여기서 판단할 수 없는 토큰(HS256, 모르는 kid, JWKS 장애, 다른 iss·aud)은 "unknown"으로 돌려주고 auth.ts가 GET /auth/v1/user 로 확인한다.
import { errorName, safeDetail } from "./types.ts";
import type { FetchLike } from "./types.ts";

/** 성공한 JWKS는 이 시간 동안 다시 받지 않는다 (Supabase 엣지 캐시 10분과 합쳐 폐기한 키는 최대 약 20분 통과) */
export const JWKS_TTL_MS = 10 * 60_000;
/** TTL이 지났는데 다시 받지 못하면 마지막으로 받은 키를 여기까지만 쓴다 (auth 장애 때도 로그인 회원이 저장할 수 있게) */
export const JWKS_STALE_MAX_MS = 60 * 60_000;
/** 모르는 kid 때문에 다시 받는 최소 간격 (위조 kid로 요청을 늘리지 못하게) */
export const JWKS_UNKNOWN_KID_INTERVAL_MS = 60_000;
/** 받기에 실패하면 이 시간 동안 다시 시도하지 않는다 */
export const JWKS_ERROR_BACKOFF_MS = 15_000;
export const JWKS_TIMEOUT_MS = 2_000;
/** JWKS 본문 상한. 실제 응답은 수 KB다 */
export const JWKS_MAX_BYTES = 64 * 1024;
/** exp·nbf 비교에 허용하는 시계 오차 */
export const CLOCK_LEEWAY_SECONDS = 30;

function base64UrlBytes(seg: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) return null;
  try {
    const bin = atob(seg.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (seg.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** base64url JSON 조각 → 객체. 객체가 아니면 null */
export function decodeJwtSegment(seg: string): Record<string, unknown> | null {
  const bytes = base64UrlBytes(seg);
  if (!bytes) return null;
  try {
    const obj: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return obj && typeof obj === "object" && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- JWKS

export type KeyLookup =
  | { status: "found"; key: CryptoKey }
  /** JWKS는 읽었지만 이 kid가 없다 */
  | { status: "unknown_kid" }
  | { status: "unavailable"; detail?: string };

export interface JwksSource {
  getKey(kid: string): Promise<KeyLookup>;
}

/** 본문을 상한까지만 읽는다. 넘으면 던진다 (Content-Length는 없거나 틀릴 수 있어 실제 바이트로 센다) */
async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`JWKS 본문이 ${maxBytes}바이트를 넘음`);
    }
    out += decoder.decode(value, { stream: true });
  }
}

/** JWKS 본문 → kid별 ES256 검증 키. 다른 종류의 키는 건너뛴다. 모양이 틀리면 던진다 (읽기 실패로 처리) */
export async function importJwks(body: unknown): Promise<Map<string, CryptoKey>> {
  const keys = (body as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys)) throw new Error("JWKS keys가 배열이 아님");
  const out = new Map<string, CryptoKey>();
  for (const raw of keys) {
    if (typeof raw !== "object" || raw === null) continue;
    const k = raw as Record<string, unknown>;
    if (k.kty !== "EC" || k.crv !== "P-256" || typeof k.kid !== "string" || k.kid === "") continue;
    if (k.alg !== undefined && k.alg !== "ES256") continue;
    if (k.use !== undefined && k.use !== "sig") continue;
    if (k.key_ops !== undefined && !(Array.isArray(k.key_ops) && k.key_ops.includes("verify"))) continue;
    if (k.d !== undefined) continue; // 개인키가 섞인 항목은 공개키로 믿지 않는다
    if (typeof k.x !== "string" || typeof k.y !== "string") continue;
    try {
      out.set(
        k.kid,
        await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: k.x, y: k.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]),
      );
    } catch {
      // 좌표가 깨진 키는 없는 것으로 본다
    }
  }
  return out;
}

/** Edge Function 인스턴스(isolate)마다 하나. 동시에 여러 요청이 와도 한 번만 받는다 */
export class CachedJwks implements JwksSource {
  private keys: Map<string, CryptoKey> | null = null;
  private loadedAt = -Infinity;
  private lastAttemptAt = -Infinity;
  private retryAfter = -Infinity;
  private lastError: string | undefined;
  private inflight: Promise<void> | null = null;

  private readonly url: string;
  private readonly fetch: FetchLike;
  private readonly nowMs: () => number;

  /** supabaseUrl: normalizeSupabaseUrl 결과 (끝 슬래시 없음) */
  constructor(supabaseUrl: string, fetch: FetchLike, nowMs: () => number = () => Date.now()) {
    this.url = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
    this.fetch = fetch;
    this.nowMs = nowMs;
  }

  async getKey(kid: string): Promise<KeyLookup> {
    if (this.nowMs() - this.loadedAt >= JWKS_TTL_MS) await this.refresh();
    let key = this.usableKeys()?.get(kid);
    if (!key && (this.inflight || this.nowMs() - this.lastAttemptAt >= JWKS_UNKNOWN_KID_INTERVAL_MS)) {
      await this.refresh();
      key = this.usableKeys()?.get(kid);
    }
    if (key) return { status: "found", key };
    return this.usableKeys() ? { status: "unknown_kid" } : { status: "unavailable", detail: this.lastError };
  }

  private usableKeys(): Map<string, CryptoKey> | null {
    return this.keys && this.nowMs() - this.loadedAt < JWKS_STALE_MAX_MS ? this.keys : null;
  }

  private refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    if (this.nowMs() < this.retryAfter) return Promise.resolve();
    this.inflight = this.load()
      .catch((e: unknown) => {
        this.retryAfter = this.nowMs() + JWKS_ERROR_BACKOFF_MS;
        this.lastError = `${errorName(e)}: ${safeDetail(e)}`;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  private async load(): Promise<void> {
    this.lastAttemptAt = this.nowMs();
    const res = await this.fetch(this.url, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`JWKS HTTP ${res.status}`);
    }
    this.keys = await importJwks(JSON.parse(await readLimited(res, JWKS_MAX_BYTES)));
    this.loadedAt = this.nowMs();
  }
}

// ---------------------------------------------------------------- 토큰 검증

export type JwtVerdict =
  | { status: "ok"; userId: string; isAnonymous: boolean }
  /** 확실히 잘못된 토큰 (서명 불일치, 만료, alg none 등) */
  | { status: "invalid"; message: string }
  /** 서명 키로 판단할 수 없음 → auth 서버에 확인 */
  | { status: "unknown"; message: string };

const invalid = (message: string): JwtVerdict => ({ status: "invalid", message });
const unknown = (message: string): JwtVerdict => ({ status: "unknown", message });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ES256 access token 검증. alg는 토큰이 아니라 이 코드가 정한다 (키는 ECDSA P-256 검증용으로만 가져온다) */
export async function verifyJwt(token: string, opts: { jwks: JwksSource; issuer: string; nowMs: number }): Promise<JwtVerdict> {
  const parts = token.split(".");
  if (parts.length !== 3) return invalid("JWT 형식이 아님");
  const header = decodeJwtSegment(parts[0]);
  const payload = decodeJwtSegment(parts[1]);
  if (!header || !payload) return invalid("JWT 해석 실패");
  const { alg, kid } = header;
  if (typeof alg !== "string" || alg.toLowerCase() === "none") return invalid("서명 없는 JWT");
  if (header.crit !== undefined) return invalid("지원하지 않는 JWT crit 헤더");
  if (alg !== "ES256") {
    // 공개키를 HMAC 비밀값처럼 쓰는 alg 혼동을 막는다: ES256 키의 kid로 다른 alg를 주장하면 위조다.
    // kid를 확인하려고 JWKS를 받는 것은 캐시로 제한된다. 그 밖의 alg는 여기서 검증하지 않는다
    if (typeof kid === "string" && (await opts.jwks.getKey(kid)).status === "found") return invalid("JWT alg가 서명 키와 다름");
    return unknown(`alg ${JSON.stringify(alg.slice(0, 20))} 은 서명 키로 확인하지 않음`);
  }
  if (typeof kid !== "string" || kid === "") return unknown("JWT kid 없음");
  const found = await opts.jwks.getKey(kid);
  if (found.status === "unknown_kid") return unknown("JWKS에 없는 kid");
  if (found.status === "unavailable") return unknown(`JWKS를 읽지 못함${found.detail ? ` (${found.detail})` : ""}`);

  const signature = base64UrlBytes(parts[2]);
  if (!signature || signature.length !== 64) return invalid("JWT 서명 길이 오류");
  const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, found.key, signature, data))) return invalid("JWT 서명 불일치");

  // 여기부터 payload는 우리 프로젝트 키로 서명된 값이다
  const now = opts.nowMs / 1000;
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return invalid("JWT exp 없음");
  if (payload.exp + CLOCK_LEEWAY_SECONDS <= now) return invalid("JWT 만료");
  if (payload.role !== "authenticated") return invalid("JWT role이 authenticated가 아님");
  // 서명은 맞는데 aud·iss가 다르면 서버 설정(JWT aud, 커스텀 도메인·로컬 스택) 차이일 수 있다 → 로컬에서 통과시키지 않고 auth 서버가 정한다.
  // 여기서 invalid로 하면 설정 실수 하나로 모든 회원이 로그아웃된다
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes("authenticated")) return unknown("JWT aud가 authenticated가 아님");
  if (payload.iss !== opts.issuer) return unknown("JWT iss가 다름");
  if (payload.nbf !== undefined && !(typeof payload.nbf === "number" && payload.nbf <= now + CLOCK_LEEWAY_SECONDS)) return unknown("JWT nbf 전");
  if (typeof payload.sub !== "string" || !UUID_RE.test(payload.sub)) return unknown("JWT sub가 uuid가 아님");
  return { status: "ok", userId: payload.sub, isAnonymous: payload.is_anonymous === true };
}
