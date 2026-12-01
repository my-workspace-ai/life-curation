// E2E 테스트 공용 도우미: 앱 extractFirstUrl → 백엔드 handleAnalyze 를 가짜 fetch로 잇는다.
// 실행: node --experimental-strip-types --no-warnings --test tests/e2e/*.test.ts
import { extractFirstUrl } from "../../app/src/lib/extractUrl.ts";
import { handleAnalyze } from "../../supabase/functions/analyze/handler.ts";
import type { AnalyzeDeps } from "../../supabase/functions/analyze/handler.ts";
import type { FetchLike } from "../../supabase/functions/_shared/types.ts";

export const ANTHROPIC_KEY = "sk-ant-SECRET-anthropic-key-0001";
export const YOUTUBE_KEY = "AIzaSECRET-youtube-key-0002";
export const HIKERAPI_KEY = "hkSECRET-hikerapi-key-0003";

export const YT_ID = "AbCdEfGhIj1";

/** 저장 흐름용 가짜 Supabase 프로젝트 */
export const SUPABASE_HOST = "abcdefghijklmnop.supabase.co";
export const SUPABASE_URL = `https://${SUPABASE_HOST}`;
export const SUPABASE_ANON = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.ANON-SECRET-sig-0004";

/** 썸네일 복사가 허용되는 CDN (계약 "썸네일 복사") — 가짜 fetch 에서 thumbnail 핸들러로 라우팅 */
export const THUMBNAIL_CDN_SUFFIXES = ["i.ytimg.com", "cdninstagram.com", "fbcdn.net", "tiktokcdn.com", "tiktokcdn-us.com"];
export function isThumbnailCdn(host: string): boolean {
  return THUMBNAIL_CDN_SUFFIXES.some((h) => host === h || host.endsWith("." + h));
}
export const PLACE_JSON =
  '{"place_name":"성수 파스타집","address":"서울 성동구 성수동","category":"양식","recommended_menu":["트러플 크림 파스타"],"mood":"데이트"}';

/** 외부로 나가도 되는 호스트 (플랫폼 판별 이후 고정되어야 함) */
export const ALLOWED_HOSTS = new Set([
  "www.googleapis.com",
  "www.tiktok.com",
  "www.instagram.com",
  "api.hikerapi.com",
  "api.anthropic.com",
  // 저장 흐름 (로그인 사용자만)
  SUPABASE_HOST,
  "i.ytimg.com",
  "scontent.cdninstagram.com",
  "p16-sign.tiktokcdn.com",
]);

export interface Call {
  url: string;
  init?: RequestInit;
}

export type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

export interface Upstreams {
  youtube?: Handler;
  tiktok?: Handler;
  /** www.instagram.com: /share/ 리다이렉트용 (게시물 HTML은 요청하지 않음) */
  instagram?: Handler;
  hikerapi?: Handler;
  claude?: Handler;
  /** SUPABASE_HOST: /auth/v1, /rest/v1, /storage/v1 */
  supabase?: Handler;
  /** 썸네일 CDN (isThumbnailCdn) */
  thumbnail?: Handler;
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
  instagram: () => new Response(null, { status: 302, headers: { location: "https://www.instagram.com/reel/C9xYz_1AbC/?igsh=e2e" } }),
  hikerapi: () =>
    json({
      code: "C9xYz_1AbC",
      caption_text: "성수 숨은 파스타집 🍝 #성수맛집",
      location: { name: "성수 파스타집", address: "서울 성동구 연무장길 12", city: "Seoul", lat: 37.54, lng: 127.05 },
    }),
  claude: () => claudeText(PLACE_JSON),
  supabase: (url) => {
    throw new Error(`unexpected supabase call (핸들러 미지정): ${url}`);
  },
  thumbnail: () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { headers: { "content-type": "image/jpeg" } }),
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
    if (host === "api.hikerapi.com") return await u.hikerapi(url, init);
    if (host === "api.anthropic.com") return await u.claude(url, init);
    if (host === SUPABASE_HOST) return await u.supabase(url, init);
    if (isThumbnailCdn(host)) return await u.thumbnail(url, init);
    throw new Error(`unexpected outbound fetch: ${url}`);
  };
  return { fetch, calls };
}

/** authorization: Authorization 헤더 값 (기본은 비로그인 publishable 키) */
export function analyzeRequest(body: unknown, authorization = "Bearer sb_publishable_test"): Request {
  return new Request("http://localhost:54321/functions/v1/analyze", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authorization,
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
  authorization?: string,
): Promise<E2EResult> {
  const { fetch, calls } = upstreamFetch(over);
  const logs: string[] = [];
  const extracted = extractFirstUrl(shareText);
  if (!extracted) return { extracted, status: null, body: null, raw: "", logs, calls };
  const res = await handleAnalyze(analyzeRequest({ url: extracted }, authorization), {
    fetch,
    anthropicApiKey: ANTHROPIC_KEY,
    youtubeApiKey: YOUTUBE_KEY,
    hikerapiKey: HIKERAPI_KEY,
    log: (l) => logs.push(l),
    ...depsOver,
  });
  const raw = await res.text();
  return { extracted, status: res.status, body: JSON.parse(raw), raw, logs, calls };
}

export function outboundHosts(calls: Call[]): string[] {
  return calls.map((c) => new URL(c.url).hostname);
}
