// friend-alerts Edge Function: 저녁에 겹침 알림을 Expo 푸시로 보낸다. 계약: docs/api-contract.md "겹침 알림".
// pg_cron이 전용 시크릿(x-friend-alert-secret)으로 부른다. 무엇을 보낼지·시간·중복 방지는 DB(friend_alert_*)가 판단한다.
// 시크릿이 없거나 다르면 404 (꺼진 것과 구분하지 않는다). 로그에는 수만 남기고 토큰·회원·장소는 남기지 않는다.
import type { FetchLike } from "../_shared/types.ts";
import { normalizeSupabaseUrl } from "../_shared/supabase.ts";

export const EXPO_SEND_ENDPOINT = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_ENDPOINT = "https://exp.host/--/api/v2/push/getReceipts";
export const MIN_SECRET_LENGTH = 32;
/** Expo 한 요청 상한 */
export const BATCH_SIZE = 100;
/** 한 번 실행에서 비교하는 회원 수와 보내는 묶음 수. 나머지는 20분 뒤 실행이 맡는다 */
export const MAX_PREPARE = 300;
export const MAX_BATCHES = 10;
const RPC_TIMEOUT_MS = 10_000;
const EXPO_TIMEOUT_MS = 15_000;
/** 비교에 쓰는 시간. 발송 시간을 남긴다 */
const PREPARE_BUDGET_MS = 40_000;
/** 늦게 도착하지 않게 세 시간 뒤에는 버린다 */
const TTL_SECONDS = 3 * 3_600;

export interface FriendAlertDeps {
  fetch: FetchLike;
  supabaseUrl?: string | undefined;
  serviceRoleKey?: string | undefined;
  secret?: string | undefined;
  /** Expo 액세스 토큰 (Enhanced Push Security를 켰을 때) */
  expoAccessToken?: string | undefined;
  log?: (line: string) => void;
  nowMs?: () => number;
}

interface Claimed {
  id: string;
  token: string;
  count: number;
  pairId: string | null;
}

type Status = "sent" | "retry" | "failed" | "done" | "gone";
interface Result {
  id: string;
  status: Status;
  ticket?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 길이와 내용이 다른 시각에 끝나지 않게 해시끼리 비교한다 */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** 잠금 화면에 친구 이름과 장소 이름을 넣지 않는다 (수만) */
export function pushMessage(c: Claimed): Record<string, unknown> {
  return {
    to: c.token,
    title: "둘 다 찜한 곳이 생겼어요",
    body: `친구와 함께 저장한 곳이 ${c.count}곳 있어요. 시들기 전에 이야기해 보세요.`,
    data: { url: c.pairId ? `lifecuration://friends/${c.pairId}` : "lifecuration://friends" },
    ttl: TTL_SECONDS,
    // 결과를 알 수 없어 다시 보내도 화면에는 하나만 남는다
    collapseId: "friend-overlap",
  };
}

export function parseClaims(raw: unknown): Claimed[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v) =>
    isObject(v) && typeof v.id === "string" && typeof v.token === "string" && typeof v.count === "number" && v.count > 0
      ? [{ id: v.id, token: v.token, count: v.count, pairId: typeof v.pair_id === "string" ? v.pair_id : null }]
      : []
  );
}

/** Expo 티켓 하나 → 결과 */
export function ticketResult(id: string, ticket: unknown): Result {
  if (isObject(ticket) && ticket.status === "ok" && typeof ticket.id === "string") return { id, status: "sent", ticket: ticket.id };
  return { id, status: errorStatus(ticket) };
}

function errorStatus(v: unknown): Status {
  const code = isObject(v) && isObject(v.details) ? v.details.error : null;
  if (code === "DeviceNotRegistered") return "gone";
  return code === "MessageRateExceeded" ? "retry" : "failed";
}

