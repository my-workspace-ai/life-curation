// naver-list-probe Edge Function: 네이버 지도 리스트 가져오기 경로가 살아 있는지 매일 한 번 점검한다.
// 설계 docs/product/naver-list-import.md 9절, 사용자 절차 docs/setup.md 6-9.
// pg_cron이 전용 시크릿 헤더(x-naver-list-probe-secret)로 부른다. 시크릿이 없거나 다르면 404 (꺼진 것과 구분하지 않는다).
// 시크릿 NAVER_LIST_PROBE_ID(테스트용 공개 리스트의 공유 ID)를 preview·import와 같은 경로(readNaverList: 형식 검사 + 좌표 보충)로 읽고 검사만 한다. 저장하지 않는다.
// 실패하면 자동 차단(block:naver_list, 6시간)을 걸고, 성공하면 자동 차단을 푼다. 관리자 스위치(naver_list.enabled)는 건드리지 않는다.
// 로그에는 수와 실패 코드만 남긴다 (공유 ID·리스트 이름·장소 이름 없음).
import type { AnalyzeStore } from "../_shared/guard.ts";
import { blockNaverList, unblockNaverList } from "../_shared/naverGuard.ts";
import { NAVER_TIMEOUT_MS, NaverListError, describeFill, isShareId, readNaverList } from "../_shared/naverList.ts";
import { sameSecret } from "../_shared/secret.ts";
import { errorName, redact, truncate } from "../_shared/types.ts";
import type { FetchLike } from "../_shared/types.ts";

export const MIN_SECRET_LENGTH = 32;
/** 첫 시도가 실패하면 이만큼 기다렸다가 한 번 더 읽는다 (잠깐의 네트워크 문제로 6시간 막지 않게) */
export const PROBE_RETRY_WAIT_MS = 3_000;

export interface NaverProbeDeps {
  fetch: FetchLike;
  /** 자동 차단 표시 행 (service_role, _shared/store.ts). 없으면 점검만 하고 로그를 남긴다 */
  store?: AnalyzeStore | null;
  /** NAVER_LIST_PROBE_SECRET */
  secret?: string | undefined;
  /** NAVER_LIST_PROBE_ID (32자리 16진수, 대소문자 무관) */
  probeId?: string | undefined;
  /** KAKAO_REST_API_KEY (좌표 보충). 없으면 보충 없이 검사한다 */
  kakaoRestApiKey?: string | undefined;
  log?: (line: string) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

type Attempt = { ok: true; total: number; importable: number; fill: string } | { ok: false; code: string; detail: string };

async function attempt(shareId: string, deps: NaverProbeDeps): Promise<Attempt> {
  try {
    const { list, fill, gaps } = await readNaverList(shareId, {
      fetch: deps.fetch,
      signal: AbortSignal.timeout(NAVER_TIMEOUT_MS),
      kakaoApiKey: deps.kakaoRestApiKey,
    });
    // 점검용 리스트는 장소가 있어야 한다. 비어 있으면 네이버가 목록을 비워 주는 형식 변경과 구분할 수 없어 실패로 본다
    if (list.items.length === 0) return { ok: false, code: "EMPTY", detail: `total=${list.total} skipped=${list.skipped}` };
    return { ok: true, total: list.total, importable: list.items.length, fill: describeFill(fill, gaps) };
  } catch (e) {
    if (e instanceof NaverListError) return { ok: false, code: e.code, detail: e.detail };
    return { ok: false, code: "ERROR", detail: errorName(e) };
  }
}

export async function handleNaverListProbe(req: Request, deps: NaverProbeDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const off = () => new Response("not found", { status: 404 });
  if (req.method !== "POST" || !deps.secret || deps.secret.length < MIN_SECRET_LENGTH) return off();
  if (!(await sameSecret(req.headers.get("x-naver-list-probe-secret") ?? "", deps.secret))) return off();
  await req.body?.cancel().catch(() => {});

  const reply = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

  const shareId = (deps.probeId ?? "").trim().toLowerCase();
  // 점검 설정 문제는 네이버 장애가 아니므로 차단하지 않는다
  if (!isShareId(shareId)) {
    log("[naver-probe] error=config detail=NAVER_LIST_PROBE_ID 없음 또는 형식 다름");
    return reply(503, { ok: false, result: "config" });
  }
  const secrets = [shareId, deps.kakaoRestApiKey];

  let r = await attempt(shareId, deps);
  let tries = 1;
  if (!r.ok) {
    await sleep(PROBE_RETRY_WAIT_MS);
    r = await attempt(shareId, deps);
    tries = 2;
  }
  if (r.ok) {
    const cleared = await unblockNaverList(deps.store, now(), log);
    log(`[naver-probe] result=ok tries=${tries} total=${r.total} importable=${r.importable} ${r.fill} unblock=${cleared ? "done" : "off"}`);
    return reply(200, { ok: true, result: "ok", total: r.total, importable: r.importable, blocked: false });
  }
  const blocked = await blockNaverList(deps.store, "probe", now(), log);
  log(
    `[naver-probe] result=failed tries=${tries} code=${r.code} block=${blocked ? "set" : "off"} ` +
      `detail=${JSON.stringify(truncate(redact(r.detail, secrets), 300))}`,
  );
  return reply(200, { ok: false, result: "failed", code: r.code, blocked });
}
