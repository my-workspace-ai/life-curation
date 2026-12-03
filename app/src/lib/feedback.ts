/**
 * 의견 보내기의 순수 로직 (서버 호출은 feedbackApi.ts, 계약은 docs/api-contract.md "의견 보내기").
 */

export const FEEDBACK_MAX = 500;
export const FEEDBACK_NOTICE = '앱·기기 정보와 보던 화면 이름을 함께 보내요. 개인정보는 적지 마세요.';

// ---- 보던 화면 ----

export const NO_SCREEN = '/';
const SEGMENT = /^(\[[A-Za-z][A-Za-z+-]{0,19}\]|[A-Za-z+][A-Za-z+-]{0,19})$/;

/** useSegments() 값 → 경로 이름. 그룹 `(tabs)`와 쿼리는 빼고, 경로 이름이 아닌 값(id 등)은 [id]로 바꾼다 */
export function screenOf(segments: readonly string[]): string {
  const names = segments
    .map((s) => s.split(/[?#]/)[0])
    .filter((s) => s !== '' && s !== 'index' && !/^\(.*\)$/.test(s))
    .slice(0, 3)
    .map((s) => (SEGMENT.test(s) ? s.replace(/^\+/, '') : '[id]'));
  return `/${names.join('/')}`;
}

/** 의견을 보내러 지나가는 화면. 설정은 다른 화면을 본 적이 없을 때만 남긴다 */
export function createFeedbackScreen() {
  let last: string | null = null;
  return {
    note(segments: readonly string[]): void {
      const s = screenOf(segments);
      if (s === '/feedback' || (s === '/settings' && last !== null)) return;
      last = s;
    },
    get: (): string => last ?? NO_SCREEN,
  };
}

export const feedbackScreen = createFeedbackScreen();

// ---- 보내기 ----

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** 보낼 글. 보낼 내용이 없거나 500자를 넘으면 null */
export function cleanFeedback(text: string): string | null {
  const t = text.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(LONE_SURROGATE, '').trim();
  if (t.replace(/[\s​-‍⁠﻿]/g, '') === '' || [...t].length > FEEDBACK_MAX) return null;
  return t;
}

/** 같은 글을 다시 보낼 때는 같은 id 를 사용한다 (응답을 못 받아도 한 건만 저장되게) */
export function createRequestIds(make: () => string) {
  let current: { body: string; id: string } | null = null;
  return {
    of(body: string): string {
      if (current?.body !== body) current = { body, id: make() };
      return current.id;
    },
    done(): void {
      current = null;
    },
  };
}

export interface AppInfo {
  app_version: string | null;
  build: string | null;
  os: string | null;
  device: string | null;
}

export function appInfo(v: { os: string; osVersion: string | number; idiom: string | undefined; version: string | null | undefined; build: string | number | null | undefined }): AppInfo {
  const name = v.os === 'ios' ? 'iOS' : v.os === 'android' ? 'Android' : v.os;
  return {
    app_version: v.version ?? null,
    build: v.build == null ? null : String(v.build),
    os: `${name} ${v.osVersion}`,
    device: v.os !== 'ios' ? name : v.idiom === 'pad' ? 'iPad' : 'iPhone',
  };
}

export function feedbackArgs(requestId: string, body: string, info: AppInfo, screen: string) {
  return {
    p_request_id: requestId,
    p_body: body,
    p_app_version: info.app_version,
    p_build: info.build,
    p_os: info.os,
    p_device: info.device,
    p_screen: screen,
  };
}

export type FeedbackError = 'unavailable' | 'auth' | 'limit' | 'bad' | 'retry';

export function feedbackErrorOf(e: { code?: string; message?: string } | null | undefined): FeedbackError {
  const code = e?.code ?? '';
  const message = e?.message ?? '';
  if (code === 'PGRST202' || code === '42883') return 'unavailable';
  if (/\bLIMIT_EXCEEDED\b/.test(message)) return 'limit';
  if (code === '22023') return 'bad';
  if (code === '42501' || code === 'PGRST301' || code === 'PGRST302' || code === 'PGRST303') return 'auth';
  return 'retry';
}

export function describeFeedbackError(e: FeedbackError): string {
  switch (e) {
    case 'unavailable':
      return '지금은 보낼 수 없어요. 나중에 다시 보내 주세요.';
    case 'auth':
      return '로그인이 끝났어요. 다시 로그인한 뒤 보내 주세요.';
    case 'limit':
      return '오늘은 더 보낼 수 없어요. 내일 다시 보내 주세요.';
    case 'bad':
      return '보낼 수 없는 글자가 있어요. 글을 고친 뒤 보내 주세요.';
    case 'retry':
      return '보내지 못했어요. 연결을 확인하고 다시 보내 주세요.';
  }
}

// ---- 관리자 ----

export interface FeedbackItem {
  id: number;
  nickname: string;
  body: string;
  appVersion: string | null;
  build: string | null;
  os: string | null;
  device: string | null;
  screen: string | null;
  done: boolean;
  createdAt: string;
}

export interface FeedbackList {
  openCount: number;
  items: FeedbackItem[];
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

function toItem(raw: unknown): FeedbackItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const body = str(r.body);
  if (typeof r.id !== 'number' || body === null) return null;
  return {
    id: r.id,
    nickname: str(r.nickname) ?? '회원',
    body,
    appVersion: str(r.app_version),
    build: str(r.build),
    os: str(r.os),
    device: str(r.device),
    screen: str(r.screen),
    done: r.status === 'done',
    createdAt: str(r.created_at) ?? '',
  };
}

export function parseFeedbackList(raw: unknown): FeedbackList {
  const r = (raw ?? {}) as { open_count?: unknown; items?: unknown };
  return {
    openCount: typeof r.open_count === 'number' ? r.open_count : 0,
    items: (Array.isArray(r.items) ? r.items : []).map(toItem).filter((i) => i !== null),
  };
}

export function mergeFeedback(a: FeedbackList, next: FeedbackList): FeedbackList {
  const seen = new Set(a.items.map((i) => i.id));
  return { openCount: next.openCount, items: [...a.items, ...next.items.filter((i) => !seen.has(i.id))] };
}

export function toggleFeedback(list: FeedbackList, id: number, done: boolean): FeedbackList {
  const target = list.items.find((i) => i.id === id);
  if (!target || target.done === done) return list;
  return {
    openCount: Math.max(0, list.openCount + (done ? -1 : 1)),
    items: list.items.map((i) => (i.id === id ? { ...i, done } : i)),
  };
}

export function feedbackMeta(i: FeedbackItem): string {
  const version = i.appVersion && i.build ? `${i.appVersion} (${i.build})` : (i.appVersion ?? i.build);
  return [version, i.os, i.device, i.screen].filter(Boolean).join(' · ');
}
