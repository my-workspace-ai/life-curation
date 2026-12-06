import { useEffect, useRef } from 'react';
import { Linking } from 'react-native';
import { router, Stack, ThemeProvider, usePathname, useRootNavigationState, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';

import { FriendNoticeProvider } from '@/components/friends/FriendNotice';
import { useCourseWatchHousekeeping } from '@/lib/courseWatch';
import { feedbackScreen } from '@/lib/feedback';
import { useFriendPushHousekeeping } from '@/lib/friendPush';
import { useNotificationRouting } from '@/lib/notifications';
import { shouldShowOnboarding } from '@/lib/onboarding';
import { readOnboardingState } from '@/lib/onboardingStorage';
import { useColorSchemePreferenceReady } from '@/theme/appearance';
import { useNavigationTheme, useStackScreenOptions } from '@/theme/navigation';
import { useTheme } from '@/theme/useTheme';

/**
 * 루트 Stack: 하단 탭(홈·내 장소·설정) 위에 분석 결과·게시물·관리자 화면을 쌓는다.
 * 공유 딥링크로 /handle-share 가 바로 열려도 아래에 탭이 깔리도록 탭 그룹을 기준 화면(anchor)으로 둔다.
 */
export const unstable_settings = { anchor: '(tabs)' };

export default function RootLayout() {
  const { scheme, colors } = useTheme();
  const navigationTheme = useNavigationTheme();
  const screenOptions = useStackScreenOptions();
  // 저장해 둔 화면 모드를 읽기 전에는 그리지 않는다 (첫 화면이 다른 모드로 깜빡이지 않게)
  const ready = useColorSchemePreferenceReady();
  useFirstLaunchOnboarding(ready);
  // 공유 완료 알림을 누르면 게시물(또는 다시 시도할 분석 화면)로 간다
  useNotificationRouting(ready && Boolean(useRootNavigationState()?.key));
  // 코스 도착 감시: 앱 시작·앞으로 올 때 12시간이 지났으면 끝낸다
  useCourseWatchHousekeeping();
  // 겹침 알림: 이미 등록한 기기의 토큰을 새로 고치고 로그아웃하면 해제한다
  useFriendPushHousekeeping();
  // 의견에 보던 화면의 경로 이름을 붙인다
  const segments: readonly string[] = useSegments();
  useEffect(() => feedbackScreen.note(segments), [segments]);

  // 루트 뷰 배경도 모드에 맞춰 화면 전환·키보드 뒤로 흰 배경이 비치지 않게 한다
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(colors.background).catch(() => {});
  }, [colors.background]);

  if (!ready) return null;

  return (
    <ThemeProvider value={navigationTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <FriendNoticeProvider>
        <Stack screenOptions={screenOptions}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false, title: '홈' }} />
          <Stack.Screen name="handle-share" options={{ title: '분석 결과' }} />
          <Stack.Screen name="post/[id]" options={{ title: '게시물' }} />
          <Stack.Screen name="course/new" options={{ title: '코스 만들기' }} />
          <Stack.Screen name="course/[id]" options={{ title: '코스' }} />
          <Stack.Screen name="course/explore" options={{ title: '다른 사람 코스' }} />
          <Stack.Screen name="poll/new" options={{ title: '추천 받기' }} />
          <Stack.Screen name="poll/index" options={{ title: '투표와 약속' }} />
          <Stack.Screen name="poll/received" options={{ title: '받은 약속' }} />
          <Stack.Screen name="poll/[id]" options={{ title: '투표' }} />
          <Stack.Screen name="admin" options={{ title: '관리자' }} />
          <Stack.Screen name="feedback" options={{ title: '의견 보내기' }} />
          <Stack.Screen name="import/naver" options={{ title: '네이버 지도에서 가져오기' }} />
          <Stack.Screen
            name="onboarding"
            // 분석 결과와 초대 화면이 위에 쌓이고 뒤로 오면 이어지도록 모달로 띄우지 않는다
            options={{ headerShown: false, animation: 'fade', title: '처음 안내', gestureEnabled: false }}
          />
        </Stack>
      </FriendNoticeProvider>
    </ThemeProvider>
  );
}

/** 이번 실행에 첫 실행 안내를 판정했는지 (개발 중 다시 그려져도 한 번만) */
let onboardingDecided = false;

/**
 * 첫 실행이면 홈 위에 안내(/onboarding)를 띄운다.
 * 어떤 딥링크(공유·단축어·초대·로그인 콜백·게시물 등)로 처음 열렸든 그 화면을 먼저 보여 주고 안내는 다음 실행으로 미룬다
 * (완료 플래그를 저장하지 않으므로 다음 실행에 다시 판정). 플래그를 못 읽으면 띄우지 않는다.
 */
function useFirstLaunchOnboarding(enabled: boolean) {
  const navigationKey = useRootNavigationState()?.key;
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    if (!enabled || !navigationKey || onboardingDecided) return;
    onboardingDecided = true;
    void (async () => {
      const [state, initialUrl] = await Promise.all([
        readOnboardingState(),
        Linking.getInitialURL().catch(() => null),
      ]);
      if (shouldShowOnboarding({ state, initialUrl, pathname: pathnameRef.current })) {
        router.push('/onboarding');
      }
    })();
  }, [enabled, navigationKey]);
}
