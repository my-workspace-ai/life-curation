import { Stack } from 'expo-router';

import { TabNotice } from '@/components/friends/FriendNotice';
import { TabSwipe } from '@/components/TabSwipe';
import { useStackScreenOptions } from '@/theme/navigation';

/** 같이 가기 탭 (URL `/course`, 이전 이름 "코스"). 코스·투표와 약속·친구를 한곳에 모은다. 코스 만들기(/course/new)·코스 상세(/course/[id])는 루트 Stack 이 탭 위에 띄운다 */
export default function CourseTabLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <Stack screenOptions={screenOptions} screenLayout={({ children }) => <TabSwipe tab="course"><TabNotice>{children}</TabNotice></TabSwipe>}>
      <Stack.Screen name="index" options={{ title: '같이 가기' }} />
    </Stack>
  );
}
