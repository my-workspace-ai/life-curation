import { Stack } from 'expo-router';

import { useStackScreenOptions } from '@/theme/navigation';

/** 홈 탭 (URL `/`). 헤더 제목만 두는 Stack */
export default function HomeTabLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="index" options={{ title: 'Life Curation' }} />
    </Stack>
  );
}
