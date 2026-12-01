// YouTube Data API v3 videos.list(snippet) → 제목·설명·태그를 하나의 캡션으로.
import { AnalyzeError, DEFAULT_TIMEOUT_MS, errorMessage } from "../types.ts";
import type { FetchLike } from "../types.ts";

export interface YoutubeDeps {
  apiKey: string | undefined;
  fetch: FetchLike;
  timeoutMs?: number;
}

interface YoutubeSnippet {
  title?: string;
  description?: string;
  tags?: string[];
}

/** videos.list 응답 JSON → 캡션 문자열. 영상이 없거나 텍스트가 비면 throw */
export function buildYoutubeCaption(body: unknown): string {
  const items = (body as { items?: Array<{ snippet?: YoutubeSnippet }> })?.items;
  const snippet = Array.isArray(items) ? items[0]?.snippet : undefined;
  if (!snippet) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "YouTube 영상을 찾을 수 없음 (비공개/삭제/잘못된 ID)");
  }
  const parts: string[] = [];
  const title = snippet.title?.trim();
  const description = snippet.description?.trim();
  if (title) parts.push(title);
  if (description) parts.push(description);
  if (Array.isArray(snippet.tags) && snippet.tags.length > 0) {
    parts.push(snippet.tags.map((t) => `#${t.replace(/\s+/g, "")}`).join(" "));
  }
  const caption = parts.join("\n\n").trim();
  if (!caption) throw new AnalyzeError("CAPTION_FETCH_FAILED", "YouTube 캡션이 비어 있음");
  return caption;
}

export async function fetchYoutubeCaption(videoId: string, deps: YoutubeDeps): Promise<string> {
  if (!deps.apiKey) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "YOUTUBE_API_KEY가 설정되지 않음");
  }
  const endpoint = "https://www.googleapis.com/youtube/v3/videos?part=snippet" +
    `&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(deps.apiKey)}`;

  let res: Response;
  try {
    res = await deps.fetch(endpoint, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `YouTube API 호출 실패: ${errorMessage(e)}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `YouTube API HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `YouTube API 응답 JSON 파싱 실패: ${errorMessage(e)}`);
  }
  return buildYoutubeCaption(body);
}
