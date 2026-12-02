import { Stack } from 'expo-router';

import { TabNotice } from '@/components/friends/FriendNotice';
import { TabSwipe } from '@/components/TabSwipe';
import { useStackScreenOptions } from '@/theme/navigation';

/** 내 장소 탭 (URL `/my`). 게시물 화면(/post/[id])은 루트 Stack 이 탭 위에 띄운다 */
export default function MyTabLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <Stack screenOptions={screenOptions} screenLayout={({ children }) => <TabSwipe tab="my"><TabNotice>{children}</TabNotice></TabSwipe>}>
      <Stack.Screen name="index" options={{ title: '내 장소' }} />
    </Stack>
  );
}
