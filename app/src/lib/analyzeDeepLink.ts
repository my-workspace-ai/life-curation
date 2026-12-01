/**
 * 단축어용 딥링크 `lifecuration://analyze?url=<인코딩된 URL>` → 분석 화면 경로. 순수 함수 (Node 테스트용)
 *
 * iOS 단축어: [클립보드 가져오기] → [URL 인코딩] → [URL 열기: lifecuration://analyze?url=결과]
 * 인코딩을 빼먹어 `?url=https://...&si=..` 처럼 와도 `url=` 뒤 전체를 링크로 본다.
 * 클립보드에 "제목 + 링크" 가 들어 있어도 첫 번째 링크만 쓴다.
 *
 * 웹페이지나 다른 앱도 이 딥링크를 열 수 있다. 사용자 모르게 분석·저장되지 않도록
 * - YouTube·Instagram·TikTok 링크만 통과시키고 (클립보드 카드와 같은 supportedPlatformOf 기준)
 * - 분석 화면에 `source=link` 를 붙여 확인 카드("장소 찾기")를 누른 뒤에만 분석한다.
 */
import { extractFirstUrl } from './extractUrl.ts';
import { supportedPlatformOf } from './clipboardLink.ts';

export const ANALYZE_DEEP_LINK_PATH = 'analyze';

/** 화면에서 복사해 단축어에 붙여 넣는 접두사 (app.json scheme 과 같아야 한다) */
export const ANALYZE_DEEP_LINK_PREFIX = `lifecuration://${ANALYZE_DEEP_LINK_PATH}?url=`;

/** 딥링크로 들어온 분석 요청 표시. 분석 화면은 이 값이면 확인을 받은 뒤 분석한다 */
export const LINK_SOURCE = 'link';

/** `lifecuration://analyze?..`, `/analyze?..`, `analyze?..` 에서 scheme·앞 슬래시를 뗀 나머지 */
function stripScheme(path: string): string {
  let rest = path.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest);
  if (scheme) rest = rest.slice(scheme[0].length);
  return rest.replace(/^\/+/, '');
}

export function isAnalyzeDeepLink(path: string): boolean {
  const first = stripScheme(path).split(/[/?#]/, 1)[0];
  return first.toLowerCase() === ANALYZE_DEEP_LINK_PATH;
}

function decodeLenient(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

/** 딥링크 안의 분석할 링크. 없거나 http(s) 링크가 아니면 null */
export function analyzeUrlFromDeepLink(path: string): string | null {
  const rest = stripScheme(path);
  const q = rest.indexOf('?');
  if (q < 0) return null;
  const query = rest.slice(q + 1);
  const m = /(?:^|&)url=/i.exec(query);
  if (!m) return null;
  // url= 뒤 전체. 인코딩했으면 & 가 없고, 안 했으면 원래 링크의 & 까지 포함된다
  const raw = query.slice(m.index + m[0].length);
  if (!raw) return null;
  const decoded = /%[0-9a-f]{2}/i.test(raw) ? decodeLenient(raw) : raw;
  return extractFirstUrl(decoded);
}

/**
 * 딥링크 → 라우터 경로. analyze 딥링크가 아니면 null (다른 처리에 맡긴다).
 * 링크가 비었거나 잘못됐거나 지원 플랫폼 링크가 아니면 홈으로 보낸다.
 */
export function analyzeDeepLinkTarget(path: string): string | null {
  if (!isAnalyzeDeepLink(path)) return null;
  const url = analyzeUrlFromDeepLink(path);
  if (!url || !supportedPlatformOf(url)) return '/';
  return `/handle-share?url=${encodeURIComponent(url)}&source=${LINK_SOURCE}`;
}

/** 분석 화면에서 확인 카드에 보여 줄 짧은 링크: 호스트 + 경로 (www.·쿼리·# 뒤는 뺀다, 길면 줄인다) */
export function shortLinkLabel(url: string, max = 40): string {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url.trim());
  if (!m) return url.length > max ? `${url.slice(0, max - 1)}…` : url;
  const host = m[1].toLowerCase().replace(/^www\./, '');
  const path = m[2].replace(/\/+$/, '');
  const label = host + path;
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}
