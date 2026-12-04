/**
 * 첫 실행 마법사 판정 — 순수 함수 (react-native import 금지, Node 테스트용).
 *
 * - 완료는 v2 플래그로 본다. v1 을 마쳤거나 로그인 세션이 있으면 이미 쓰던 회원이라 다시 띄우지 않는다.
 * - 진행 중인 단계가 저장돼 있으면 로그인 여부와 관계없이 그 단계부터 잇는다.
 * - 읽다가 실패하면 'unknown' 으로 보고 건너뛴다 (안내 때문에 앱을 못 쓰게 되면 안 된다).
 * - 딥링크(공유·단축어·초대·게시물 등)로 처음 열렸으면 그 화면을 먼저 보여 준다. 판정 시점에는 라우터가 딥링크를
 *   아직 반영하지 않아 pathname 이 '/' 일 수 있으므로 초기 URL 로 판단한다.
 *   초대로 연결하면 그 화면이 완료로 남긴다 (friends/join.tsx).
 */
import { isAnalyzeDeepLink } from './analyzeDeepLink.ts';
import { isAuthCallbackPath } from './authCallback.ts';

/** AsyncStorage 키 */
export const ONBOARDING_V1_KEY = 'onboarding.v1.done';
export const ONBOARDING_DONE_KEY = 'onboarding.v2.done';
export const ONBOARDING_STEP_KEY = 'onboarding.v2.step';
export const ONBOARDING_DONE_VALUE = '1';

/** 1 소개와 로그인 → 2 첫 저장 → 3 친구에게 보내기 */
export const ONBOARDING_STEPS = 3;

/** 마법사의 "예시 영상으로 해 보기" 링크 (캡션에 부산 가게 정보가 있는 실제 릴스) */
export const ONBOARDING_SAMPLE_URL = 'https://www.instagram.com/reel/Des4beYB3_V/';

/** 예시 게시물의 posts.post_key (서버 캐시 키와 같은 모양). 읽을 수 없는 링크면 null */
export function samplePostKey(url: string = ONBOARDING_SAMPLE_URL): string | null {
  const code = /^https:\/\/www\.instagram\.com\/(?:reel|p)\/([\w-]+)/.exec(url)?.[1];
  return code ? `instagram:${code}` : null;
}

/** 초대에 미리 골라 둘 장소. 예시 영상의 장소는 고르지 않는다 */
export const prePicked = (placeIds: readonly string[], sampleIds: ReadonlySet<string>): Set<string> => new Set(placeIds.filter((id) => !sampleIds.has(id)));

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

/** 저장된 단계(0부터). 없거나 값이 이상하면 null */
export function parseOnboardingStep(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d$/.test(raw)) return null;
  const n = Number(raw);
  return n < ONBOARDING_STEPS ? n : null;
}

/** 플래그를 읽는다. 읽기에 실패하면 'unknown' (안내를 건너뛴다) */
export async function loadOnboardingState(storage: OnboardingStorage, hasSession: () => Promise<boolean>): Promise<OnboardingState> {
  try {
    if (parseOnboardingFlag(await storage.getItem(ONBOARDING_DONE_KEY)) === 'done') return 'done';
    if (parseOnboardingStep(await storage.getItem(ONBOARDING_STEP_KEY)) !== null) return 'pending';
    if (parseOnboardingFlag(await storage.getItem(ONBOARDING_V1_KEY)) === 'done') return 'done';
    return (await hasSession()) ? 'done' : 'pending';
  } catch {
    return 'unknown';
  }
}

/** 마법사를 열 때 시작할 단계. 다시 보기(완료한 뒤)는 처음부터 */
export async function loadOnboardingStep(storage: OnboardingStorage): Promise<number> {
  try {
    if (parseOnboardingFlag(await storage.getItem(ONBOARDING_DONE_KEY)) === 'done') return 0;
    return parseOnboardingStep(await storage.getItem(ONBOARDING_STEP_KEY)) ?? 0;
  } catch {
    return 0;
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
