import { useEffect, useRef, type ReactNode } from 'react';
import { useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { scheduleOnRN } from 'react-native-worklets';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  interpolateColor,
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
  type EntryExitAnimationFunction,
} from 'react-native-reanimated';

import { haptic } from '@/lib/haptics';
import { flyAwayFrame, staggerDelay } from '@/lib/motionPolicy';
import { motion, radius, size } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/*
 * 등장·퇴장 프리셋. 원칙(docs/product/motion.md 2절):
 * - 투명도는 움직임이 아니라서 '동작 줄이기'에서도 그대로 애니메이션한다 (ReduceMotion.Never)
 * - 이동·크기 변화는 Reanimated 기본값(ReduceMotion.System)이라 '동작 줄이기'면 건너뛴다
 * 같은 프리셋 하나가 평소에는 "떠오름", 동작 줄이기에서는 "옅게 나타남"이 된다.
 */
const NEVER = ReduceMotion.Never;

function enteringAt(delay: number): EntryExitAnimationFunction {
  return () => {
    'worklet';
    return {
      initialValues: {
        opacity: 0,
        transform: [{ translateY: motion.enterOffset }],
      },
      animations: {
        opacity: withDelay(delay, withTiming(1, { duration: motion.enterMs, reduceMotion: NEVER }), NEVER),
        transform: [{ translateY: withDelay(delay, withSpring(0, motion.spring)) }],
      },
    };
  };
}

/** 새 카드: 살짝 아래에서 떠오르며 나타난다 */
export const cardEntering: EntryExitAnimationFunction = enteringAt(0);

/** 결과 장소 카드: 순서대로 짧은 간격을 두고 떠오른다 (cardEntering + 지연) */
export function staggeredEntering(index: number): EntryExitAnimationFunction {
  return enteringAt(staggerDelay(index));
}

/** 지운 카드: 짧게 작아지며 사라지고, 남은 카드는 cardLayout 으로 자리를 메운다 */
export const cardExiting: EntryExitAnimationFunction = () => {
  'worklet';
  return {
    initialValues: { opacity: 1, transform: [{ scale: 1 }] },
    animations: {
      opacity: withTiming(0, { duration: motion.exitMs, reduceMotion: NEVER }),
      transform: [{ scale: withTiming(motion.exitScale, { duration: motion.exitMs }) }],
    },
  };
};

/** 내용이 제자리에서 옅게 나타남 (펼친 상세, 안내 문구, 불러온 뒤 내용) */
export const fadeEntering = FadeIn.duration(motion.enterMs).reduceMotion(NEVER);
/** 작은 안내가 나타남 (오류·확인 문구처럼 바로 읽혀야 하는 것) */
export const noticeEntering = FadeIn.duration(motion.exitMs).reduceMotion(NEVER);
/** 내용이 제자리에서 옅게 사라짐 */
export const fadeExiting = FadeOut.duration(motion.exitMs).reduceMotion(NEVER);

/** 목록 안에서 위치·높이가 바뀔 때 (삭제 뒤 당겨짐, 수정으로 높이 변화). 동작 줄이기면 바로 옮긴다 */
export const cardLayout = LinearTransition.springify()
  .damping(motion.spring.damping)
  .stiffness(motion.spring.stiffness)
  .mass(motion.spring.mass);

/**
 * 불러오기가 끝나 나타나는 내용을 옅게 보여 준다 (로딩 표시 → 내용).
 * 마운트될 때만 나타나므로 새로고침으로 내용이 바뀌면 다시 깜박이지 않는다.
 */
export function Appear({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <Animated.View entering={fadeEntering} style={style}>
      {children}
    </Animated.View>
  );
}

/**
 * 목록의 카드 하나를 감싸 추가·삭제·위치 이동을 애니메이션한다.
 * removing 이 true 가 되면 오른쪽으로 기울며 날아간 뒤 onRemoved 를 부른다
 * (FlatList 셀 안에서는 exiting 이 안정적으로 돌지 않아 직접 움직인다).
 * - 서버 삭제는 부른 쪽이 확인 즉시 시작한다. onRemoved 는 화면 목록에서 빼는 일만 한다.
 * - onRemoved 는 애니메이션이 끊겨도(finished=false) 날아가기 한 번에 한 번만 부른다.
 *   날아가는 도중 카드가 사라지면(필터·화면 이탈) 그때 부른다. 부른 쪽은 아직 지우는 중인지 확인하고 반영한다.
 * - removing 이 false 로 돌아오면(삭제 실패) 제자리로 되돌린다.
 * - 햅틱: 날아가기 시작할 때 destructive. 실패 햅틱은 부른 쪽의 실패 안내(lib/haptics.ts alertFailure)가 낸다.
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
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  // 최신 콜백 (매 렌더 새로 만들어진다)
  const onRemovedRef = useRef(onRemoved);
  onRemovedRef.current = onRemoved;
  // 이번 날아가기에서 onRemoved 를 불렀는지. 날아가는 중이 아니면 null
  const flight = useRef<{ done: boolean } | null>(null);
  // 처음부터 removing 으로 마운트됐는지 (FlatList 가 날아가는 셀을 다시 그린 경우)
  const mountedRemoving = useRef(removing);

  useEffect(() => {
    if (!removing) {
      if (flight.current) {
        // 삭제가 취소됐다(실패): 중단된 애니메이션의 완료 콜백은 무시하고 제자리로
        flight.current.done = true;
        flight.current = null;
        progress.value = withTiming(0, { duration: motion.exitMs, reduceMotion: NEVER });
      }
      return;
    }
    // 지우기가 실제로 시작됐다 (확인 창에서 "삭제"를 누른 뒤). 날아가는 중에 다시 마운트된 셀은 울리지 않는다
    if (!mountedRemoving.current) haptic('destructive');
    mountedRemoving.current = false;
    const current = { done: false };
    flight.current = current;
    const finish = () => {
      if (current.done) return;
      current.done = true;
      onRemovedRef.current?.();
    };
    progress.value = withTiming(1, { duration: motion.flyAwayMs, easing: Easing.in(Easing.cubic), reduceMotion: NEVER }, () => {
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

  // 진행률 하나로 투명도·이동·기울기를 함께 움직인다. 동작 줄이기면 제자리에서 옅어지기만 한다 (lib/motionPolicy.ts flyAwayFrame)
  const flyStyle = useAnimatedStyle(() => {
    const f = flyAwayFrame(progress.value, width, reduced);
    return { opacity: f.opacity, transform: [{ translateX: f.translateX }, { rotate: `${f.rotateDeg}deg` }] };
  });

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
    glow.value = withSequence(
      withTiming(1, { duration: motion.exitMs, reduceMotion: NEVER }),
      withTiming(0, { duration: motion.highlightMs, reduceMotion: NEVER }),
    );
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
