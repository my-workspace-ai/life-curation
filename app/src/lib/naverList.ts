/**
 * 네이버 지도 리스트 가져오기 — 링크 판별·응답 해석·화면 문구. 순수 로직 (Node 테스트용)
 * 계약: docs/api-contract.md "네이버 지도 리스트 가져오기". 사용 단계: docs/product/naver-list-import.md 3절.
 */
import { extractFirstUrl } from './extractUrl.ts';

/** 계약: 앞뒤 공백을 뺀 링크 500자까지 */
export const NAVER_LIST_URL_MAX = 500;

/** 공유 ID = 32자리 16진수 (대소문자 무관, 뒤 경로 허용) */
const FOLDER_ID = /\/folder\/([0-9a-f]{32})(?:[/?#]|$)/i;
/** naver.me 코드 = 영문·숫자·`_`·`-` 4~20자 (계약) */
const SHORT_CODE = /^\/[A-Za-z0-9_-]{4,20}\/?$/;

function hostOf(url: string): string | null {
  const m = /^https?:\/\/([^/?#:]+)/i.exec(url.trim());
  return m ? m[1].toLowerCase() : null;
}

/** 네이버 지도 링크인지 (naver.me 단축 링크 포함). 공유를 받으면 analyze 대신 가져오기 화면으로 보낸다 */
export function isNaverMapLink(url: string | null | undefined): boolean {
  if (!url) return false;
  const host = hostOf(url);
  return host === 'naver.me' || host === 'map.naver.com' || host === 'm.map.naver.com';
}

/**
 * 카카오맵 링크인지. 카카오는 공개 즐겨찾기 그룹을 외부 서비스가 읽어 가는 것을 허용하지 않는다
 * (카카오 데브톡 공식 답변 2026-10-06, docs/product/naver-list-import.md 8절). 가져오지 않고 안내만 한다.
 */
export function isKakaoMapLink(url: string | null | undefined): boolean {
  if (!url) return false;
  const host = hostOf(url);
  return host === 'kko.to' || host === 'kko.kakao.com' || host === 'map.kakao.com' || host === 'm.map.kakao.com' || host === 'place.map.kakao.com';
}

export type NaverInput =
  | { kind: 'empty' }
  /** 카카오맵 링크 (가져올 수 없다는 안내만) */
  | { kind: 'kakao' }
  /** 서버에 보낼 링크 (https 로 맞춘다) */
  | { kind: 'list'; url: string }
  /** 네이버 지도 링크지만 리스트가 아니다 (장소 하나 등) */
  | { kind: 'notList' }
  /** 링크가 없거나 다른 사이트 */
  | { kind: 'other' };

/**
 * 입력칸·공유 문구 → 가져올 링크.
 * 네이버 지도 앱은 "[네이버 지도] 리스트 이름 + 링크"를 보내므로 글 속 첫 링크를 쓴다.
 * naver.me 는 서버가 열어 봐야 리스트인지 알 수 있어 형식만 본다. http 는 https 로 바꿔 보낸다.
 */
export function classifyNaverInput(text: string | null | undefined): NaverInput {
  const trimmed = (text ?? '').trim();
  if (trimmed === '') return { kind: 'empty' };
  const found = extractFirstUrl(trimmed);
  if (found && isKakaoMapLink(found)) return { kind: 'kakao' };
  if (!found || !isNaverMapLink(found)) return { kind: 'other' };
  const url = found.replace(/^http:\/\//i, 'https://');
  if (url.length > NAVER_LIST_URL_MAX) return { kind: 'other' };
  const m = /^https:\/\/([^/?#]+)([^?#]*)/i.exec(url);
  if (!m) return { kind: 'other' };
  const host = m[1].toLowerCase();
  const path = m[2];
  if (host === 'naver.me') return SHORT_CODE.test(path) ? { kind: 'list', url } : { kind: 'notList' };
  if ((host === 'map.naver.com' || host === 'm.map.naver.com') && FOLDER_ID.test(path) && /\/favorite\//i.test(path)) return { kind: 'list', url };
  return { kind: 'notList' };
}

// ---- 응답 ----

export interface NaverListPreview {
  name: string;
  total: number;
  importable: number;
  alreadySaved: number;
  skipped: number;
}

export interface NaverListImport {
  /** 저장한 게시물. 처음 가져오는 리스트인데 새로 저장할 곳이 없으면 null (게시물을 만들지 않는다) */
  postId: string | null;
  added: number;
  alreadySaved: number;
  skipped: number;
  truncated: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function count(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

/** `naver-list-preview` 성공 본문 → 미리보기. 형식이 어긋나면 null (INVALID_RESPONSE) */
export function parsePreviewBody(body: Record<string, unknown>): NaverListPreview | null {
  const list = body.list;
  if (!isObject(list)) return null;
  const total = count(list.total);
  const importable = count(list.importable);
  if (total === null || importable === null) return null;
  const name = typeof list.name === 'string' ? list.name.trim() : '';
  return {
    name,
    total,
    importable,
    alreadySaved: count(list.already_saved) ?? 0,
    skipped: count(list.skipped) ?? 0,
  };
}

/** `naver-list-import` 성공 본문 → 결과. postId(문자열 또는 null)·added 가 없거나 형식이 어긋나면 null (INVALID_RESPONSE) */
export function parseImportBody(body: Record<string, unknown>): NaverListImport | null {
  const postId = body.postId === null ? null : typeof body.postId === 'string' && body.postId !== '' ? body.postId : undefined;
  const added = count(body.added);
  if (postId === undefined || added === null) return null;
  return {
    postId,
    added,
    alreadySaved: count(body.already_saved) ?? 0,
    skipped: count(body.skipped) ?? 0,
    truncated: count(body.truncated) ?? 0,
  };
}

// ---- 서버 스위치 (naver-list-status) ----

/** 온보딩 입구는 이 시간 안에 답이 없으면 숨긴다. 상태 확인 때문에 온보딩이 늦어지지 않게 짧게 둔다 */
export const NAVER_LIST_STATUS_TIMEOUT_MS = 3_000;

/** `naver-list-status` 성공 본문 → enabled. 불리언이 아니면 null (INVALID_RESPONSE → 입구를 숨긴다) */
export function parseStatusBody(body: Record<string, unknown>): boolean | null {
  return typeof body.enabled === 'boolean' ? body.enabled : null;
}

/**
 * 온보딩 "네이버 지도에 모아 둔 곳이 있어요" 링크를 보일지.
 * 서버가 켜져 있다고 분명히 답한 때만 보인다. 확인 중(undefined)·실패·시간 초과·꺼짐은 숨긴다
 */
export function naverEntryVisible(status: { ok: boolean; enabled?: boolean } | null | undefined): boolean {
  return status?.ok === true && status.enabled === true;
}

/** preview·import 실패가 서버 스위치가 꺼진 것인지. 이때는 오류 문구 대신 "지금은 가져올 수 없어요" 화면을 보인다 */
export function isNaverListOff(f: NaverFailureLike): boolean {
  return f.error.code === 'NAVER_LIST_UNAVAILABLE';
}

/** 서버 스위치가 꺼졌을 때 화면 문구 (버튼은 하나) */
export const NAVER_LIST_OFF = {
  title: '지금은 네이버 리스트를 가져올 수 없어요',
  body: '잠시 뒤 다시 해 주세요. 저장해 둔 다른 장소는 그대로 있어요.',
  button: '확인',
} as const;

// ---- 문구 ----

export const NAVER_LIST_GUIDE = '네이버 지도 > 저장 > 리스트 > 공개 범위 "전체 공개" > 공유 > 링크 복사';
export const NAVER_LIST_PRIVATE_AGAIN = '네이버에서 리스트를 다시 비공개로 바꿔도 돼요';
export const NAVER_LIST_NOT_LIST = '리스트 공유 링크만 가져올 수 있어요';
export const NAVER_LIST_OTHER = '네이버 지도 리스트 링크를 붙여 넣어 주세요';
export const KAKAO_LIST_UNSUPPORTED = '카카오맵 즐겨찾기는 카카오 정책상 가져올 수 없어요. 네이버 지도 리스트 링크를 붙여 넣어 주세요';
export const NAVER_LIST_NOT_READY = '아직 준비 중이에요';
export const NAVER_LIST_NETWORK = '인터넷 연결을 확인하고 다시 시도해 주세요';
export const NAVER_LIST_NOTHING_NEW = '새로 가져올 곳이 없어요';
export const NAVER_LIST_CHECK_LINK = '네이버 지도 리스트 링크를 다시 확인해 주세요';
export const NAVER_LIST_TOO_MANY = '가져온 리스트가 너무 많아요. 안 쓰는 리스트를 지운 뒤 다시 해 주세요';

export interface PreviewCopy {
  title: string;
  /** "N곳을 가져올 수 있어요" 또는 "새로 가져올 곳이 없어요" */
  headline: string;
  /** 이미 저장한 수·뺀 수·상한으로 빠진 수 (0 이 아닌 것만). 없으면 null */
  detail: string | null;
  canImport: boolean;
}

export function previewCopy(p: NaverListPreview): PreviewCopy {
  const truncated = Math.max(0, p.total - p.importable - p.alreadySaved - p.skipped);
  const parts: string[] = [];
  if (p.alreadySaved > 0) parts.push(`이미 저장한 ${p.alreadySaved}곳`);
  if (p.skipped > 0) parts.push(`영업 종료 등으로 뺀 ${p.skipped}곳`);
  if (truncated > 0) parts.push(`한 번에 가져올 수 있는 수를 넘은 ${truncated}곳`);
  const canImport = p.importable > 0;
  return {
    title: p.name === '' ? '네이버 지도 리스트' : p.name,
    headline: canImport ? `${p.importable}곳을 가져올 수 있어요` : NAVER_LIST_NOTHING_NEW,
    detail: parts.length > 0 ? parts.join(' · ') : null,
    canImport,
  };
}

/**
 * 가져온 뒤 내 장소 위에 보여 줄 안내.
 * again = 이미 저장한 곳이 있었다 (같은 리스트를 다시 가져왔거나 다른 리스트와 겹친다) → "새로 N곳을 더했어요"
 */
export function importDoneTitle(added: number, again = false): string {
  if (added <= 0) return NAVER_LIST_NOTHING_NEW;
  return again ? `새로 ${added}곳을 더했어요` : `${added}곳을 저장했어요`;
}

export type ImportResult =
  /** 내 장소로 돌아가 위에 안내를 보여 준다 */
  | { kind: 'done'; notice: ImportNotice }
  /** 새로 저장한 곳이 없다 (postId null 포함). 화면에 남아 안내한다 */
  | { kind: 'nothing'; message: string };

/** 가져오기 성공 응답 → 화면이 할 일 */
export function importResult(r: Pick<NaverListImport, 'postId' | 'added' | 'alreadySaved'>): ImportResult {
  if (r.postId === null || r.added <= 0) return { kind: 'nothing', message: NAVER_LIST_NOTHING_NEW };
  return { kind: 'done', notice: { added: r.added, again: r.alreadySaved > 0 } };
}

/** 실패 → 화면 문구. 서버 message 를 그대로 쓰되 연결 실패·액션 없는 서버는 앱 문구 */
export interface NaverFailureLike {
  error: { code: string; message: string };
}

const NETWORK_CODES = new Set(['NETWORK_ERROR', 'TIMEOUT']);

export function isActionMissing(f: NaverFailureLike): boolean {
  if (f.error.code === 'NOT_DEPLOYED') return true;
  return f.error.code === 'BAD_REQUEST' && /^action/i.test(f.error.message.trim());
}

export function naverListErrorText(f: NaverFailureLike): string {
  if (NETWORK_CODES.has(f.error.code)) return NAVER_LIST_NETWORK;
  if (isActionMissing(f)) return NAVER_LIST_NOT_READY;
  // 링크 형식 오류의 서버 문구는 개발자용이라 보여 주지 않는다
  if (f.error.code === 'BAD_REQUEST') return NAVER_LIST_CHECK_LINK;
  const message = f.error.message.trim();
  if (message !== '') return message;
  if (f.error.code === 'NOT_A_LIST') return NAVER_LIST_NOT_LIST;
  if (f.error.code === 'LIMIT_EXCEEDED') return NAVER_LIST_TOO_MANY;
  return '잠시 후 다시 시도해 주세요';
}

// ---- 가져온 뒤 내 장소에 보여 줄 안내 (앱이 켜져 있는 동안만) ----

export interface ImportNotice {
  added: number;
  /** 이미 저장한 곳이 있었다 ("새로 N곳을 더했어요") */
  again: boolean;
}

/** 가져오기 화면이 넣고 내 장소가 한 번 꺼낸다. 화면 사이에 경로 파라미터 없이 넘긴다 */
export function createImportNoticeBox() {
  let pending: ImportNotice | null = null;
  return {
    put(notice: ImportNotice) {
      pending = notice;
    },
    take(): ImportNotice | null {
      const out = pending;
      pending = null;
      return out;
    },
  };
}

export const importNoticeBox = createImportNoticeBox();
