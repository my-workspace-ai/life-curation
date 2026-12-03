/**
 * 공유 완료 알림 (앱 쪽 연결부). 알림은 iOS 공유 확장이 로컬 알림으로 보낸다 (plugins/share-extension).
 * - 권한: 앱이 묻는다 (확장은 물을 수 없다). 결과 문구·판단은 backgroundShare.ts
 * - 알림을 누르면 data.url → 앱 경로(notificationRouteOf)로 연다. 앱이 꺼져 있다가 알림으로 켜진 경우도 처리한다
 */
import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { router } from 'expo-router';
import * as Notifications from 'expo-notifications';

import { backgroundShareStatusOf, notificationRouteOf, type BackgroundShareStatus, type NotificationPermission } from './backgroundShare';
import { useSession } from './auth';
import { courseArrivalStopOf } from './adminInsights';
import { courseNotificationRouteOf } from './courseVisit';
import { friendNotificationRouteOf } from './friendAlerts';
import { pollNotificationRouteOf } from './planReminder';
import { receivedNotificationRouteOf } from './receivedPlans';
import { logCourseArrivalOpened } from './reminderEvents';
import { authAvailable } from './supabase';

// 앱을 보고 있을 때 도착한 알림도 배너로 보여 준다 (다른 공유가 끝났을 수 있다)
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

function permissionOf(p: Notifications.NotificationPermissionsStatus): NotificationPermission {
  if (p.granted) return 'granted';
  const ios = p.ios?.status;
  if (ios === Notifications.IosAuthorizationStatus.PROVISIONAL || ios === Notifications.IosAuthorizationStatus.EPHEMERAL) {
    return 'granted';
  }
  return p.status === 'denied' ? 'denied' : 'undetermined';
}

export async function readNotificationPermission(): Promise<NotificationPermission> {
  try {
    return permissionOf(await Notifications.getPermissionsAsync());
  } catch {
    return 'undetermined';
  }
}

const permissionListeners = new Set<(p: NotificationPermission) => void>();
/** 앱 안에서 권한을 물은 결과를 다른 화면 요소에도 알린다 */
function announce(p: NotificationPermission): NotificationPermission {
  for (const f of permissionListeners) f(p);
  return p;
}

/** 알림 권한. 앱으로 돌아오거나 앱 안에서 권한을 물었을 때 다시 읽는다 (null = 읽는 중) */
export function useNotificationPermission(): NotificationPermission | null {
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  useEffect(() => {
    let alive = true;
    const refresh = () => readNotificationPermission().then((p) => alive && setPermission(p));
    void refresh();
    permissionListeners.add(setPermission);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void refresh();
    });
    return () => {
      alive = false;
      permissionListeners.delete(setPermission);
      sub.remove();
    };
  }, []);
  return permission;
}

/** 알림 권한을 묻는다. 이미 거부했으면 설정 앱을 연다 */
export async function enableShareNotifications(): Promise<NotificationPermission> {
  const now = await readNotificationPermission();
  if (now === 'denied') {
    await Linking.openSettings().catch(() => {});
    return now;
  }
  try {
    return announce(permissionOf(await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })));
  } catch {
    return now;
  }
}

/** 알림 권한: 아직 묻지 않았으면 묻고, 거부했으면 그대로 둔다 (설정 앱을 열지 않는다). 코스 도착 알림용 */
export async function ensureNotificationPermission(): Promise<NotificationPermission> {
  const now = await readNotificationPermission();
  if (now !== 'undetermined') return now;
  try {
    return announce(permissionOf(await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })));
  } catch {
    return now;
  }
}

/** "공유하면 앱을 열지 않고 저장" 상태. 앱으로 돌아올 때마다 권한을 다시 읽는다 (설정 앱에서 바꿨을 수 있다) */
export function useBackgroundShareStatus(): { status: BackgroundShareStatus | null; enable: () => Promise<void> } {
  const session = useSession();
  const permission = useNotificationPermission();

  const enable = useCallback(async () => {
    await enableShareNotifications();
  }, []);

  if (session === undefined || permission === null) return { status: null, enable };
  return {
    status: backgroundShareStatusOf({ isIOS: Platform.OS === 'ios', authAvailable, signedIn: session !== null, permission }),
    enable,
  };
}

/** 알림을 누르면 해당 화면으로. 루트 레이아웃에서 내비게이션이 준비된 뒤 한 번 건다 */
export function useNotificationRouting(ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const open = (response: Notifications.NotificationResponse | null) => {
      if (!alive || !response) return;
      const data = response.notification.request.content.data;
      // 공유 결과 알림, 아니면 코스 도착 알림 (courseVisit)
      // "잊은 곳 보기" 버튼이면 리마인드 장소의 게시물로 (backgroundShare.notificationRouteOf)
      const route = notificationRouteOf(data, response.actionIdentifier) ?? courseNotificationRouteOf(data) ?? friendNotificationRouteOf(data) ?? pollNotificationRouteOf(data) ?? receivedNotificationRouteOf(data);
      // 주소 뒤의 id는 남기지 않는다
      console.log(`[notification] open route=${route?.split(/[/?]/)[1] ?? 'none'}`);
      // 코스 도착 알림을 열었으면 관리자 코스 퍼널용으로 서버에 남긴다 (실패해도 이동은 그대로)
      const arrivalStop = courseArrivalStopOf(data);
      if (arrivalStop) void logCourseArrivalOpened(arrivalStop);
      // 같은 응답을 다음 실행에 다시 처리하지 않게 비운다
      Notifications.clearLastNotificationResponse();
      if (route) router.push(route as never);
    };
    // 알림을 눌러 앱이 켜진 경우
    void Notifications.getLastNotificationResponseAsync().then(open).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => {
      alive = false;
      sub.remove();
    };
  }, [ready]);
}
