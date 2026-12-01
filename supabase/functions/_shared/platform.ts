// URL → 플랫폼 판별 + 정규화. 순수 함수 (Deno/Node 공용).
import type { Platform } from "./types.ts";

export interface PlatformInfo {
  platform: Platform;
  /** 정규화된 URL (계약의 sourceUrl) */
  url: string;
  /** YouTube videoId / Instagram shortcode / TikTok videoId (단축·공유 URL이면 null) */
  id: string | null;
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const IG_CODE = /^[A-Za-z0-9_-]+$/;

function hostOf(u: URL): string {
  return u.hostname.toLowerCase().replace(/^www\./, "");
}

function parseUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

function detectYoutube(u: URL): PlatformInfo | null {
  const host = hostOf(u);
  const segs = u.pathname.split("/").filter(Boolean);

  if (host === "youtu.be") {
    const id = segs[0];
    if (id && YT_ID.test(id)) {
      return { platform: "youtube", url: `https://www.youtube.com/watch?v=${id}`, id };
    }
    return null;
  }

  if (host === "youtube.com" || host === "m.youtube.com") {
    if (segs[0] === "shorts" && segs[1] && YT_ID.test(segs[1])) {
      return { platform: "youtube", url: `https://www.youtube.com/shorts/${segs[1]}`, id: segs[1] };
    }
    if (segs[0] === "watch") {
      const id = u.searchParams.get("v");
      if (id && YT_ID.test(id)) {
        return { platform: "youtube", url: `https://www.youtube.com/watch?v=${id}`, id };
      }
    }
  }
  return null;
}

function detectTiktok(u: URL): PlatformInfo | null {
  const host = hostOf(u);
  // 단축 URL: oEmbed가 리다이렉트를 처리하므로 쿼리만 떼고 그대로 전달
  if (host === "vm.tiktok.com" || host === "vt.tiktok.com") {
    if (u.pathname.replace(/\//g, "") === "") return null;
    return { platform: "tiktok", url: `https://${host}${u.pathname}`, id: null };
  }
  if (host === "tiktok.com" || host === "m.tiktok.com") {
    // /@user/video/1234567890
    const m = u.pathname.match(/^\/(@[^/]+)\/(video|photo)\/(\d+)/);
    if (m) {
      return { platform: "tiktok", url: `https://www.tiktok.com/${m[1]}/${m[2]}/${m[3]}`, id: m[3] };
    }
    // m.tiktok.com/v/1234567890.html 등 기타 형식: 쿼리만 제거하고 oEmbed에 맡김
    const v = u.pathname.match(/^\/v\/(\d+)/);
    if (v) {
      return { platform: "tiktok", url: `https://${host === "tiktok.com" ? "www.tiktok.com" : host}${u.pathname}`, id: v[1] };
    }
    // /t/XXXX 형태의 웹 단축 링크
    if (/^\/t\/[^/]+/.test(u.pathname)) {
      return { platform: "tiktok", url: `https://www.tiktok.com${u.pathname}`, id: null };
    }
  }
  return null;
}

function detectInstagram(u: URL): PlatformInfo | null {
  const host = hostOf(u);
  if (host !== "instagram.com" && host !== "m.instagram.com") return null;
  const segs = u.pathname.split("/").filter(Boolean);
  // /share/reel/TOKEN, /share/p/TOKEN, /share/TOKEN: TOKEN은 shortcode가 아니다.
  // /reel/로 바꾸지 않고 원본 경로를 유지해 수집기가 리다이렉트를 따라가게 한다 (호스트는 www.instagram.com 고정).
  if (segs[0] === "share") {
    const rest = segs.slice(1);
    if (rest.length >= 1 && rest.length <= 2 && rest.every((s) => IG_CODE.test(s))) {
      return { platform: "instagram", url: `https://www.instagram.com/share/${rest.join("/")}/`, id: null };
    }
    return null;
  }
  // /reel/CODE, /reels/CODE, /p/CODE, 또는 /{username}/reel/CODE, /{username}/p/CODE
  for (let i = 0; i < segs.length - 1; i++) {
    const kind = segs[i];
    const code = segs[i + 1];
    if ((kind === "reel" || kind === "reels" || kind === "p") && IG_CODE.test(code)) {
      const path = kind === "p" ? "p" : "reel";
      return { platform: "instagram", url: `https://www.instagram.com/${path}/${code}/`, id: code };
    }
  }
  return null;
}

/** 지원하지 않는 URL이면 null */
export function detectPlatform(raw: string): PlatformInfo | null {
  const u = parseUrl(raw);
  if (!u) return null;
  return detectYoutube(u) ?? detectTiktok(u) ?? detectInstagram(u);
}
