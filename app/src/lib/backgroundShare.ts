/**
 * "공유하면 앱을 열지 않고 저장" — 앱 쪽 순수 로직 (Node 테스트용)
 *
 * iOS 공유 확장은 아래 조건이 모두 맞으면 앱을 열지 않고 분석·저장한 뒤 알림으로 결과를 알려 준다
 * (app/plugins/share-extension/ShareCore.swift 의 BackgroundShareGate 와 같은 기준).
 *   1. 로그인 상태 (저장할 사용자 토큰이 있어야 한다)
 *   2. 알림 허용 (결과를 알려 줄 방법이 있어야 한다)
 *   3. 지원하는 링크 (YouTube·Instagram·TikTok)
 * 하나라도 빠지면 예전처럼 앱을 열어 분석 화면을 보여 준다.
 */
import { analyzeDeepLinkTarget, isAnalyzeDeepLink } from './analyzeDeepLink.ts';

/** expo-notifications 권한 상태를 단순화한 값 */
export type NotificationPermission = 'granted' | 'undetermined' | 'denied';

export type BackgroundShareStatus =
  /** iOS 가 아니거나 로그인 기능이 꺼진 빌드 */
  | 'unsupported'
  | 'needs-login'
  /** 알림 권한을 아직 묻지 않음 → 앱에서 물어볼 수 있다 */
  | 'needs-permission'
  /** 알림을 거부함 → 설정 앱에서 켜야 한다 */
  | 'denied'
  | 'ready';

export function backgroundShareStatusOf(input: {
  isIOS: boolean;
  authAvailable: boolean;
  signedIn: boolean;
  permission: NotificationPermission;
}): BackgroundShareStatus {
  if (!input.isIOS || !input.authAvailable) return 'unsupported';
  if (!input.signedIn) return 'needs-login';
  if (input.permission === 'granted') return 'ready';
  return input.permission === 'denied' ? 'denied' : 'needs-permission';
}

/** 설정 탭·분석 결과 화면에 보여 줄 문구 */
export function backgroundShareCopy(status: BackgroundShareStatus): { title: string; body: string; action: string | null } | null {
  switch (status) {
    case 'unsupported':
      return null;
    case 'ready':
      return {
        title: '공유하면 바로 저장돼요',
        body: '공유 목록에서 Life Curation을 누르면 앱을 열지 않고 저장해요. 끝나면 알림으로 알려 드려요.',
        action: null,
      };
    case 'needs-login':
      return {
        title: '로그인하면 앱을 열지 않고 저장해요',
        body: '로그인하고 알림을 켜 두면, 공유한 뒤 보던 영상을 계속 볼 수 있어요.',
        action: null,
      };
    case 'needs-permission':
      return {
        title: '다음부터는 앱을 열지 않고 저장할까요?',
        body: '알림을 켜 두면 공유한 뒤 보던 영상을 계속 볼 수 있어요. 저장이 끝나면 알림으로 알려 드려요.',
        action: '알림 켜기',
      };
    case 'denied':
      return {
        title: '알림이 꺼져 있어 앱을 열어 저장해요',
        body: '설정 앱에서 Life Curation 알림을 켜면, 공유한 뒤 앱을 열지 않고 저장해요.',
        action: '설정 열기',
      };
  }
}

/** 공유 확장이 알림에 넣는 링크 (`userInfo.url`) */
export const POST_LINK_PREFIX = 'lifecuration://post/';
export const MY_LINK = 'lifecuration://my';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 완료 알림의 "잊은 곳 보기" 버튼 id (plugins/share-extension/constants.json reminderAction, ShareCore.reminderAction) */
export const REMINDER_ACTION_ID = 'open-reminder';

function postRouteOf(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith(POST_LINK_PREFIX)) return null;
  const id = url.slice(POST_LINK_PREFIX.length).split(/[/?#]/, 1)[0];
  return UUID_RE.test(id) ? `/post/${id}` : null;
}

/**
 * 알림을 눌렀을 때 열 화면. 알림 data 의 url 을 앱 경로로 바꾼다.
 * - `lifecuration://post/<uuid>` → 게시물 화면
 * - `lifecuration://analyze?url=…` → 분석 확인 카드 (저장 실패·시간 초과 뒤 다시 시도)
 * - `lifecuration://my` → 내 장소
 * - "잊은 곳 보기" 버튼(actionIdentifier = REMINDER_ACTION_ID)을 눌렀으면 `reminderUrl` 의 게시물 화면 (없거나 틀리면 url 대로)
 * 모르는 값이면 null (아무 데도 가지 않는다). 다른 앱이 보낸 알림이 아니어도 data 는 검사한다.
 */
export function notificationRouteOf(data: unknown, actionIdentifier?: string | null): string | null {
  if (!data || typeof data !== 'object') return null;
  if (actionIdentifier === REMINDER_ACTION_ID) {
    const reminder = postRouteOf((data as { reminderUrl?: unknown }).reminderUrl);
    if (reminder) return reminder;
  }
  const url = (data as { url?: unknown }).url;
  if (typeof url !== 'string') return null;
  if (url.startsWith(POST_LINK_PREFIX)) return postRouteOf(url);
  if (url === MY_LINK) return '/my';
  if (url.startsWith('lifecuration://') && isAnalyzeDeepLink(url)) return analyzeDeepLinkTarget(url);
  return null;
}
