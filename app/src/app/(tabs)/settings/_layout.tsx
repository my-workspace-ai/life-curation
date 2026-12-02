import { Stack } from 'expo-router';

import { TabNotice } from '@/components/friends/FriendNotice';
import { TabSwipe } from '@/components/TabSwipe';
import { useStackScreenOptions } from '@/theme/navigation';

/** 설정 탭 (URL `/settings`) */
export default function SettingsTabLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <Stack screenOptions={screenOptions} screenLayout={({ children }) => <TabSwipe tab="settings"><TabNotice>{children}</TabNotice></TabSwipe>}>
      <Stack.Screen name="index" options={{ title: '설정' }} />
    </Stack>
  );
}
