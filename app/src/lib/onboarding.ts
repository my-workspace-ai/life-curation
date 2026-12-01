/**
 * 첫 실행 안내(온보딩) 판정 — 순수 함수 (react-native import 금지, Node 테스트용).
 *
 * - 완료 여부는 AsyncStorage 플래그(ONBOARDING_DONE_KEY)로 본다. 읽다가 실패하면 'unknown' 으로 보고 안내를 건너뛴다
 *   (안내 때문에 앱을 못 쓰게 되면 안 된다).
 * - 딥링크(공유·단축어·로그인 콜백·게시물·내 장소 등 어떤 링크든)로 처음 열렸으면 그 화면을 먼저 보여 주고,
 *   안내는 다음 실행에 띄운다 (플래그를 저장하지 않으므로 다음 실행에 다시 판정한다).
 *   판정 시점에는 라우터가 딥링크를 아직 반영하지 않아 pathname 이 '/' 일 수 있으므로 초기 URL 로 판단한다.
 */
import { isAnalyzeDeepLink } from './analyzeDeepLink.ts';
import { isAuthCallbackPath } from './authCallback.ts';

/** AsyncStorage 키. 안내 내용을 크게 바꾸면 v2 로 올려 한 번 더 보여 준다 */
export const ONBOARDING_DONE_KEY = 'onboarding.v1.done';
export const ONBOARDING_DONE_VALUE = '1';

/** 안내 마지막 장의 "예시 영상으로 해 보기" 링크 (캡션에 부산 가게 정보가 있는 실제 릴스) */
export const ONBOARDING_SAMPLE_URL = 'https://www.instagram.com/reel/Des4beYB3_V/';

/** 예시 링크로 분석 화면을 여는 라우터 경로 */
export function sampleAnalyzePath(url: string = ONBOARDING_SAMPLE_URL): string {
  return `/handle-share?url=${encodeURIComponent(url)}`;
}

export type OnboardingState = 'done' | 'pending' | 'unknown';

export interface OnboardingStorage {
  getItem(key: string): Promise<string | null>;
}

/** 저장된 값 → 상태. 값이 있으면(어떤 값이든) 완료로 본다 */
export function parseOnboardingFlag(raw: unknown): Exclude<OnboardingState, 'unknown'> {
  return typeof raw === 'string' && raw.trim() !== '' ? 'done' : 'pending';
}

/** 플래그를 읽는다. 읽기에 실패하면 'unknown' (안내를 건너뛴다) */
export async function loadOnboardingState(storage: OnboardingStorage): Promise<OnboardingState> {
  try {
    return parseOnboardingFlag(await storage.getItem(ONBOARDING_DONE_KEY));
  } catch {
    return 'unknown';
  }
}

/** `lifecuration://expo-sharing...`, `/handle-share?..` 처럼 scheme·앞 슬래시를 뗀 첫 경로 조각 (소문자) */
function firstSegment(url: string): string {
  let rest = url.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest);
  if (scheme) rest = rest.slice(scheme[0].length);
  rest = rest.replace(/^\/+/, '');
  return rest.split(/[/?#]/, 1)[0].toLowerCase();
}

/**
 * 앱을 연 링크가 사용자가 하던 일(공유 분석, 단축어 분석, 로그인)을 이어 가는 링크인지.
 * 이런 링크로 처음 열렸으면 안내를 띄우지 않는다.
 * 아이콘으로 연 경우(null·빈 값)와 개발 빌드 실행 링크(expo-development-client)는 해당하지 않는다.
 */
export function isTaskLaunchLink(url: string | null | undefined): boolean {
  if (!url || !url.trim()) return false;
  if (isAnalyzeDeepLink(url) || isAuthCallbackPath(url)) return true;
  const first = firstSegment(url);
  return first === 'expo-sharing' || first === 'handle-share';
}

/**
 * 앱을 연 링크가 어떤 화면이든 열려는 딥링크인지. 하나라도 있으면 이번 실행엔 안내를 띄우지 않는다.
 * 아이콘으로 연 경우(null·빈 값)와 개발 빌드 실행 링크(expo-development-client)만 해당하지 않는다.
 */
export function isLaunchDeepLink(url: string | null | undefined): boolean {
  if (!url || !url.trim()) return false;
  return firstSegment(url) !== 'expo-development-client';
}

export interface OnboardingDecisionInput {
  state: OnboardingState;
  /** 앱을 처음 연 링크 (Linking.getInitialURL). 아이콘으로 열었으면 null */
  initialUrl: string | null | undefined;
  /** 판정 시점의 현재 경로 (usePathname). 홈('/')이 아니면 다른 화면이 이미 떠 있다 */
  pathname: string | null | undefined;
}

/** 이번 실행에 안내를 띄울지 */
export function shouldShowOnboarding({ state, initialUrl, pathname }: OnboardingDecisionInput): boolean {
  if (state !== 'pending') return false;
  if (isLaunchDeepLink(initialUrl)) return false;
  if (pathname && pathname !== '/') return false;
  return true;
}

/** 안내 장 수. 마지막 장에서만 "해 보기"·"나중에"를 보인다 */
export const ONBOARDING_PAGE_COUNT = 3;

/** 스크롤 위치 → 현재 장 번호 (0부터, 범위 안으로 자른다) */
export function pageIndexFromOffset(offsetX: number, pageWidth: number, count: number = ONBOARDING_PAGE_COUNT): number {
  if (!(pageWidth > 0) || !Number.isFinite(offsetX)) return 0;
  const i = Math.round(offsetX / pageWidth);
  return Math.max(0, Math.min(count - 1, i));
}
