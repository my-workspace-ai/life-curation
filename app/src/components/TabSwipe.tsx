import { createContext, use, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { Keyboard, PanResponder, StyleSheet, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { enterShift, shiftFor, swipeDecision, swipeTarget, tabIndexOf, TAB_ORDER, type TabName } from '@/lib/tabSwipe';
import { duration, motion } from '@/theme/tokens';

/** 밀어서 옮겨 간 탭이 들어올 자리. 받은 탭이 초점을 받을 때 한 번 쓴다 */
type Entrance = { shift: number; opacity: number };
let pending: { tab: TabName; entrance: Entrance } | null = null;
/** 이미 그려진 탭을 보이기 전에 들어올 자리로 미리 옮긴다 (바뀐 순간 제자리가 비치지 않게) */
const placers = new Map<TabName, (e: Entrance) => void>();

const REST: Entrance = { shift: 0, opacity: 1 };

const SwipeBlockContext = createContext<() => void>(() => {});

/** 가로 스크롤처럼 옆 밀기를 먼저 써야 하는 요소에 펼쳐 넣는다. 여기서 시작한 손가락은 탭을 옮기지 않는다 */
export function useTabSwipeBlock() {
  const block = use(SwipeBlockContext);
  return useMemo(() => ({ onTouchStart: block }), [block]);
}

/**
 * 탭의 첫 화면을 감싸 옆으로 밀면 이웃 탭으로 옮긴다. 탭 바는 네이티브 그대로다.
 * 탭 안 Stack 의 screenLayout 으로 넣어 화면 파일은 바꾸지 않는다. 판단은 lib/tabSwipe.ts.
 * - 세로 스크롤이 먼저 시작됐으면 ScrollView 가 양보하지 않고, 밀기가 시작되면 안쪽 스크롤과 누름이 취소된다
 * - '동작 줄이기'면 따라 움직이지 않고 새 탭이 옅게 나타난다
 */
export function TabSwipe({ tab, children }: { tab: TabName; children: ReactNode }) {
  const index = tabIndexOf(tab);
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const initial = pending?.tab === tab ? pending.entrance : REST;
  const x = useSharedValue(initial.shift);
  const opacity = useSharedValue(initial.opacity);
  const focused = useRef(false);
  const blocked = useRef(false);
  const rejected = useRef(false);
  const startedAt = useRef(0);
  const latest = useRef({ width, reduced });
  latest.current = { width, reduced };

  const block = useCallback(() => {
    blocked.current = true;
  }, []);

  const settle = useCallback(() => {
    x.value = withSpring(0, motion.spring);
    opacity.value = withTiming(1, { duration: duration.fast, reduceMotion: ReduceMotion.Never });
  }, [x, opacity]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      placers.set(tab, (e) => {
        x.value = e.shift;
        opacity.value = e.opacity;
      });
      if (pending?.tab === tab) pending = null;
      settle();
      return () => {
        focused.current = false;
        // 네이티브 탭 전환(iOS 26은 서로 겹쳐 흐려진다)이 끝난 뒤에 제자리로 돌려 둔다
        setTimeout(() => {
          if (!focused.current && pending?.tab !== tab) settle();
        }, duration.slow);
      };
    }, [tab, x, opacity, settle]),
  );

  const pan = useMemo(() => {
    const release = (dx: number, vx: number) => {
      const { width: w, reduced: r } = latest.current;
      const to = swipeTarget({ index, dx, vx, width: w });
      const target = to === null ? undefined : TAB_ORDER[to];
      if (to === null || !target || !focused.current) {
        settle();
        return;
      }
      const entrance = { shift: enterShift(index, to, r), opacity: 0 };
      pending = { tab: target.name, entrance };
      placers.get(target.name)?.(entrance);
      router.navigate(target.href);
    };
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => {
        if (rejected.current || !focused.current) return false;
        const d = swipeDecision({
          dx: g.dx,
          dy: g.dy,
          startX: g.x0 || g.moveX - g.dx,
          width: latest.current.width,
          elapsedMs: Date.now() - startedAt.current,
          touches: g.numberActiveTouches,
          blocked: blocked.current,
        });
        rejected.current = d === 'reject';
        return d === 'claim';
      },
      onPanResponderGrant: () => cancelAnimation(x),
      onPanResponderMove: (_e, g) => {
        x.value = shiftFor({ index, dx: g.dx, width: latest.current.width, reduceMotion: latest.current.reduced });
      },
      // 다른 요소(스크롤)가 넘겨받으려 해도 손을 뗄 때까지 유지한다
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: (_e, g) => release(g.dx, g.vx),
      onPanResponderTerminate: settle,
    });
  }, [index, settle, x]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ translateX: x.value }] }));

  return (
    <SwipeBlockContext value={block}>
      <Animated.View
        {...pan.panHandlers}
        // 안쪽 요소의 onTouchStart(useTabSwipeBlock)보다 먼저 불린다
        onTouchStartCapture={() => {
          startedAt.current = Date.now();
          rejected.current = false;
          blocked.current = Keyboard.isVisible();
        }}
        style={[styles.flex, style]}
      >
        {children}
      </Animated.View>
    </SwipeBlockContext>
  );
}

const styles = StyleSheet.create({ flex: { flex: 1 } });
