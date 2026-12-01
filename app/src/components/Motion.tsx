import { useEffect, type ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import Animated, {
  interpolateColor,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  type EntryExitAnimationFunction,
} from 'react-native-reanimated';

import { motion, radius, size } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/** 새 카드: 살짝 아래에서 떠오르며 나타난다 */
export const cardEntering: EntryExitAnimationFunction = () => {
  'worklet';
  return {
    initialValues: {
      opacity: 0,
      transform: [{ translateY: motion.enterOffset }],
    },
    animations: {
      opacity: withTiming(1, { duration: motion.enterMs }),
      transform: [{ translateY: withSpring(0, motion.spring) }],
    },
  };
};

/** 지운 카드: 짧게 작아지며 사라지고, 남은 카드는 cardLayout 으로 자리를 메운다 */
export const cardExiting: EntryExitAnimationFunction = () => {
  'worklet';
  return {
    initialValues: { opacity: 1, transform: [{ scale: 1 }] },
    animations: {
      opacity: withTiming(0, { duration: motion.exitMs }),
      transform: [{ scale: withTiming(motion.exitScale, { duration: motion.exitMs }) }],
    },
  };
};

/** 목록 안에서 위치·높이가 바뀔 때 (삭제 뒤 당겨짐, 수정으로 높이 변화) */
export const cardLayout = LinearTransition.springify()
  .damping(motion.spring.damping)
  .stiffness(motion.spring.stiffness)
  .mass(motion.spring.mass);

/** 목록의 카드 하나를 감싸 추가·삭제·위치 이동을 애니메이션한다 */
export function AnimatedCard({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <Animated.View entering={cardEntering} exiting={cardExiting} layout={cardLayout} style={style}>
      {children}
    </Animated.View>
  );
}

/** 위치만 부드럽게 옮긴다 (카드 아래 버튼처럼 목록 길이에 따라 밀리는 요소) */
export function AnimatedLayout({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <Animated.View layout={cardLayout} style={style}>
      {children}
    </Animated.View>
  );
}

/**
 * highlightKey 가 바뀌면(수정 저장 직후) 카드 테두리를 코랄로 잠깐 강조했다가 되돌린다.
 * 강조 테두리는 카드 위에 겹쳐 그리고 터치는 통과시킨다.
 */
export function HighlightFrame({ children, highlightKey }: { children: ReactNode; highlightKey: number }) {
  const { colors } = useTheme();
  const glow = useSharedValue(0);

  useEffect(() => {
    if (!highlightKey) return;
    glow.value = withSequence(withTiming(1, { duration: motion.exitMs }), withTiming(0, { duration: motion.highlightMs }));
  }, [highlightKey, glow]);

  const glowStyle = useAnimatedStyle(() => ({
    borderColor: interpolateColor(glow.value, [0, 1], ['transparent', colors.accent]),
  }));

  return (
    <Animated.View>
      {children}
      <Animated.View pointerEvents="none" style={[glowBase, glowStyle]} />
    </Animated.View>
  );
}

const glowBase: ViewStyle = {
  position: 'absolute',
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  borderRadius: radius.lg,
  borderWidth: size.highlightBorder,
};
