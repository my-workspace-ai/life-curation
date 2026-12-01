// YouTube Data API v3 videos.list(snippet) → 제목·설명·태그를 하나의 캡션으로.
// API 키는 쿼리스트링이 아닌 X-Goog-Api-Key 헤더로 보낸다 (예외 메시지·로그에 URL이 찍혀도 키가 나가지 않게).
import { AnalyzeError, DEFAULT_TIMEOUT_MS, errorName, httpsUrlOrNull, redact, safeDetail } from "../types.ts";
import type { CollectedPost, FetchLike } from "../types.ts";

export interface YoutubeDeps {
  apiKey: string | undefined;
  fetch: FetchLike;
  timeoutMs?: number;
}

interface YoutubeSnippet {
  title?: string;
  description?: string;
  tags?: string[];
  thumbnails?: Record<string, { url?: unknown } | undefined>;
}

/** 썸네일 크기 우선순위 (큰 것부터). maxres·standard는 영상에 따라 없음 */
const THUMBNAIL_SIZES = ["maxres", "standard", "high", "medium", "default"];

/** videos.list 응답 → 가장 큰 snippet 썸네일 URL (https만). 없으면 null */
export function pickYoutubeThumbnail(body: unknown): string | null {
  const items = (body as { items?: Array<{ snippet?: YoutubeSnippet }> })?.items;
  const thumbs = Array.isArray(items) ? items[0]?.snippet?.thumbnails : undefined;
  if (!thumbs || typeof thumbs !== "object") return null;
  for (const size of THUMBNAIL_SIZES) {
    const url = httpsUrlOrNull(thumbs[size]?.url);
    if (url) return url;
  }
  return null;
}

/** videos.list 응답 JSON → 캡션 문자열. 영상이 없거나 텍스트가 비면 throw */
export function buildYoutubeCaption(body: unknown): string {
  const items = (body as { items?: Array<{ snippet?: YoutubeSnippet }> })?.items;
  const snippet = Array.isArray(items) ? items[0]?.snippet : undefined;
  if (!snippet) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "YouTube 영상을 찾을 수 없음 (비공개/삭제/잘못된 ID)");
  }
  const parts: string[] = [];
  const title = typeof snippet.title === "string" ? snippet.title.trim() : "";
  const description = typeof snippet.description === "string" ? snippet.description.trim() : "";
  if (title) parts.push(title);
  if (description) parts.push(description);
  if (Array.isArray(snippet.tags)) {
    const tags = snippet.tags.filter((t): t is string => typeof t === "string" && t.trim() !== "");
    if (tags.length > 0) parts.push(tags.map((t) => `#${t.replace(/\s+/g, "")}`).join(" "));
  }
  const caption = parts.join("\n\n").trim();
  if (!caption) throw new AnalyzeError("CAPTION_FETCH_FAILED", "YouTube 캡션이 비어 있음");
  return caption;
}

export async function fetchYoutubePost(videoId: string, deps: YoutubeDeps): Promise<CollectedPost> {
  if (!deps.apiKey) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "YOUTUBE_API_KEY가 설정되지 않음");
  }
  const secrets = [deps.apiKey];
  const endpoint = `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(videoId)}`;

  let res: Response;
  try {
    res = await deps.fetch(endpoint, {
      headers: { Accept: "application/json", "X-Goog-Api-Key": deps.apiKey },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `YouTube API 호출 실패 (${errorName(e)})`, safeDetail(e, secrets));
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `YouTube API HTTP ${res.status}`, redact(text, secrets));
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "YouTube API 응답 JSON 파싱 실패", safeDetail(e, secrets));
  }
  return { caption: buildYoutubeCaption(body), location: null, thumbnailUrl: pickYoutubeThumbnail(body) };
}
