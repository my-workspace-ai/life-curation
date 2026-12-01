import { useEffect, useRef } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
  type EntryExitAnimationFunction,
} from 'react-native-reanimated';

import { bookmark, momentMotion, motion, spacing } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

type Shape = { width: number; height: number; notch: number };

/**
 * 책갈피 모양 하나: 세로 띠 + 아래쪽 V 홈.
 * 홈은 카드 바탕색(surface) 삼각형을 겹쳐 그린다. 그래서 surface 카드 위에서만 쓴다.
 */
function Ribbon({ shape, color }: { shape: Shape; color: string }) {
  const { colors } = useTheme();
  const half = shape.width / 2;
  return (
    <View style={{ width: shape.width, height: shape.height, backgroundColor: color }}>
      <View
        style={[
          notchBase,
          {
            borderLeftWidth: half,
            borderRightWidth: half,
            borderBottomWidth: shape.notch,
            borderBottomColor: colors.surface,
          },
        ]}
      />
    </View>
  );
}

const notchBase: ViewStyle = {
  position: 'absolute',
  left: 0,
  bottom: 0,
  width: 0,
  height: 0,
  borderLeftColor: 'transparent',
  borderRightColor: 'transparent',
};

/**
 * 게시물 상세 장소 카드의 "다녀옴" 책갈피 (카드 오른쪽 위).
 * 처음 그릴 때는 지금 상태 그대로, 이후 가 봤어요를 누르면 위에서 접히듯 내려오고 취소하면 말려 올라간다.
 */
export function VisitBookmark({ visited }: { visited: boolean }) {
  const { colors } = useTheme();
  const progress = useSharedValue(visited ? 1 : 0);
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const half = momentMotion.foldMs / 2;
    progress.value = visited
      ? withSequence(
          withTiming(momentMotion.foldOvershoot, { duration: half, easing: Easing.out(Easing.cubic) }),
          withTiming(1, { duration: half, easing: Easing.inOut(Easing.quad) }),
        )
      : withTiming(0, { duration: motion.exitMs, easing: Easing.in(Easing.cubic) });
  }, [visited, progress]);

  const style = useAnimatedStyle(() => ({
    opacity: Math.min(1, progress.value * 2),
    transform: [{ scaleY: progress.value }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.visitAnchor, style]}
    >
      <Ribbon shape={bookmark.visit} color={colors.accent} />
    </Animated.View>
  );
}

/**
 * 분석 결과 요약 카드의 저장 책갈피 (카드 오른쪽 위).
 * - strong(새로 저장): 위에서 내려와 꽂힌다
 * - weak(이미 저장한 게시물): 연한 색으로 제자리에서 나타난다
 */
export function SaveBookmark({ strength }: { strength: 'strong' | 'weak' }) {
  const { colors } = useTheme();
  const strong = strength === 'strong';
  const drop = useSharedValue(strong ? -momentMotion.dropOffset : 0);
  const opacity = useSharedValue(0);

  useEffect(() => {
    if (strong) {
      drop.value = withTiming(0, { duration: momentMotion.dropMs, easing: Easing.out(Easing.back(1.4)) });
      opacity.value = withTiming(1, { duration: momentMotion.dropMs / 2 });
    } else {
      opacity.value = withTiming(1, { duration: momentMotion.fadeMs });
    }
  }, [strong, drop, opacity]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ translateY: drop.value }] }));

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.saveAnchor, style]}
    >
      <Ribbon shape={bookmark.save} color={strong ? colors.accent : colors.accentMuted} />
    </Animated.View>
  );
}

/** 결과 장소 카드: 순서대로 짧은 간격을 두고 아래에서 떠오른다 (cardEntering 과 같은 움직임 + 지연) */
export function staggeredEntering(index: number): EntryExitAnimationFunction {
  const delay = Math.min(index, momentMotion.staggerMax) * momentMotion.staggerMs;
  return () => {
    'worklet';
    return {
      initialValues: { opacity: 0, transform: [{ translateY: motion.enterOffset }] },
      animations: {
        opacity: withDelay(delay, withTiming(1, { duration: motion.enterMs })),
        transform: [{ translateY: withDelay(delay, withSpring(0, motion.spring)) }],
      },
    };
  };
}

const styles = StyleSheet.create({
  visitAnchor: { position: 'absolute', top: 0, right: spacing.sm, transformOrigin: 'top' },
  saveAnchor: { position: 'absolute', top: 0, right: spacing.xl },
});
