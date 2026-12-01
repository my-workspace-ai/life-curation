// E2E 테스트 공용 도우미: 앱 extractFirstUrl → 백엔드 handleAnalyze 를 가짜 fetch로 잇는다.
// 실행: node --experimental-strip-types --no-warnings --test tests/e2e/*.test.ts
import { extractFirstUrl } from "../../app/src/lib/extractUrl.ts";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";
import type { AnalyzeDeps } from "../../supabase/functions/analyze/handler.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";

export const ANTHROPIC_KEY = "sk-ant-SECRET-anthropic-key-0001";
export const YOUTUBE_KEY = "AIzaSECRET-youtube-key-0002";

export const YT_ID = "AbCdEfGhIj1";
export const PLACE_JSON =
  '{"place_name":"성수 파스타집","address":"서울 성동구 성수동","category":"양식","recommended_menu":["트러플 크림 파스타"],"mood":"데이트"}';

/** 외부로 나가도 되는 호스트 (플랫폼 판별 이후 고정되어야 함) */
export const ALLOWED_HOSTS = new Set([
  "www.googleapis.com",
  "www.tiktok.com",
  "www.instagram.com",
  "api.anthropic.com",
]);

export interface Call {
  url: string;
  init?: RequestInit;
}

export type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

export interface Upstreams {
  youtube?: Handler;
  tiktok?: Handler;
  instagram?: Handler;
  claude?: Handler;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function claudeText(text: string, extra: Record<string, unknown> = {}): Response {
  return json({ id: "msg_e2e", type: "message", role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn", ...extra });
}

export const defaultUpstreams: Required<Upstreams> = {
  youtube: () =>
    json({ items: [{ snippet: { title: "성수 파스타 맛집 #shorts", description: "성수동 트러플 파스타", tags: ["성수맛집"] } }] }),
  tiktok: () => json({ title: "성수 숨은 파스타집 🍝 #성수맛집 #데이트코스", author_name: "foodie" }),
  instagram: () =>
    new Response(
      '<html><head><meta property="og:description" content="1,234 likes, 5 comments - foodie on March 3, 2025: &quot;성수 숨은 파스타집 🍝 #성수맛집&quot;"></head></html>',
      { status: 200, headers: { "content-type": "text/html" } },
    ),
  claude: () => claudeText(PLACE_JSON),
};

/** 호스트 기준 라우팅 가짜 fetch. 정의되지 않은 호스트로 나가면 기록 후 throw */
export function upstreamFetch(over: Upstreams = {}): { fetch: FetchLike; calls: Call[] } {
  const u = { ...defaultUpstreams, ...over };
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const host = new URL(url).hostname;
    if (host === "www.googleapis.com") return await u.youtube(url, init);
    if (host === "www.tiktok.com" && new URL(url).pathname === "/oembed") return await u.tiktok(url, init);
    if (host === "www.instagram.com") return await u.instagram(url, init);
    if (host === "api.anthropic.com") return await u.claude(url, init);
    throw new Error(`unexpected outbound fetch: ${url}`);
  };
  return { fetch, calls };
}

export function analyzeRequest(body: unknown): Request {
  return new Request("http://localhost:54321/functions/v1/analyze", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer sb_publishable_test",
      apikey: "sb_publishable_test",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export interface E2EResult {
  extracted: string | null;
  status: number | null;
  body: any;
  raw: string;
  logs: string[];
  calls: Call[];
}

/** 공유 텍스트 → (앱) extractFirstUrl → (백엔드) handleAnalyze */
export async function shareToAnalyze(
  shareText: string,
  over: Upstreams = {},
  depsOver: Partial<AnalyzeDeps> = {},
): Promise<E2EResult> {
  const { fetch, calls } = upstreamFetch(over);
  const logs: string[] = [];
  const extracted = extractFirstUrl(shareText);
  if (!extracted) return { extracted, status: null, body: null, raw: "", logs, calls };
  const res = await handleAnalyze(analyzeRequest({ url: extracted }), {
    fetch,
    anthropicApiKey: ANTHROPIC_KEY,
    youtubeApiKey: YOUTUBE_KEY,
    log: (l) => logs.push(l),
    ...depsOver,
  });
  const raw = await res.text();
  return { extracted, status: res.status, body: JSON.parse(raw), raw, logs, calls };
}

export function outboundHosts(calls: Call[]): string[] {
  return calls.map((c) => new URL(c.url).hostname);
}
