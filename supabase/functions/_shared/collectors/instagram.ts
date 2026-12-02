// HikerAPI(유료 외부 API) GET /v1/media/by/code 로 Instagram 게시물의 caption_text·위치 태그를 받아 캡션으로 만든다.
// 키는 x-access-key 헤더로만 보낸다. 약관 회색지대(CLAUDE.md 미결정 사항)라 정식 출시 전 재판단.
import { detectPlatform } from "../platform.ts";
import type { PlatformInfo } from "../platform.ts";
import { AnalyzeError, errorName, httpsUrlOrNull, redact, safeDetail } from "../types.ts";
import type { CollectedPost, FetchLike, TaggedLocation } from "../types.ts";

export interface InstagramDeps {
  apiKey: string | undefined;
  fetch: FetchLike;
  timeoutMs?: number;
}

/** HikerAPI 응답 지연을 고려해 기본(DEFAULT_TIMEOUT_MS)보다 길게. 앱 전체 타임아웃은 45초 */
export const INSTAGRAM_TIMEOUT_MS = 20_000;

/** 거절 뒤 Instagram 분석을 막아 두는 시간(초). 402는 충전 전까지 풀리지 않으므로 길게 (하루 최대 48번만 다시 시도) */
export const HIKERAPI_NO_CREDIT_SECONDS = 1800;
export const HIKERAPI_BUSY_SECONDS = 60;

const HIKERAPI_ENDPOINT = "https://api.hikerapi.com/v1/media/by/code";

interface HikerLocation {
  name?: unknown;
  address?: unknown;
  city?: unknown;
  lat?: unknown;
  lng?: unknown;
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** 유한한 숫자이고 범위 안이면 그 값, 아니면 null. 숫자 문자열도 받는다 */
function coord(v: unknown, limit: number): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

/** HikerAPI location → TaggedLocation. 이름이 없으면 null. 좌표는 둘 다 유효하고 (0,0)이 아닐 때만 */
export function parseTaggedLocation(location: unknown): TaggedLocation | null {
  if (!location || typeof location !== "object" || Array.isArray(location)) return null;
  const loc = location as HikerLocation;
  const name = text(loc.name);
  if (!name) return null;
  let lat = coord(loc.lat, 90);
  let lng = coord(loc.lng, 180);
  if (lat === null || lng === null || (lat === 0 && lng === 0)) {
    lat = null;
    lng = null;
  }
  return { name, address: text(loc.address) || null, city: text(loc.city) || null, lat, lng };
}

/** HikerAPI Media JSON → 썸네일. thumbnail_url, 없으면(캐러셀 등) resources[0].thumbnail_url. https만 */
export function pickInstagramThumbnail(media: unknown): string | null {
  const m = (media ?? {}) as { thumbnail_url?: unknown; resources?: unknown };
  const direct = httpsUrlOrNull(m.thumbnail_url);
  if (direct) return direct;
  const first = Array.isArray(m.resources) ? (m.resources[0] as { thumbnail_url?: unknown } | undefined) : undefined;
  return httpsUrlOrNull(first?.thumbnail_url);
}

/** HikerAPI Media JSON → 캡션. caption_text 뒤에 위치 태그 한 줄을 붙인다. 둘 다 비면 throw */
export function buildInstagramCaption(media: unknown): string {
  const m = (media ?? {}) as { caption_text?: unknown; location?: HikerLocation | null };
  const parts: string[] = [];
  const caption = text(m.caption_text);
  if (caption) parts.push(caption);

  const loc = m.location && typeof m.location === "object" ? m.location : null;
  const name = text(loc?.name);
  if (name) {
    const extra: string[] = [];
    for (const v of [text(loc?.address), text(loc?.city)]) {
      if (v && !extra.includes(v)) extra.push(v);
    }
    parts.push(`위치 태그: ${name}${extra.length > 0 ? ` (${extra.join(", ")})` : ""}`);
  }

  const out = parts.join("\n\n");
  if (!out) throw new AnalyzeError("CAPTION_FETCH_FAILED", "Instagram 캡션이 비어 있음");
  return out;
}

const MAX_REDIRECTS = 5;
const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);

/**
 * 리다이렉트 Location → 다음 요청 URL. instagram.com 밖이면 null.
 * 호스트는 항상 https://www.instagram.com 으로 고정 (포트·계정정보 제거).
 */
export function nextInstagramUrl(location: string, base: string): string | null {
  let u: URL;
  try {
    u = new URL(location, base);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!INSTAGRAM_HOSTS.has(u.hostname.toLowerCase())) return null;
  return `https://www.instagram.com${u.pathname}${u.search}`;
}

