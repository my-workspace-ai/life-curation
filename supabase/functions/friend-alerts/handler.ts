// friend-alerts Edge Function: 저녁에 겹침 알림을 Expo 푸시로 보낸다. 명세: docs/api-contract.md "겹침 알림".
// pg_cron이 전용 시크릿(x-friend-alert-secret)으로 부른다. 무엇을 보낼지·시간·중복 방지는 DB(friend_alert_*)가 판단한다.
// 시크릿이 없거나 다르면 404 (꺼진 것과 구분하지 않는다). 로그에는 수만 기록하고 토큰·회원·장소는 기록하지 않는다.
import type { FetchLike } from "../_shared/types.ts";
import { normalizeSupabaseUrl } from "../_shared/supabase.ts";
import { BATCH_SIZE, EXPO_RECEIPTS_ENDPOINT, EXPO_SEND_ENDPOINT, EXPO_TIMEOUT_MS, PUSH_TTL_SECONDS, createExpoSender, errorCode, errorStatus, postExpo } from "../_shared/expoPush.ts";
import type { PushStatus } from "../_shared/expoPush.ts";
export { EXPO_PROJECT, EXPO_RECEIPTS_ENDPOINT, EXPO_SEND_ENDPOINT, foreignTokens } from "../_shared/expoPush.ts";

export const MIN_SECRET_LENGTH = 32;
/** 한 번 실행에서 비교하는 회원 수와 보내는 묶음 수. 나머지는 20분 뒤 실행이 맡는다 */
export const MAX_PREPARE = 300;
export const MAX_BATCHES = 10;
/** 한 번 실행의 Expo 발송 요청 상한 (잘못된 토큰이 많아 잘게 나눠도 넘지 않는다) */
export const MAX_SEND_REQUESTS = 100;
/** 동시에 비교하는 회원 수 (느린 회원 하나가 나머지를 막지 않게) */
export const PREPARE_WORKERS = 4;
/** 전체 마감. cron의 제한(120초)과 함수의 제한(150초)보다 짧게 끝낸다 */
export const RUN_BUDGET_MS = 100_000;
const RESULT_TRIES = 3;
const RESULT_WAIT_MS = 500;
/** 인증 거절을 다시 확인하는 횟수와 간격. 잠깐의 거절로 저녁 알림을 하루 동안 켜지 못하게 하지 않는다 */
const AUTH_TRIES = 3;
const AUTH_WAIT_MS = 2_000;
/** 인증만 확인하는 요청의 티켓 (없는 티켓) */
const NO_TICKET = "00000000-0000-0000-0000-000000000000";
const RPC_TIMEOUT_MS = 10_000;
/** 비교에 사용하는 시간. 발송 시간을 남긴다 */
const PREPARE_BUDGET_MS = 40_000;

export interface FriendAlertDeps {
  fetch: FetchLike;
  supabaseUrl?: string | undefined;
  serviceRoleKey?: string | undefined;
  secret?: string | undefined;
  /** Expo 액세스 토큰 (Enhanced Push Security를 켰을 때) */
  expoAccessToken?: string | undefined;
  log?: (line: string) => void;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface Claimed {
  id: string;
  token: string;
  count: number;
  pairId: string | null;
}

interface Result {
  id: string;
  status: PushStatus;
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
    ttl: PUSH_TTL_SECONDS,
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

export async function handleFriendAlerts(req: Request, deps: FriendAlertDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const nowMs = deps.nowMs ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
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
    // JSON.parse의 오류 문구에는 응답 일부(토큰)가 들어갈 수 있다
    try {
      return text === "" ? null : JSON.parse(text);
    } catch {
      throw new Error(`${name} invalid JSON`);
    }
  };
  const expo = (url: string, body: unknown): Promise<Response> => postExpo(deps.fetch, deps.expoAccessToken, url, body);

  const begun = nowMs();
  const left = () => RUN_BUDGET_MS - (nowMs() - begun);
  const count: Record<PushStatus, number> = { sent: 0, retry: 0, failed: 0, done: 0, gone: 0 };
  let unsaved: Result[] = [];
  /** 자격 증명 오류로 거절된 기기 수. 회원이 만들 수 있는 값이라 로그에만 남긴다 */
  let denied = 0;
  /** 결과를 기록한다. 같은 결과를 두 번 기록해도 DB가 한 번만 반영하므로 응답을 잃어도 다시 부른다 */
  const report = async (results: Result[]) => {
    if (results.length === 0) return;
    for (const r of results) count[r.status] += 1;
    for (let i = 1; ; i++) {
      try {
        await rpc("friend_alert_result", { p_results: results });
        return;
      } catch {
        if (i === RESULT_TRIES || left() < RPC_TIMEOUT_MS) break;
        await sleep(RESULT_WAIT_MS * i);
      }
    }
    unsaved = [...unsaved, ...results];
  };

