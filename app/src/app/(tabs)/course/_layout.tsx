import { Stack } from 'expo-router';

import { TabSwipe } from '@/components/TabSwipe';
import { useStackScreenOptions } from '@/theme/navigation';

/** 코스 탭 (URL `/course`). 코스 만들기(/course/new)·코스 상세(/course/[id])는 루트 Stack 이 탭 위에 띄운다 */
export default function CourseTabLayout() {
  const screenOptions = useStackScreenOptions();
  return (
    <Stack screenOptions={screenOptions} screenLayout={({ children }) => <TabSwipe tab="course">{children}</TabSwipe>}>
      <Stack.Screen name="index" options={{ title: '코스' }} />
    </Stack>
  );
}
