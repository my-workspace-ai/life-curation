// parking-sync Edge Function: 공공데이터포털 "전국주차장정보표준데이터"를 parking_lots 표로 들여온다.
// 계약 docs/api-contract.md "주차장 — parking action", 사용자 절차 docs/setup.md 6-7. 마이그레이션 20261204050000_parking_lots.sql.
// 전용 시크릿 헤더(x-parking-sync-secret)로만 동작하고 시크릿이 없거나 다르면 404(꺼진 것과 구분하지 않는다).
// 한 번에 몇 쪽씩 받아 upsert하고 다음 쪽 번호를 돌려준다. 호출하는 쪽이 next_page가 null이 될 때까지 이어서 부른다.
// 공공데이터 키(serviceKey)는 이 API가 쿼리 문자열로만 받으므로 URL에 싣는다. URL·키는 로그와 응답에 남기지 않는다.
import { sameSecret } from "../_shared/secret.ts";
import type { ParkingLotRow } from "../_shared/parking.ts";
import { normalizeSupabaseUrl } from "../_shared/supabase.ts";
import { errorName, redact, truncate } from "../_shared/types.ts";
import type { FetchLike } from "../_shared/types.ts";

/** 전국주차장정보표준데이터 Open API (공식 명세 확인 필요: 보고서 참고) */
export const PARKING_API_URL = "https://api.data.go.kr/openapi/tn_pubr_prkplce_info_api";
/** 한 쪽의 행 수 */
export const PARKING_PAGE_ROWS = 500;
export const MIN_SECRET_LENGTH = 32;
/** 한 번 호출에서 받는 쪽 수 상한 (기본). 함수 제한(150초)보다 먼저 끝나게 시간 상한도 함께 본다 */
export const DEFAULT_MAX_PAGES = 20;
export const RUN_BUDGET_MS = 90_000;
const PAGE_TIMEOUT_MS = 30_000;
const DB_TIMEOUT_MS = 15_000;
/** 이번 실행에서 받은 행이 전체의 이만큼 이상일 때만 오래된 행을 지운다 */
export const PRUNE_MIN_RATIO = 0.9;

const LAT_MIN = 32.9;
const LAT_MAX = 38.7;
const LNG_MIN = 124.5;
const LNG_MAX = 132;
const NAME_MAX = 200;
const ADDRESS_MAX = 300;
const AMOUNT_MAX = 10_000_000;
const MINUTES_MAX = 24 * 60;

export interface ParkingSyncDeps {
  fetch: FetchLike;
  supabaseUrl?: string | undefined;
  serviceRoleKey?: string | undefined;
  /** PARKING_SYNC_SECRET */
  secret?: string | undefined;
  /** DATA_GO_KR_KEY (공공데이터포털 일반 인증키, Decoding 값) */
  dataKey?: string | undefined;
  maxPages?: number;
  log?: (line: string) => void;
  nowMs?: () => number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = String(v).trim();
  if (t === "") return null;
  return [...t].slice(0, max).join("");
}