/**
 * /share/... 링크의 리다이렉트를 직접 따라가(최대 5회) Location 이 /reel/CODE·/p/CODE 가 되는 순간 CODE 를 돌려준다.
 * 페이지 HTML 은 읽지 않는다. instagram.com 밖으로 나가거나 끝내 코드를 못 얻으면 실패.
 */
export async function resolveShareShortcode(url: string, fetch: FetchLike, signal: AbortSignal): Promise<string> {
  let current = nextInstagramUrl(url, "https://www.instagram.com/");
  if (!current) throw new AnalyzeError("CAPTION_FETCH_FAILED", "Instagram URL이 아님");

  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await fetch(current, { redirect: "manual", signal });
    } catch (e) {
      throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 공유 링크 요청 실패 (${errorName(e)})`, safeDetail(e));
    }
    await res.body?.cancel().catch(() => {});

    if (res.status < 300 || res.status >= 400) {
      throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 공유 링크에서 게시물 코드를 얻지 못함 (HTTP ${res.status})`);
    }
    const location = res.headers.get("location");
    if (!location) throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 리다이렉트(HTTP ${res.status})에 Location 없음`);
    if (hop >= MAX_REDIRECTS) throw new AnalyzeError("CAPTION_FETCH_FAILED", "Instagram 리다이렉트가 너무 많음");
    const next = nextInstagramUrl(location, current);
    if (!next) throw new AnalyzeError("CAPTION_FETCH_FAILED", "Instagram이 instagram.com 밖으로 리다이렉트함");
    const code = detectPlatform(next)?.id;
    if (code) return code;
    current = next;
  }
}

export async function fetchInstagramPost(info: PlatformInfo, deps: InstagramDeps): Promise<CollectedPost> {
  if (!deps.apiKey) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "HIKERAPI_KEY가 설정되지 않음");
  }
  const secrets = [deps.apiKey];
  const signal = AbortSignal.timeout(deps.timeoutMs ?? INSTAGRAM_TIMEOUT_MS);
  const code = info.id ?? (await resolveShareShortcode(info.url, deps.fetch, signal));

  let res: Response;
  try {
    res = await deps.fetch(`${HIKERAPI_ENDPOINT}?code=${encodeURIComponent(code)}`, {
      headers: { Accept: "application/json", "x-access-key": deps.apiKey },
      signal,
    });
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 수집 API 호출 실패 (${errorName(e)})`, safeDetail(e, secrets));
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const detail = redact(body, secrets);
    // 잔액 소진·호출 초과는 게시물 문제가 아니다. CAPTION_FETCH_FAILED면 앱이 "비공개이거나 삭제된 영상"이라고 안내하므로 코드를 나눈다.
    // 402는 공식 문서에서 확인되지 않았다. 402·429는 과금되지 않는다고 보고 handler가 호출 수를 0으로 기록한다. 원인(잔액)은 로그 detail에만 남긴다
    if (res.status === 402) {
      throw new AnalyzeError("SERVICE_UNAVAILABLE", "지금은 Instagram 게시물을 분석할 수 없어요. 게시물 문제는 아니니 나중에 다시 시도해 주세요.", `Instagram 수집 API 크레딧 부족 HTTP 402: ${detail}`, HIKERAPI_NO_CREDIT_SECONDS);
    }
    if (res.status === 429) {
      throw new AnalyzeError("SERVICE_UNAVAILABLE", "Instagram 요청이 몰려 있어요. 잠시 뒤 다시 시도해 주세요.", `Instagram 수집 API 호출 초과 HTTP 429: ${detail}`, HIKERAPI_BUSY_SECONDS);
    }
    if (res.status === 404) throw new AnalyzeError("CAPTION_FETCH_FAILED", "Instagram 게시물을 찾을 수 없음 (비공개/삭제)", detail);
    throw new AnalyzeError("CAPTION_FETCH_FAILED", `Instagram 수집 API HTTP ${res.status}`, detail);
  }
  let media: unknown;
  try {
    media = await res.json();
  } catch (e) {
    throw new AnalyzeError("CAPTION_FETCH_FAILED", "Instagram 수집 API 응답 JSON 파싱 실패", safeDetail(e, secrets));
  }
  const caption = buildInstagramCaption(media);
  return {
    caption,
    location: parseTaggedLocation((media as { location?: unknown } | null)?.location),
    thumbnailUrl: pickInstagramThumbnail(media),
  };
}
