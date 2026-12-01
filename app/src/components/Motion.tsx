import { useEffect, useRef, type ReactNode } from 'react';
import { useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { scheduleOnRN } from 'react-native-worklets';
import Animated, {
  Easing,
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

/**
 * 목록의 카드 하나를 감싸 추가·삭제·위치 이동을 애니메이션한다.
 * removing 이 true 가 되면 오른쪽으로 기울며 날아간 뒤 onRemoved 를 부른다
 * (FlatList 셀 안에서는 exiting 이 안정적으로 돌지 않아 직접 움직인다).
 * - 서버 삭제는 부른 쪽이 확인 즉시 시작한다. onRemoved 는 화면 목록에서 빼는 일만 한다.
 * - onRemoved 는 애니메이션이 끊겨도(finished=false) 날아가기 한 번에 한 번만 부른다.
 *   날아가는 도중 카드가 사라지면(필터·화면 이탈) 그때 부른다. 부른 쪽은 아직 지우는 중인지 확인하고 반영한다.
 * - removing 이 false 로 돌아오면(삭제 실패) 제자리로 되돌린다.
 */
export function AnimatedCard({
  children,
  style,
  removing = false,
  onRemoved,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  removing?: boolean;
  onRemoved?: () => void;
}) {
  const { width } = useWindowDimensions();
  const progress = useSharedValue(0);
  // 최신 콜백 (매 렌더 새로 만들어진다)
  const onRemovedRef = useRef(onRemoved);
  onRemovedRef.current = onRemoved;
  // 이번 날아가기에서 onRemoved 를 불렀는지. 날아가는 중이 아니면 null
  const flight = useRef<{ done: boolean } | null>(null);

  useEffect(() => {
    if (!removing) {
      if (flight.current) {
        // 삭제가 취소됐다: 끊긴 애니메이션 완료가 와도 무시하고 제자리로
        flight.current.done = true;
        flight.current = null;
        progress.value = withTiming(0, { duration: motion.exitMs });
      }
      return;
    }
    const current = { done: false };
    flight.current = current;
    const finish = () => {
      if (current.done) return;
      current.done = true;
      onRemovedRef.current?.();
    };
    progress.value = withTiming(1, { duration: motion.flyAwayMs, easing: Easing.in(Easing.cubic) }, () => {
      scheduleOnRN(finish);
    });
  }, [removing, progress]);

  // 날아가는 도중 언마운트되면 완료로 친다
  useEffect(
    () => () => {
      const current = flight.current;
      if (current && !current.done) {
        current.done = true;
        onRemovedRef.current?.();
      }
    },
    [],
  );

  const flyStyle = useAnimatedStyle(() => ({
    opacity: 1 - progress.value,
    transform: [
      { translateX: progress.value * width * motion.flyAwayDistance },
      { rotate: `${progress.value * motion.flyAwayRotateDeg}deg` },
    ],
  }));

  return (
    <Animated.View entering={cardEntering} exiting={cardExiting} layout={cardLayout} style={[style, flyStyle]}>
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
