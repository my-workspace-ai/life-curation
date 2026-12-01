import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';

import { fontWeight } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

export default function RootLayout() {
  const { scheme, colors } = useTheme();

  // 루트 뷰 배경도 모드에 맞춰 화면 전환·키보드 뒤로 흰 배경이 비치지 않게 한다
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(colors.background).catch(() => {});
  }, [colors.background]);

  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.chrome },
          headerTintColor: colors.textPrimary,
          headerTitleStyle: { fontWeight: fontWeight.semibold, color: colors.textPrimary },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'Life Curation' }} />
        <Stack.Screen name="handle-share" options={{ title: '분석 결과' }} />
        <Stack.Screen name="my" options={{ title: '내 장소' }} />
        <Stack.Screen name="admin" options={{ title: '관리자' }} />
      </Stack>
    </>
  );
}