  /**
   * Expo가 이 서버의 인증을 받아들이는지. 회원의 토큰과 티켓을 보내지 않으므로 회원이 결과를 바꿀 수 없다.
   * 모든 시도가 401·403일 때만 false, 확인하지 못하면 null
   */
  const authAccepted = async (): Promise<boolean | null> => {
    for (let i = 1; ; i++) {
      try {
        const res = await expo(EXPO_RECEIPTS_ENDPOINT, { ids: [NO_TICKET] });
        if (res.ok) return true;
        if (res.status !== 401 && res.status !== 403) return null;
        log(`[friend-alerts] auth status=${res.status}`);
      } catch {
        return null;
      }
      if (i === AUTH_TRIES) return false;
      if (left() < EXPO_TIMEOUT_MS + 3 * RPC_TIMEOUT_MS) return null;
      await sleep(AUTH_WAIT_MS);
    }
  };

  let requests = 0;
  // 남은 시간이나 요청 수가 없으면 다음 실행에 맡긴다
  const send = createExpoSender<Claimed>({
    post: (messages) => expo(EXPO_SEND_ENDPOINT, messages),
    message: pushMessage,
    take: () => {
      if (requests >= MAX_SEND_REQUESTS || left() < EXPO_TIMEOUT_MS + RPC_TIMEOUT_MS) return false;
      requests += 1;
      return true;
    },
    report: (outcomes) => report(outcomes.map(({ item, ...r }) => ({ id: item.id, ...r }))),
    onDenied: (n) => {
      denied += n;
    },
    log: (line) => log(`[friend-alerts] ${line}`),
  });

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
      if (errorCode(r) === "InvalidCredentials") denied += 1;
      // 영수증의 MessageRateExceeded는 다시 보내지 않는다 (이미 보낸 것으로 세었다)
      const e = errorStatus(r);
      results.push({ id, status: r.status === "ok" ? "done" : e === "retry" ? "failed" : e });
    }
    await report(results);
  });

  const started = nowMs();
  let ran = false;
  await step("prepare", async () => {
    let slow = 0;
    const worker = async () => {
      while (prepared < MAX_PREPARE && nowMs() - started < PREPARE_BUDGET_MS) {
        // 시작 기록과 비교는 다른 트랜잭션이다. 비교가 멈춰도 이 회원은 다시 첫 번째가 되지 않는다
        const user = await rpc("friend_alert_prepare", {});
        ran = true;
        if (typeof user !== "string") return;
        prepared += 1;
        try {
          await rpc("friend_alert_compare", { p_user: user });
        } catch {
          slow += 1;
          await rpc("friend_alert_finish", { p_user: user, p_ok: false }).catch(() => undefined);
        }
      }
    };
    // 한쪽이 실패해도 나머지 비교가 끝난 뒤 발송한다
    const ended = await Promise.allSettled(Array.from({ length: PREPARE_WORKERS }, worker));
    const failed = ended.find((e) => e.status === "rejected");
    if (failed) throw failed.reason;
    if (slow > 0) throw new Error(`compare failed=${slow}`);
  });

  // 비교할 회원을 한 번도 고르지 못했으면(마이그레이션 전, 권한 오류) 실행한 것으로 기록하지 않는다
  if (ran) {
    await step("ran", async () => {
      await rpc("friend_alert_ran", { p_accepted: await authAccepted() });
    });
  }

  await step("send", async () => {
    for (let i = 0; i < MAX_BATCHES && left() > EXPO_TIMEOUT_MS + 2 * RPC_TIMEOUT_MS && requests < MAX_SEND_REQUESTS; i++) {
      const items = parseClaims(await rpc("friend_alert_claim", { p_limit: BATCH_SIZE }));
      if (items.length === 0) return;
      // 회원마다 기기가 여럿이라 상한보다 조금 넘을 수 있다
      for (let k = 0; k < items.length; k += BATCH_SIZE) await send(items.slice(k, k + BATCH_SIZE));
      // 이번 실행에서 다시 시도하지 않는다 (20분 뒤). 결과를 기록하지 못하면 더 가져가지 않는다
      if (count.retry > 0 || unsaved.length > 0) return;
    }
  });

  if (unsaved.length > 0) {
    await step("result", async () => {
      await rpc("friend_alert_result", { p_results: unsaved });
      unsaved = [];
    });
  }

  log(`[friend-alerts] prepared=${prepared} sent=${count.sent} retry=${count.retry} failed=${count.failed} gone=${count.gone} denied=${denied} receipts_ok=${count.done}${failedStep ? ` failed_step=${failedStep}` : ""}`);
  return new Response(JSON.stringify({ ok: failedStep === null }), { status: 200, headers: { "Content-Type": "application/json" } });
}
