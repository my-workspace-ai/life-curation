// TikTok oEmbed → title(해시태그 포함 캡션)을 캡션으로. 인증 불필요.
// 주의: TikTok이 Embed 지원 종료를 예고함 → 응답 형식이 바뀌면 여기만 교체.
import { AnalyzeError, DEFAULT_TIMEOUT_MS, errorName, redact, safeDetail } from "../types.ts";
import type { FetchLike } from "../types.ts";

export interface TiktokDeps {
  fetch: FetchLike;
  timeoutMs?: number;
}

/** oEmbed 응답 JSON → 캡션. title이 비면 throw */
export function buildTiktokCaption(body: unknown): string {
  const b = body as { title?: unknown; author_name?: unknown } | null;
  const title = typeof b?.title === "string" ? b.title.trim() : "";
  if (!title) throw new AnalyzeError("CAPTION_FETCH_FAILED", "TikTok oEmbed title이 비어 있음");
  return title;
}

export async function fetchTiktokCaption(url: string, deps: TiktokDeps): Promise<string> {
  const endpoint = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
  let res: Response;
  try {
    res = await deps.fetch(endpoint, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `TikTok oEmbed 호출 실패 (${errorName(e)})`, safeDetail(e));
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `TikTok oEmbed HTTP ${res.status}`, redact(text));
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "TikTok oEmbed 응답 JSON 파싱 실패", safeDetail(e));
  }
  return buildTiktokCaption(body);
}
