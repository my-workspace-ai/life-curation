import { useEffect } from 'react';
import { useNavigation } from 'expo-router';
import { useReducedMotion } from 'react-native-reanimated';

type Tabs = { addListener: (type: string, f: (e: { data?: { isPrevented?: boolean; state?: { index: number; routes: ReadonlyArray<{ name: string }> } } }) => void) => () => void };

/** 탭 안 첫 화면에서 탭 묶음 (화면 → 탭 안 Stack → 탭) */
const useTabs = (): Tabs | undefined => useNavigation().getParent() as unknown as Tabs | undefined;

/**
 * 보고 있는 탭을 다시 누르면 맨 위로 옮긴다.
 * react-native-screens 는 첫 하위 View 를 따라가 ScrollView 를 찾으므로 TabSwipe 로 감싼 탭 화면의 ScrollView 를 찾지 못한다
 */
export function useTabScrollTop(toTop: (animated: boolean) => void): void {
  const navigation = useNavigation();
  const tabs = useTabs();
  const reduced = useReducedMotion();
  useEffect(
    () =>
      tabs?.addListener('tabPress', (e) => {
        if (!e.data?.isPrevented && navigation.isFocused()) toTop(!reduced);
      }),
    [tabs, navigation, reduced, toTop],
  );
}

/** 다른 탭으로 옮겼을 때. 탭 위에 다른 화면을 열거나 앱을 벗어난 때는 제외한다 */
export function useTabLeave(tab: string, onLeave: () => void): void {
  const tabs = useTabs();
  useEffect(
    () =>
      tabs?.addListener('state', (e) => {
        const s = e.data?.state;
        if (s && s.routes[s.index]?.name !== tab) onLeave();
      }),
    [tabs, tab, onLeave],
  );
}
