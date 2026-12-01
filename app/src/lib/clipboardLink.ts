/**
 * 홈의 "복사한 링크로 장소를 찾을까요?" 카드 판정 — 순수 함수 (react-native·expo import 금지, Node 테스트용)
 *
 * 링크가 있는지 확인하는 방법은 플랫폼마다 다르다.
 *  - iOS: 내용을 읽으면 "붙여넣기 허용" 창이 뜬다. 그래서 `Clipboard.hasUrlAsync()`(창 없음)로 링크 여부만 보고,
 *    내용은 사용자가 버튼을 누를 때만 읽어 그때 지원 링크인지 확인한다.
 *  - Android: 읽어도 권한 창이 없으니 내용을 읽어 지원 링크(hasSupportedLink)일 때만 링크가 있다고 본다.
 * 카드를 처리(분석·닫기)한 뒤에는 클립보드가 바뀌었다는 신호가 올 때만 다시 띄운다.
 *  · 앱 안에서 클립보드 변경 이벤트가 왔다
 *  · 링크 없음 → 있음으로 바뀌었다
 *  (백그라운드에 다녀온 시간은 신호로 쓰지 않는다. 같은 링크 카드가 앱을 열 때마다 다시 뜨게 된다)
 */
import { extractFirstUrl } from './extractUrl.ts';

/** 최근 분석한 링크를 몇 개까지 기억할지 */
export const RECENT_LINKS_MAX = 20;

/** AsyncStorage 키 */
export const RECENT_LINKS_KEY = 'clipboard.recentLinks';

export interface SuggestionMemory {
  /** 마지막으로 카드를 처리(분석·닫기)한 시각 */
  handledAt: number | null;
  /** 마지막 처리가 분석이었는지 닫기였는지 */
  handledBy: 'analyzed' | 'dismissed' | null;
  /** 클립보드가 바뀌었을 수 있다는 마지막 신호의 시각 */
  changedAt: number | null;
  /** 마지막 확인 때 링크가 있었는지 (처음엔 모름) */
  lastHasLink: boolean | null;
  /** 마지막 확인 때 링크 키 (내용을 읽을 수 있는 Android 만) */
  lastKey: string | null;
}

export const EMPTY_MEMORY: SuggestionMemory = { handledAt: null, handledBy: null, changedAt: null, lastHasLink: null, lastKey: null };

/** 클립보드 확인 결과를 기록한다. 링크 없음 → 있음이거나 (읽을 수 있으면) 다른 링크로 바뀌었으면 바뀐 것으로 본다 */
export function noteProbe(mem: SuggestionMemory, hasLink: boolean, now: number, key: string | null = null): SuggestionMemory {
  const appeared = mem.lastHasLink === false && hasLink;
  const replaced = key !== null && mem.lastKey !== null && key !== mem.lastKey;
  return { ...mem, lastHasLink: hasLink, lastKey: key ?? mem.lastKey, changedAt: appeared || replaced ? now : mem.changedAt };
}

/**
 * 앱이 백그라운드에서 돌아왔다. iOS 는 내용을 읽지 않으면 다른 링크로 바뀌었는지 알 수 없으므로,
 * 지난번에 분석한 경우에는 바뀌었을 수 있다고 본다(같은 링크면 저장해 둔 결과가 바로 열려 비용이 없다).
 * 닫은 경우에는 신호로 보지 않는다.
 */
export function noteReturnedFromBackground(mem: SuggestionMemory, now: number): SuggestionMemory {
  return mem.handledBy === 'analyzed' ? { ...mem, changedAt: now } : mem;
}

/** 앱 안에서 클립보드 변경 이벤트가 왔다 */
export function noteClipboardChanged(mem: SuggestionMemory, now: number): SuggestionMemory {
  return { ...mem, changedAt: now };
}

/** 카드를 처리했다 (분석하러 갔거나 닫았다) */
export function noteHandled(mem: SuggestionMemory, now: number, by: 'analyzed' | 'dismissed' = 'dismissed'): SuggestionMemory {
  return { ...mem, handledAt: now, handledBy: by };
}

