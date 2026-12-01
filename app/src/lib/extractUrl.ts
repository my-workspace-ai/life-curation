/**
 * 공유 payload에서 첫 번째 http(s) URL을 추출한다. 순수 함수 (RN 의존성 없음).
 *
 * 영상 앱들이 실제로 보내는 형태:
 *  - URL만:            "https://youtube.com/shorts/abc?si=xyz"
 *  - 문장 + URL:        "Check out this video! https://vt.tiktok.com/ZSabc123/"
 *  - 제목 + 줄바꿈 + URL: "성수 파스타 맛집\nhttps://www.instagram.com/reel/C1/?igsh=..."
 *  - 문장부호/괄호/한글이 바로 붙은 URL: "(https://youtu.be/abc)", "https://youtu.be/abc링크"
 *
 * 앱은 추출만 하고 정규화(추적 파라미터 제거 등)는 백엔드가 한다 (docs/api-contract.md).
 */

/** expo-sharing SharePayload 와 호환되는 최소 형태 */
export interface SharePayloadLike {
  shareType?: string | null;
  value?: string | null;
}

// URL에 쓰일 수 있는 ASCII 문자만 허용 → 한글/이모지/공백에서 자연스럽게 끊긴다.
const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i;

// URL 끝에 붙어 있으면 문장부호로 보고 잘라낼 문자들
const TRAILING_PUNCTUATION = /[.,!?;:'"*]+$/;

const PAIRS: Record<string, string> = { ')': '(', ']': '[' };

function trimTrailing(url: string): string {
  let out = url;
  let changed = true;
  while (changed) {
    changed = false;
    const stripped = out.replace(TRAILING_PUNCTUATION, '');
    if (stripped !== out) {
      out = stripped;
      changed = true;
    }
    const last = out[out.length - 1];
    const open = last ? PAIRS[last] : undefined;
    if (open) {
      // 짝이 맞지 않는 닫는 괄호만 제거: "(https://a.com/x)" → "https://a.com/x"
      const opens = out.split(open).length - 1;
      const closes = out.split(last).length - 1;
      if (closes > opens) {
        out = out.slice(0, -1);
        changed = true;
      }
    }
  }
  return out;
}

/** 텍스트에서 첫 번째 http(s) URL. 없으면 null. */
export function extractFirstUrl(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = URL_PATTERN.exec(text);
  if (!match) return null;
  const url = trimTrailing(match[0]);
  // "https://" 만 있는 경우 등
  if (!/^https?:\/\/[^/?#]+/i.test(url)) return null;
  return url;
}

/**
 * 여러 공유 payload에서 첫 번째 URL.
 * shareType이 'url'인 payload를 먼저 보고, 없으면 나머지(text 등)를 순서대로 본다.
 */
export function extractUrlFromPayloads(
  payloads: readonly SharePayloadLike[] | null | undefined,
): string | null {
  if (!payloads || payloads.length === 0) return null;
  const urlFirst = [
    ...payloads.filter((p) => p.shareType === 'url'),
    ...payloads.filter((p) => p.shareType !== 'url'),
  ];
  for (const p of urlFirst) {
    const url = extractFirstUrl(p.value);
    if (url) return url;
  }
  return null;
}