function number(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.replace(/,/g, "").trim() : "";
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const bounded = (v: unknown, max: number): number | null => {
  const n = number(v);
  return n !== null && n >= 0 && n <= max ? Math.round(n) : null;
};

/** 표준데이터 항목 한 개 → parking_lots 행. 관리번호·이름·좌표(한국 범위)가 없으면 null */
export function dataGoKrRow(item: unknown): ParkingLotRow | null {
  if (!isObject(item)) return null;
  const lotNo = text(item.prkplceNo, 100);
  const name = text(item.prkplceNm, NAME_MAX);
  const lat = number(item.latitude);
  const lng = number(item.longitude);
  if (!lotNo || !name || lat === null || lng === null) return null;
  if (lat < LAT_MIN || lat > LAT_MAX || lng < LNG_MIN || lng > LNG_MAX) return null;
  const se = text(item.prkplceSe, 10);
  return {
    lot_no: lotNo,
    name,
    kind: se === "공영" ? "public" : se === "민영" ? "private" : null,
    address: text(item.rdnmadr, ADDRESS_MAX) ?? text(item.lnmadr, ADDRESS_MAX),
    lat,
    lng,
    fee_info: text(item.parkingchrgeInfo, 20),
    basic_minutes: bounded(item.basicTime, MINUTES_MAX),
    basic_won: bounded(item.basicCharge, AMOUNT_MAX),
    extra_minutes: bounded(item.addUnitTime, MINUTES_MAX),
    extra_won: bounded(item.addUnitCharge, AMOUNT_MAX),
    day_won: bounded(item.dayCmmtkt, AMOUNT_MAX),
  };
}

class SyncFailure extends Error {
  status: number;
  detail: string | undefined;
  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

/** 응답 → items 배열과 전체 수. items는 배열이거나 { item: [...] | {...} } 모양으로 온다 */
function pageItems(payload: unknown): { items: unknown[]; total: number | null } {
  // 문서 예시는 { response: { header, body } }이지만 실제 응답은 { header, body }로 온다 (2026-12-06 확인)
  const res = isObject(payload) && isObject(payload.response) ? payload.response : isObject(payload) && isObject(payload.header) ? payload : null;
  const header = res && isObject(res.header) ? res.header : null;
  const code = header ? String(header.resultCode ?? "") : "";
  if (!res || code !== "00") {
    throw new SyncFailure(502, "공공데이터 응답 오류", `resultCode=${code || "없음"} ${header ? String(header.resultMsg ?? "") : ""}`);
  }
  const body = isObject(res.body) ? res.body : {};
  const raw = body.items;
  const items = Array.isArray(raw)
    ? raw
    : isObject(raw) && Array.isArray(raw.item)
    ? raw.item
    : isObject(raw) && isObject(raw.item)
    ? [raw.item]
    : [];
  return { items, total: number(body.totalCount) };
}

export async function handleParkingSync(req: Request, deps: ParkingSyncDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const nowMs = deps.nowMs ?? (() => Date.now());
  const off = () => new Response("not found", { status: 404 });
  const base = normalizeSupabaseUrl(deps.supabaseUrl);
  if (req.method !== "POST" || !deps.secret || deps.secret.length < MIN_SECRET_LENGTH) return off();
  if (!(await sameSecret(req.headers.get("x-parking-sync-secret") ?? "", deps.secret))) return off();

  const dataKey = deps.dataKey;
  const secrets = [dataKey, dataKey ? encodeURIComponent(dataKey) : undefined, dataKey ? new URLSearchParams({ k: dataKey }).toString().slice(2) : undefined, deps.serviceRoleKey];
  const reply = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

  try {
    if (!dataKey || !base || !deps.serviceRoleKey) throw new SyncFailure(503, "DATA_GO_KR_KEY 또는 서버 설정이 없습니다");
    let input: unknown;
    try {
      const t = await req.text();
      input = t.trim() === "" ? {} : JSON.parse(t);
    } catch {
      throw new SyncFailure(400, "요청 body가 올바른 JSON이 아닙니다");
    }
    if (!isObject(input)) throw new SyncFailure(400, "요청 body는 객체여야 합니다");
    const page = input.page ?? 1;
    if (typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > 10_000) throw new SyncFailure(400, "page는 1 이상 정수여야 합니다");
    const startedMs = nowMs();
    const startedAt = input.started_at ?? new Date(startedMs).toISOString();
    if (typeof startedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(startedAt) || Number.isNaN(Date.parse(startedAt))) {
      throw new SyncFailure(400, "started_at은 ISO 시각(UTC, Z)이어야 합니다");
    }

    const serviceKey = deps.serviceRoleKey;
    const dbHeaders: Record<string, string> = { apikey: serviceKey, "Content-Type": "application/json" };
    if (!serviceKey.startsWith("sb_")) dbHeaders.Authorization = `Bearer ${serviceKey}`;
    const syncedAt = new Date(startedMs).toISOString();

    const maxPages = Math.max(1, deps.maxPages ?? DEFAULT_MAX_PAGES);
    let current = page;
    let total: number | null = null;
    let upserted = 0;
    let skipped = 0;
    let nextPage: number | null = page;
    let lastPage: number | null = null;
    for (let n = 0; n < maxPages && nextPage !== null; n++) {
      if (n > 0 && nowMs() - startedMs > RUN_BUDGET_MS) break;
      current = nextPage;
      const url = `${PARKING_API_URL}?${new URLSearchParams({ serviceKey: dataKey, pageNo: String(current), numOfRows: String(PARKING_PAGE_ROWS), type: "json" })}`;
      let res: Response;
      try {
        res = await deps.fetch(url, { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
      } catch (e) {
        throw new SyncFailure(502, "공공데이터 호출 실패", `page=${current} ${errorName(e)}`);
      }
      const bodyText = await res.text().catch(() => "");
      if (!res.ok) throw new SyncFailure(502, "공공데이터 HTTP 오류", `page=${current} HTTP ${res.status} ${bodyText}`);
      let payload: unknown;
      try {
        payload = JSON.parse(bodyText);
      } catch {
        // 키 오류는 type=json이어도 XML로 올 수 있다
        throw new SyncFailure(502, "공공데이터 응답이 JSON이 아님", `page=${current} ${bodyText}`);
      }
      let page_: { items: unknown[]; total: number | null };
      try {
        page_ = pageItems(payload);
      } catch (e) {
        // 응답 모양이 예상과 다르면 본문 앞부분을 남긴다 (본문에는 키가 들어 있지 않다)
        if (e instanceof SyncFailure) e.detail = `${e.detail ?? ""} page=${current} body=${bodyText.slice(0, 300)}`;
        throw e;
      }
      const { items, total: t } = page_;
      total = t ?? total;
      const byNo = new Map<string, ParkingLotRow & { synced_at: string }>();
      for (const it of items) {
        const row = dataGoKrRow(it);
        if (!row) {
          skipped++;
          continue;
        }
        // 같은 관리번호가 한 쪽에 두 번 오면 뒤의 것 (한 upsert 안에서 같은 키를 두 번 바꾸면 오류)
        byNo.delete(row.lot_no);
        byNo.set(row.lot_no, { ...row, synced_at: syncedAt });
      }
      if (byNo.size > 0) {
        const up = await deps.fetch(`${base}/rest/v1/parking_lots?on_conflict=lot_no`, {
          method: "POST",
          headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify([...byNo.values()]),
          signal: AbortSignal.timeout(DB_TIMEOUT_MS),
        });
        if (!up.ok) throw new SyncFailure(503, "parking_lots 저장 실패", `page=${current} HTTP ${up.status} ${await up.text().catch(() => "")}`);
        upserted += byNo.size;
      }
      lastPage = total !== null ? Math.max(1, Math.ceil(total / PARKING_PAGE_ROWS)) : null;
      if (items.length === 0 && lastPage !== null && current < lastPage) {
        // 마지막 쪽 전에 빈 쪽은 일시 오류로 본다. 끝으로 보면 남은 쪽을 놓치고 예전 행을 지운다
        throw new SyncFailure(502, "공공데이터가 마지막 쪽 전에 빈 쪽을 돌려줌", `page=${current} last=${lastPage}`);
      }
      nextPage = items.length === 0 || (lastPage !== null && current >= lastPage) ? null : current + 1;
    }

    // 마지막 쪽까지 받았고(lastPage를 알 때만), 이번 실행(started_at 이후)에 받은 행이 충분할 때만 그 전 행을 지운다 (없어진 주차장 정리)
    let pruned = false;
    const reachedLast = nextPage === null && lastPage !== null && current >= lastPage;
    if (reachedLast && input.started_at !== undefined && total !== null && total > 0) {
      const count = await deps.fetch(
        `${base}/rest/v1/parking_lots?select=lot_no&synced_at=gte.${encodeURIComponent(startedAt)}`,
        { method: "HEAD", headers: { ...dbHeaders, Prefer: "count=exact" }, signal: AbortSignal.timeout(DB_TIMEOUT_MS) },
      );
      const fresh = count.ok ? number((count.headers.get("content-range") ?? "").split("/")[1]) : null;
      if (fresh !== null && fresh >= total * PRUNE_MIN_RATIO) {
        const del = await deps.fetch(`${base}/rest/v1/parking_lots?synced_at=lt.${encodeURIComponent(startedAt)}`, {
          method: "DELETE", headers: { ...dbHeaders, Prefer: "return=minimal" }, signal: AbortSignal.timeout(DB_TIMEOUT_MS),
        });
        if (!del.ok) throw new SyncFailure(503, "오래된 parking_lots 정리 실패", `HTTP ${del.status}`);
        pruned = true;
      }
    }

    log(`[parking-sync] pages=${page}..${current} next=${nextPage ?? "done"} total=${total ?? "?"} upserted=${upserted} skipped=${skipped} pruned=${pruned}`);
    return reply(200, { ok: true, from_page: page, to_page: current, next_page: nextPage, total_count: total, upserted, skipped, started_at: startedAt, pruned });
  } catch (e) {
    const f = e instanceof SyncFailure ? e : new SyncFailure(503, "들여오기 실패", errorName(e));
    log(`[parking-sync] error=${f.status} message=${f.message}${f.detail ? ` detail=${JSON.stringify(truncate(redact(f.detail, secrets), 300))}` : ""}`);
    return reply(f.status, { ok: false, error: f.message });
  }
}
