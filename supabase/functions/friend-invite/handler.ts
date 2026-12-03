// friend-invite Edge Function: 초대 페이지(web/poll/public/f.html)가 초대 코드로 초대한 사람의 이름과 장소를 읽는다.
// API 문서: docs/api-contract.md "초대 페이지 조회". 로그인 없이 부르며 무엇을 보일지는 DB(friend_public_invite)가 판단한다.
// 코드는 POST 본문으로만 받는다. 로그에는 코드·이름·장소·IP를 남기지 않고 조회한 사실을 저장하지 않는다 (호출 제한 카운터만).
import { readBodyText } from "../_shared/body.ts";
import { hashBucket, ipBucket, kstWindows } from "../_shared/guard.ts";
import type { AnalyzeStore } from "../_shared/guard.ts";
import { normalizeSupabaseUrl } from "../_shared/supabase.ts";
import { errorName, safeDetail } from "../_shared/types.ts";
import type { FetchLike } from "../_shared/types.ts";
import { normalizeWebBase, publicIp } from "../polls/handler.ts";

export const VIEW_PER_IP_HOUR = 120;
export const BODY_MAX_BYTES = 1024;
const RPC_TIMEOUT_MS = 8_000;
/** 앱과 페이지의 코드 형식. 줄표는 빼고 확인한다 */
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{16}$/;
const RETRY = "잠시 후 다시 시도해 주세요";
const STATUS = { BAD_REQUEST: 400, FORBIDDEN: 403, NOT_FOUND: 404, RATE_LIMITED: 429, CONFIG_MISSING: 500, SERVICE_UNAVAILABLE: 503 } as const;
type Code = keyof typeof STATUS;

export interface FriendInviteDeps {
  fetch: FetchLike;
  supabaseUrl?: string | undefined;
  serviceRoleKey?: string | undefined;
  /** 초대 페이지 주소. 투표 페이지와 같은 Worker다 */
  webBaseUrl?: string | undefined;
  /** ANALYZE_IP_SALT. 없으면 IP를 되돌릴 수 있는 해시가 되므로 조회하지 않는다 */
  ipSalt?: string | undefined;
  store?: AnalyzeStore | null;
  now?: () => Date;
  log?: (line: string) => void;
}

const HEADERS: Record<string, string> = {
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Cache-Control": "no-store",
  Vary: "Origin",
  "X-Robots-Tag": "noindex, nofollow",
};

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** RPC 응답에서 정한 값만 꺼낸다. 쓸 수 없는 초대거나 장소가 없으면 null */
export function toPublicInvite(raw: unknown): { nickname: string; places: Obj[] } | null {
  if (!isObject(raw) || typeof raw.nickname !== "string" || !Array.isArray(raw.places)) return null;
  const places: Obj[] = [];
  for (const p of raw.places.slice(0, 5)) {
    if (!isObject(p)) continue;
    const name = str(p.place_name);
    const naver = str(p.naver_map_url);
    const kakao = str(p.kakao_map_url);
    if (!name || !naver?.startsWith("https://map.naver.com/") || !kakao?.startsWith("https://map.kakao.com/")) continue;
    places.push({ place_name: name, area: str(p.area), category: str(p.category), naver_map_url: naver, kakao_map_url: kakao });
  }
  return places.length > 0 ? { nickname: raw.nickname, places } : null;
}

export async function handleFriendInvite(req: Request, deps: FriendInviteDeps): Promise<Response> {
  const base = normalizeWebBase(deps.webBaseUrl);
  const origin = req.headers.get("origin");
  const allowed = origin !== null && base !== null && new URL(base).origin === origin;
  const send = (status: number, body: unknown, extra: Record<string, string> = {}) =>
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { ...HEADERS, ...(allowed ? { "Access-Control-Allow-Origin": origin } : {}), ...(body === null ? {} : { "Content-Type": "application/json; charset=utf-8" }), ...extra },
    });
  const fail = (code: Code, message: string, extra?: Record<string, string>) => send(STATUS[code], { ok: false, error: { code, message } }, extra);
  const log = deps.log ?? ((l: string) => console.log(l));
  const secrets = [deps.serviceRoleKey, deps.ipSalt];
  const notFound = () => fail("NOT_FOUND", "초대를 찾을 수 없어요");

  if (req.method === "OPTIONS") return send(204, null);
  if (req.method !== "POST") return fail("BAD_REQUEST", "POST만 지원합니다");
  // 다른 사이트가 방문자 브라우저로 조회하지 못하게 한다 (브라우저가 아닌 호출은 Origin이 없다)
  if (origin !== null && !allowed) return fail("FORBIDDEN", "이 주소에서는 조회할 수 없어요");
  const url = normalizeSupabaseUrl(deps.supabaseUrl);
  const key = deps.serviceRoleKey;
  if (!url || !key || !base || !deps.ipSalt) {
    log("[friend-invite] error=CONFIG_MISSING");
    return fail("CONFIG_MISSING", "서버 설정이 없습니다");
  }
  const text = await readBodyText(req, BODY_MAX_BYTES).catch(() => "");
  if (text === null) return fail("BAD_REQUEST", "요청이 너무 큽니다");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("BAD_REQUEST", "요청 body가 올바른 JSON이 아닙니다");
  }
  const raw = isObject(body) ? body.code : null;
  const code = typeof raw === "string" ? raw.replace(/-/g, "").toUpperCase() : "";

  if (deps.store) {
    const w = kstWindows((deps.now ?? (() => new Date()))());
    try {
      const hit = await deps.store.consumeQuota([{ key: `invite-view:ip:${await hashBucket(ipBucket(publicIp(req)), deps.ipSalt)}:h:${w.hourId}`, limit: VIEW_PER_IP_HOUR, ttlSeconds: 2 * 3600 }]);
      if (hit > 0) return fail("RATE_LIMITED", "요청이 너무 많아요. 나중에 다시 열어 주세요", { "Retry-After": String(w.untilNextHour) });
    } catch (e) {
      // 코드는 80비트라 추측할 수 없으므로 카운터 장애일 때는 통과시킨다
      log(`[friend-invite] quota=error detail=${JSON.stringify(safeDetail(e, secrets))}`);
    }
  }
  if (!CODE_RE.test(code)) return notFound();

  try {
    const res = await deps.fetch(`${url}/rest/v1/rpc/friend_public_invite`, {
      method: "POST",
      headers: { apikey: key, ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }), "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ p_code: code }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) {
      // 오류 본문에는 입력이 섞일 수 있어 상태와 오류 코드만 남긴다
      const pg = /"code"\s*:\s*"([A-Za-z0-9_]{1,20})"/.exec(await res.text().catch(() => ""))?.[1] ?? "";
      log(`[friend-invite] error=SERVICE_UNAVAILABLE status=${res.status} ${pg}`);
      return fail("SERVICE_UNAVAILABLE", RETRY);
    }
    const invite = toPublicInvite(await res.json());
    return invite ? send(200, { ok: true, ...invite }) : notFound();
  } catch (e) {
    log(`[friend-invite] error=SERVICE_UNAVAILABLE ${errorName(e)}`);
    return fail("SERVICE_UNAVAILABLE", RETRY);
  }
}
