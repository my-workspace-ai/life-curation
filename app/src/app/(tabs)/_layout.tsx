import { NativeTabs } from 'expo-router/native-tabs';

import { useTheme } from '@/theme/useTheme';

/**
 * 하단 탭 (iOS 네이티브 탭 바): 홈 / 내 장소 / 코스 / 설정.
 * 탭마다 안에 Stack 을 두어 자체 헤더 제목을 갖는다. 게시물·관리자·분석 결과는 루트 Stack 이 탭 위에 띄운다.
 * 선택한 탭은 채운 아이콘 + 코랄 글자색(accentText: 흰·검은 배경 모두 대비 4.5:1 이상)으로 표시한다.
 */
export default function TabsLayout() {
  const { colors } = useTheme();
  return (
    <NativeTabs
      tintColor={colors.accentText}
      iconColor={{ default: colors.textSecondary, selected: colors.accentText }}
      labelStyle={{ default: { color: colors.textSecondary }, selected: { color: colors.accentText } }}
      backgroundColor={colors.chrome}
      shadowColor={colors.chromeBorder}
    >
      <NativeTabs.Trigger name="(home)" contentStyle={{ backgroundColor: colors.background }}>
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} md="home" />
        <NativeTabs.Trigger.Label>홈</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="my" contentStyle={{ backgroundColor: colors.background }}>
        <NativeTabs.Trigger.Icon sf={{ default: 'bookmark', selected: 'bookmark.fill' }} md="bookmark" />
        <NativeTabs.Trigger.Label>내 장소</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="course" contentStyle={{ backgroundColor: colors.background }}>
        <NativeTabs.Trigger.Icon sf={{ default: 'map', selected: 'map.fill' }} md="map" />
        <NativeTabs.Trigger.Label>코스</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings" contentStyle={{ backgroundColor: colors.background }}>
        <NativeTabs.Trigger.Icon sf={{ default: 'gearshape', selected: 'gearshape.fill' }} md="settings" />
        <NativeTabs.Trigger.Label>설정</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