export async function handleFriendAlerts(req: Request, deps: FriendAlertDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const nowMs = deps.nowMs ?? (() => Date.now());
  const off = () => new Response("not found", { status: 404 });
  const base = normalizeSupabaseUrl(deps.supabaseUrl);
  const given = req.headers.get("x-friend-alert-secret") ?? "";
  if (req.method !== "POST" || !deps.secret || deps.secret.length < MIN_SECRET_LENGTH || !base || !deps.serviceRoleKey) return off();
  if (!(await sameSecret(given, deps.secret))) return off();

  const rpc = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const res = await deps.fetch(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: deps.serviceRoleKey!, Authorization: `Bearer ${deps.serviceRoleKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${name} HTTP ${res.status}`);
    const text = await res.text();
    return text === "" ? null : JSON.parse(text);
  };
  const expo = (url: string, body: unknown): Promise<Response> =>
    deps.fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(deps.expoAccessToken ? { Authorization: `Bearer ${deps.expoAccessToken}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
    });

  /** 한 묶음을 보낸다. 요청 자체가 거절되면(다른 프로젝트의 토큰이 섞임 등) 나눠 보내 나머지를 살린다 */
  const send = async (items: Claimed[]): Promise<Result[]> => {
    let res: Response;
    try {
      res = await expo(EXPO_SEND_ENDPOINT, items.map(pushMessage));
    } catch {
      return items.map((c) => ({ id: c.id, status: "retry" }));
    }
    if (res.status === 429 || res.status >= 500) return items.map((c) => ({ id: c.id, status: "retry" }));
    if (!res.ok) {
      log(`[friend-alerts] send status=${res.status} size=${items.length}`);
      // 인증 거절은 나눠도 같다
      if (items.length === 1 || res.status === 401 || res.status === 403) return items.map((c) => ({ id: c.id, status: "failed" }));
      const half = Math.ceil(items.length / 2);
      return [...(await send(items.slice(0, half))), ...(await send(items.slice(half)))];
    }
    let data: unknown;
    try {
      data = ((await res.json()) as { data?: unknown } | null)?.data;
    } catch {
      data = null;
    }
    if (!Array.isArray(data) || data.length !== items.length) return items.map((c) => ({ id: c.id, status: "failed" }));
    return items.map((c, i) => ticketResult(c.id, (data as unknown[])[i]));
  };

  const count: Record<Status, number> = { sent: 0, retry: 0, failed: 0, done: 0, gone: 0 };
  const report = async (results: Result[]) => {
    for (const r of results) count[r.status] += 1;
    if (results.length > 0) await rpc("friend_alert_result", { p_results: results });
  };
  let prepared = 0;
  let failedStep: string | null = null;
  const step = async (name: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      failedStep = name;
      log(`[friend-alerts] step=${name} error=${e instanceof Error ? e.message.slice(0, 80) : "unknown"}`);
    }
  };

  await step("receipts", async () => {
    const tickets = await rpc("friend_alert_tickets", {});
    if (!Array.isArray(tickets) || tickets.length === 0) return;
    const byTicket = new Map<string, string>();
    for (const t of tickets) if (isObject(t) && typeof t.id === "string" && typeof t.ticket === "string") byTicket.set(t.ticket, t.id);
    const res = await expo(EXPO_RECEIPTS_ENDPOINT, { ids: [...byTicket.keys()] });
    if (!res.ok) throw new Error(`receipts HTTP ${res.status}`);
    const data = ((await res.json()) as { data?: unknown } | null)?.data;
    if (!isObject(data)) return;
    const results: Result[] = [];
    for (const [ticket, id] of byTicket) {
      const r = data[ticket];
      if (!isObject(r)) continue;
      // 영수증의 MessageRateExceeded는 다시 보내지 않는다 (이미 보낸 것으로 세었다)
      results.push({ id, status: r.status === "ok" ? "done" : errorStatus(r) === "gone" ? "gone" : "failed" });
    }
    await report(results);
  });

  const started = nowMs();
  await step("prepare", async () => {
    while (prepared < MAX_PREPARE && nowMs() - started < PREPARE_BUDGET_MS && (await rpc("friend_alert_prepare", {})) === true) prepared += 1;
  });

  await step("send", async () => {
    for (let i = 0; i < MAX_BATCHES; i++) {
      const items = parseClaims(await rpc("friend_alert_claim", { p_limit: BATCH_SIZE }));
      if (items.length === 0) return;
      // 회원마다 기기가 여럿이라 상한보다 조금 넘을 수 있다
      for (let k = 0; k < items.length; k += BATCH_SIZE) await report(await send(items.slice(k, k + BATCH_SIZE)));
      // 이번 실행에서 다시 시도하지 않는다 (20분 뒤)
      if (count.retry > 0) return;
    }
  });

  log(`[friend-alerts] prepared=${prepared} sent=${count.sent} retry=${count.retry} failed=${count.failed} gone=${count.gone} receipts_ok=${count.done}${failedStep ? ` failed_step=${failedStep}` : ""}`);
  return new Response(JSON.stringify({ ok: failedStep === null }), { status: 200, headers: { "Content-Type": "application/json" } });
}
