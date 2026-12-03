// Expo 푸시 발송 (friend-alerts, polls). 묶음이 거절되면 나눠 보내 나머지를 살리고 더 이상 쓸 수 없는 토큰을 구분한다.
// 토큰은 로그에 남기지 않는다.
import type { FetchLike } from "./types.ts";

export const EXPO_SEND_ENDPOINT = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_ENDPOINT = "https://exp.host/--/api/v2/push/getReceipts";
/** 이 앱의 Expo 프로젝트 (app/app.json의 owner와 slug). 다른 프로젝트의 토큰을 구분한다 */
export const EXPO_PROJECT = "@seonghun127s-team/life-curation";
/** Expo 한 요청 상한 */
export const BATCH_SIZE = 100;
export const EXPO_TIMEOUT_MS = 15_000;
/** 늦게 도착하지 않게 세 시간 뒤에는 버린다 */
export const PUSH_TTL_SECONDS = 3 * 3_600;

/** gone = 더 이상 쓸 수 없는 토큰, done = 영수증까지 확인함 */
export type PushStatus = "sent" | "retry" | "failed" | "done" | "gone";
export interface PushOutcome<T> {
  item: T;
  status: PushStatus;
  ticket?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function postExpo(fetchFn: FetchLike, accessToken: string | undefined, url: string, body: unknown): Promise<Response> {
  return fetchFn(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
  });
}

export function errorCode(v: unknown): unknown {
  return isObject(v) && isObject(v.details) ? v.details.error : null;
}

export function errorStatus(v: unknown): PushStatus {
  const code = errorCode(v);
  if (code === "DeviceNotRegistered") return "gone";
  return code === "MessageRateExceeded" ? "retry" : "failed";
}

/** Expo 티켓 하나 → 결과 */
function ticketOutcome<T>(item: T, ticket: unknown): PushOutcome<T> {
  if (isObject(ticket) && ticket.status === "ok" && typeof ticket.id === "string") return { item, status: "sent", ticket: ticket.id };
  return { item, status: errorStatus(ticket) };
}

/**
 * PUSH_TOO_MANY_EXPERIENCE_IDS의 프로젝트별 토큰에서 다른 프로젝트의 토큰. 문서는 details가 프로젝트 이름과 토큰의 대응이라고만 적어
 * 값이 배열이나 문자열이 아니거나 우리 프로젝트가 없으면 빈 집합 (나눠 보내는 방법으로 돌아간다)
 */
export function foreignTokens(body: unknown, project: string): Set<string> {
  const none = new Set<string>();
  const errors = isObject(body) && Array.isArray(body.errors) ? body.errors : [];
  const found = errors.find((e) => isObject(e) && e.code === "PUSH_TOO_MANY_EXPERIENCE_IDS");
  if (!isObject(found) || !isObject(found.details)) return none;
  const own = new Set<string>();
  const foreign = new Set<string>();
  for (const [name, raw] of Object.entries(found.details)) {
    const tokens: unknown[] = Array.isArray(raw) ? raw : [raw];
    if (tokens.some((t) => typeof t !== "string")) return none;
    for (const t of tokens as string[]) (name === project ? own : foreign).add(t);
  }
  if (own.size === 0) return none;
  for (const t of own) foreign.delete(t);
  return foreign;
}

export interface ExpoSenderOptions<T> {
  post: (messages: Array<Record<string, unknown>>) => Promise<Response>;
  message: (item: T) => Record<string, unknown>;
  /** 요청을 하나 더 보낼 수 있으면 세고 true */
  take: () => boolean;
  /** 나눠 보낸 조각마다 바로 부른다 */
  report: (outcomes: PushOutcome<T>[]) => Promise<void>;
  /** 자격 증명 오류로 거절된 기기 수 */
  onDenied?: (n: number) => void;
  log: (line: string) => void;
}

/** 한 묶음(BATCH_SIZE 이하)을 보낸다. 요청 자체가 거절되면(다른 프로젝트의 토큰이 섞임 등) 나눠 보내 나머지를 살린다 */
export function createExpoSender<T extends { token: string }>(o: ExpoSenderOptions<T>): (items: T[]) => Promise<void> {
  let accepted = false;
  const send = async (items: T[]): Promise<void> => {
    const all = (status: PushStatus) => o.report(items.map((item) => ({ item, status })));
    if (!o.take()) return all("retry");
    let res: Response;
    try {
      res = await o.post(items.map(o.message));
    } catch {
      return all("retry");
    }
    if (res.status === 429 || res.status >= 500) return all("retry");
    if (!res.ok) {
      o.log(`send status=${res.status} size=${items.length}`);
      // 인증 거절은 나눠도 같다
      if (res.status === 401 || res.status === 403) return all("failed");
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // 아래의 나눠 보내기로 처리한다
      }
      const foreign = foreignTokens(body, EXPO_PROJECT);
      const keep = items.filter((c) => !foreign.has(c.token));
      if (keep.length > 0 && keep.length < items.length) {
        await o.report(items.filter((c) => foreign.has(c.token)).map((item) => ({ item, status: "gone" as const })));
        return send(keep);
      }
      // 같은 형식의 다른 메시지가 통과했으면 이 토큰이 잘못된 것이라 지운다
      if (items.length === 1) return all(accepted ? "gone" : "failed");
      const half = Math.ceil(items.length / 2);
      await send(items.slice(0, half));
      return send(items.slice(half));
    }
    let data: unknown;
    try {
      data = ((await res.json()) as { data?: unknown } | null)?.data;
    } catch {
      data = null;
    }
    if (!Array.isArray(data) || data.length !== items.length) return all("failed");
    accepted = true;
    const denied = (data as unknown[]).filter((t) => errorCode(t) === "InvalidCredentials").length;
    if (denied > 0) o.onDenied?.(denied);
    return o.report(items.map((item, i) => ticketOutcome(item, (data as unknown[])[i])));
  };
  return send;
}
