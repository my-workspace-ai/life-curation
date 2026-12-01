import { Stack } from 'expo-router';

import { useStackScreenOptions } from '@/theme/navigation';

/** 설정 탭 (URL `/settings`) */
export default function SettingsTabLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="index" options={{ title: '설정' }} />
    </Stack>
  );
}
