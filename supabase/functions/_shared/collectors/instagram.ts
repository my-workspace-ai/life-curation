// Instagram 게시물/릴스 페이지 HTML의 og:description / og:title 메타 태그에서 캡션 best-effort 추출.
// 주의: 약관 회색지대(CLAUDE.md 미결정 사항). 실서비스 전 재판단. 로그인 벽이 뜨면 실패한다.
import { AnalyzeError, DEFAULT_TIMEOUT_MS, errorMessage } from "../types.ts";
import type { FetchLike } from "../types.ts";

export interface InstagramDeps {
  fetch: FetchLike;
  timeoutMs?: number;
  userAgent?: string;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeHtmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, ent: string) => {
    if (ent[0] === "#") {
      const code = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    const named = NAMED_ENTITIES[ent.toLowerCase()];
    return named ?? whole;
  });
}

/** <meta property|name="{key}" content="..."> 값 (속성 순서 무관). 없으면 null */
export function getMetaContent(html: string, key: string): string | null {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const prop = tag.match(/\b(?:property|name)\s*=\s*(["'])(.*?)\1/i);
    if (!prop || prop[2].toLowerCase() !== key.toLowerCase()) continue;
    const content = tag.match(/\bcontent\s*=\s*(["'])([\s\S]*?)\1/i);
    if (content) return decodeHtmlEntities(content[2]);
  }
  return null;
}

/**
 * 메타 텍스트에서 따옴표 안 캡션 본문만 꺼낸다.
 *  og:description 예) `1,234 likes, 5 comments - user on March 3, 2025: "캡션"`
 *                     `좋아요 1,234개, 댓글 5개 - user님, 2025년 3월 3일: "캡션"`
 *  og:title 예)       `user on Instagram: "캡션"`
 * 패턴이 없으면 null.
 */
export function extractQuotedCaption(meta: string): string | null {
  const start = meta.search(/:\s*["“]/);
  if (start < 0) return null;
  const open = meta.slice(start).search(/["“]/) + start;
  const rest = meta.slice(open + 1);
  const closeIdx = Math.max(rest.lastIndexOf('"'), rest.lastIndexOf("”"));
  const body = (closeIdx >= 0 ? rest.slice(0, closeIdx) : rest).trim();
  return body || null;
}

// 로그인 벽·기본 페이지에서 나오는 일반 문구 (캡션 아님)
const GENERIC_PATTERNS = [
  /create an account or log in to instagram/i,
  /see instagram photos and videos from/i,
  /instagram에서 .*사진 및 동영상/,
  /^instagram$/i,
];

function isGeneric(text: string): boolean {
  return GENERIC_PATTERNS.some((re) => re.test(text));
}

/** HTML → 캡션. 실패하면 throw */
export function extractInstagramCaption(html: string): string {
  const candidates = [getMetaContent(html, "og:description"), getMetaContent(html, "og:title"), getMetaContent(html, "description")]
    .filter((v): v is string => typeof v === "string" && v.trim() !== "");

  // 1순위: 따옴표 안 본문이 있는 메타
  for (const c of candidates) {
    const quoted = extractQuotedCaption(c);
    if (quoted && !isGeneric(quoted)) return quoted;
  }
  // 2순위: 일반 문구가 아닌 메타 전체
  for (const c of candidates) {
    if (!isGeneric(c)) return c.trim();
  }
  throw new AnalyzeError("CAPTION_FETCH_FAILED", "Instagram 메타 태그에서 캡션을 찾지 못함 (로그인 벽/비공개 가능)");
}

export async function fetchInstagramCaption(url: string, deps: InstagramDeps): Promise<string> {
  let res: Response;
  try {
    res = await deps.fetch(url, {
      headers: {
        "User-Agent": deps.userAgent ?? DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 페이지 요청 실패: ${errorMessage(e)}`);
  }
  if (!res.ok) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 페이지 HTTP ${res.status}`);
  }
  let html: string;
  try {
    html = await res.text();
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 페이지 읽기 실패: ${errorMessage(e)}`);
  }
  return extractInstagramCaption(html);
}
