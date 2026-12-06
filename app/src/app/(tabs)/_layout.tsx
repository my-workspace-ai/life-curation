import { NativeTabs } from 'expo-router/native-tabs';

import { TAB_ORDER } from '@/lib/tabSwipe';
import { useTheme } from '@/theme/useTheme';

const TAB_ICON = {
  '(home)': { sf: { default: 'house', selected: 'house.fill' }, md: 'home' },
  my: { sf: { default: 'bookmark', selected: 'bookmark.fill' }, md: 'bookmark' },
  course: { sf: { default: 'person.2', selected: 'person.2.fill' }, md: 'group' },
  settings: { sf: { default: 'gearshape', selected: 'gearshape.fill' }, md: 'settings' },
} as const;

/**
 * 하단 탭 (iOS 네이티브 탭 바): 홈(저장) / 내 장소(보기) / 같이 가기(코스·투표·친구) / 설정. 역할은 docs/product/ux-simplify.md 2절.
 * 순서는 옆으로 밀기와 함께 쓰는 lib/tabSwipe.ts TAB_ORDER 가 정한다.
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
      {TAB_ORDER.map(({ name, label }) => (
        <NativeTabs.Trigger key={name} name={name} contentStyle={{ backgroundColor: colors.background }}>
          <NativeTabs.Trigger.Icon {...TAB_ICON[name]} />
          <NativeTabs.Trigger.Label>{label}</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}
