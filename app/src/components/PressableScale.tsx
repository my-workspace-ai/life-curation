import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, type GestureResponderEvent, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { usePressCanceled } from '@/components/TabSwipe';
import { haptic, type HapticIntent } from '@/lib/haptics';
import { defaultHaptic, pressedTarget, type PressFeedback } from '@/lib/motionPolicy';
import { duration, press } from '@/theme/tokens';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type PressState = { pressed: boolean };

export type PressableScaleProps = Omit<PressableProps, 'style' | 'children'> & {
  /** 누름 피드백 종류 (theme/tokens.ts press). 기본 card */
  feedback?: PressFeedback;
  /** 눌렀을 때 낼 햅틱. 주지 않으면 종류별 기본값(칩만 selection), null 이면 내지 않는다 */
  haptic?: HapticIntent | null;
  style?: StyleProp<ViewStyle> | ((state: PressState) => StyleProp<ViewStyle>);
  children?: ReactNode | ((state: PressState) => ReactNode);
};

/**
 * 앱의 모든 누를 수 있는 요소의 공용 래퍼 (Pressable 대신 쓴다).
 * 누르는 동안 줄이고 흐리게 했다가 떼면 스프링으로 돌아온다. 값과 규칙은 docs/product/motion.md 2절.
 * - '동작 줄이기'면 크기 변화 없이 흐림만 쓴다 (lib/motionPolicy.ts pressedTarget)
 * - 흐림은 움직임이 아니라서 '동작 줄이기'에서도 애니메이션한다 (ReduceMotion.Never)
 * - style·children 에 함수를 주면 Pressable 처럼 { pressed } 를 받는다
 * - style 의 transform 은 누름 축소가 덮어쓰므로 넣지 않는다. opacity 는 누름 흐림과 곱한다
 */
export function PressableScale({
  feedback = 'card',
  haptic: hapticIntent,
  style,
  children,
  onPress,
  onPressIn,
  onPressOut,
  ...rest
}: PressableScaleProps) {
  const reduced = useReducedMotion();
  const { scale: pressedScale, opacity: pressedOpacity } = pressedTarget(feedback, reduced);
  // 고르기 햅틱은 값이 바뀔 때만: 이미 고른 라디오·탭을 다시 누르면 내지 않는다
  const a11y = rest.accessibilityState;
  const alreadyChosen =
    (rest.accessibilityRole === 'radio' || rest.accessibilityRole === 'tab') && !!(a11y?.selected || a11y?.checked);
  const intent = hapticIntent === undefined ? (alreadyChosen ? null : defaultHaptic(feedback)) : hapticIntent;
  const progress = useSharedValue(0);
  const [pressed, setPressed] = useState(false);

  const state = { pressed };
  const resolvedStyle = typeof style === 'function' ? style(state) : style;
  const resolvedChildren = typeof children === 'function' ? children(state) : children;
  // 스타일에 이미 흐림(비활성·로딩)이 있으면 그 위에 곱한다
  const flatOpacity = StyleSheet.flatten(resolvedStyle)?.opacity;
  const baseOpacity = typeof flatOpacity === 'number' ? flatOpacity : 1;

  const animated = useAnimatedStyle(() => ({
    opacity: baseOpacity * (1 - (1 - pressedOpacity) * progress.value),
    transform: [{ scale: 1 - (1 - pressedScale) * progress.value }],
  }));

  const handlePressIn = (e: GestureResponderEvent) => {
    progress.value = withTiming(1, { duration: duration.press, reduceMotion: ReduceMotion.Never });
    setPressed(true);
    onPressIn?.(e);
  };
  const handlePressOut = (e: GestureResponderEvent) => {
    progress.value = reduced
      ? withTiming(0, { duration: duration.fast, reduceMotion: ReduceMotion.Never })
      : withSpring(0, press.releaseSpring);
    setPressed(false);
    onPressOut?.(e);
  };
  const canceled = usePressCanceled();
  const handlePress = onPress
    ? (e: GestureResponderEvent) => {
        if (canceled?.current) return;
        if (intent) haptic(intent);
        onPress(e);
      }
    : undefined;

  return (
    <AnimatedPressable
      {...rest}
      onPress={handlePress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={[resolvedStyle, animated]}
    >
      {resolvedChildren}
    </AnimatedPressable>
  );
}
