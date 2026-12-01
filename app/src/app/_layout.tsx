import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { colors, fontWeight } from '@/theme/tokens';

export default function RootLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.textPrimary,
          headerTitleStyle: { fontWeight: fontWeight.semibold },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'Life Curation' }} />
        <Stack.Screen name="handle-share" options={{ title: '분석 결과' }} />
      </Stack>
    </>
  );
}
