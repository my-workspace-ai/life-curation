import { Stack } from 'expo-router';

import { TabNotice } from '@/components/friends/FriendNotice';
import { TabSwipe } from '@/components/TabSwipe';
import { useStackScreenOptions } from '@/theme/navigation';

/** 홈 탭 (URL `/`). 헤더 제목만 두는 Stack */
export default function HomeTabLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <Stack screenOptions={screenOptions} screenLayout={({ children }) => <TabSwipe tab="(home)"><TabNotice>{children}</TabNotice></TabSwipe>}>
      <Stack.Screen name="index" options={{ title: 'Life Curation' }} />
    </Stack>
  );
}