/** 카드를 띄울지: 링크가 있고, 처리한 적이 없거나 처리한 뒤 바뀌었을 수 있다는 신호가 왔을 때 */
export function shouldSuggest(mem: SuggestionMemory, hasLink: boolean): boolean {
  if (!hasLink) return false;
  if (mem.handledAt === null) return true;
  return mem.changedAt !== null && mem.changedAt > mem.handledAt;
}

export type SupportedPlatform = 'youtube' | 'instagram' | 'tiktok';

const HOSTS: Record<string, SupportedPlatform> = {
  'youtube.com': 'youtube',
  'm.youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'instagram.com': 'instagram',
  'm.instagram.com': 'instagram',
  'tiktok.com': 'tiktok',
  'm.tiktok.com': 'tiktok',
  'vt.tiktok.com': 'tiktok',
  'vm.tiktok.com': 'tiktok',
};

/** 분석할 수 있는 플랫폼의 링크인지 (호스트만 본다. 경로 검사는 백엔드가 한다) */
export function supportedPlatformOf(url: string): SupportedPlatform | null {
  const m = /^https?:\/\/([^/?#:]+)/i.exec(url.trim());
  if (!m) return null;
  const host = m[1].toLowerCase().replace(/^www\./, '');
  return HOSTS[host] ?? null;
}

export type ClipboardRead =
  | { kind: 'supported'; url: string; platform: SupportedPlatform }
  | { kind: 'unsupported'; url: string }
  | { kind: 'empty' };

/** 버튼을 눌러 읽은 클립보드 내용 → 분석할 링크 / 지원하지 않는 링크 / 링크 없음 */
export function classifyClipboardText(text: string | null | undefined): ClipboardRead {
  const url = extractFirstUrl(text);
  if (!url) return { kind: 'empty' };
  const platform = supportedPlatformOf(url);
  return platform ? { kind: 'supported', url, platform } : { kind: 'unsupported', url };
}

/** 읽은 클립보드 내용에 분석할 수 있는 링크가 있는지 (Android 확인용) */
export function hasSupportedLink(text: string | null | undefined): boolean {
  return classifyClipboardText(text).kind === 'supported';
}

// ---- 최근 분석한 링크 (AsyncStorage) ----

/** 같은 게시물을 같은 링크로 본다: 추적 파라미터(?si= 등)·# 뒤·끝 슬래시·www. 를 무시한다 */
export function linkKey(url: string): string {
  const noHash = url.trim().split('#', 1)[0];
  const [base, query = ''] = noHash.split('?', 2);
  // YouTube watch?v= 는 쿼리에 영상 ID 가 있다
  const v = new URLSearchParams(query).get('v');
  const normalized = base
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  return v ? `${normalized}?v=${v}` : normalized;
}

/** 저장값 → 링크 목록. 깨진 값은 빈 목록 */
export function parseRecentLinks(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, RECENT_LINKS_MAX);
  } catch {
    return [];
  }
}

/** 맨 앞에 넣고 같은 링크는 지운 뒤 최대 개수로 자른다 */
export function addRecentLink(list: readonly string[], url: string, max = RECENT_LINKS_MAX): string[] {
  const key = linkKey(url);
  return [url, ...list.filter((u) => linkKey(u) !== key)].slice(0, max);
}

export function hasRecentLink(list: readonly string[], url: string): boolean {
  const key = linkKey(url);
  return list.some((u) => linkKey(u) === key);
}

export interface LinkStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export async function loadRecentLinks(storage: LinkStorage): Promise<string[]> {
  try {
    return parseRecentLinks(await storage.getItem(RECENT_LINKS_KEY));
  } catch {
    return [];
  }
}

/** 분석한 링크를 기억한다. 저장 실패는 무시 (다음에 카드가 한 번 더 보일 뿐이다) */
export async function rememberAnalyzedLink(storage: LinkStorage, url: string): Promise<void> {
  try {
    const next = addRecentLink(await loadRecentLinks(storage), url);
    await storage.setItem(RECENT_LINKS_KEY, JSON.stringify(next));
  } catch {
    // 무시
  }
}
