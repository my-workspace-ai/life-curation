import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from 'react-native-reanimated';

import { PressableScale } from '@/components/PressableScale';
import { dragOffset, settleSnap, stepSnap, type SheetSnap } from '@/lib/courseMap';
import { courseMap, motion, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

const SNAP_LABEL: Record<SheetSnap, string> = { peek: '접힘', half: '반쯤 펼침', full: '모두 펼침' };
const DRAG_SLOP = 4;

/**
 * 지도 위 하단 시트 (접힘·반·모두 펼침). 손잡이와 header 를 끌어 높이를 바꾸고, 내용은 안쪽 ScrollView 가 스크롤한다.
 * 손을 떼면 가까운 단계에 스프링으로 붙는다 (lib/courseMap.ts settleSnap). '동작 줄이기'면 바로 옮긴다.
 * 스프링이 움직이는 도중에 다시 잡으면 그 자리에서 멈추고 이어서 끈다.
 * 높이는 그대로 두고 아래로 밀어 내리므로, 부른 쪽은 가려진 높이(full - 현재)만큼 내용 아래 여백을 준다.
 */
export function CourseSheet({
  heights,
  snap,
  onSnap,
  header,
  children,
}: {
  heights: Record<SheetSnap, number>;
  snap: SheetSnap;
  onSnap: (snap: SheetSnap) => void;
  header: ReactNode;
  children: ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const reduced = useReducedMotion();
  const offset = useSharedValue(heights.full - heights[snap]);

  // PanResponder 는 한 번만 만들고 최신 값은 ref 로 읽는다
  const latest = useRef({ heights, snap, onSnap, reduced });
  latest.current = { heights, snap, onSnap, reduced };
  const move = useRef((to: number) => {
    offset.value = latest.current.reduced ? to : withSpring(to, motion.spring);
  }).current;

  // 끄는 중인지와 잡은 순간의 위치
  const dragging = useRef(false);
  const grabbed = useRef(0);

  useEffect(() => {
    // 끄는 중에는 손가락을 따른다 (놓을 때 settle 이 맞춘다)
    if (dragging.current) return;
    move(heights.full - heights[snap]);
  }, [heights, snap, move]);

  const pan = useMemo(() => {
    const settle = (dy: number, vy: number) => {
      const { heights: h, snap: from, onSnap: emit } = latest.current;
      dragging.current = false;
      const next = settleSnap(h.full - dragOffset(grabbed.current, dy, h), vy, h, from);
      move(h.full - h[next]);
      if (next !== from) emit(next);
    };
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > DRAG_SLOP && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: () => {
        cancelAnimation(offset);
        dragging.current = true;
        grabbed.current = offset.value;
      },
      onPanResponderMove: (_e, g) => {
        offset.value = dragOffset(grabbed.current, g.dy, latest.current.heights);
      },
      onPanResponderRelease: (_e, g) => settle(g.dy, g.vy),
      onPanResponderTerminate: (_e, g) => settle(g.dy, 0),
    });
  }, [move, offset]);

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));

  return (
    <Animated.View style={[styles.sheet, { height: heights.full }, sheetStyle]}>
      <View {...pan.panHandlers} style={styles.top}>
        <PressableScale
          feedback="link"
          accessibilityRole="adjustable"
          accessibilityLabel="코스 목록 높이"
          accessibilityValue={{ text: SNAP_LABEL[snap] }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => onSnap(stepSnap(snap, e.nativeEvent.actionName === 'increment' ? 1 : -1))}
          onPress={() => onSnap(snap === 'full' ? 'half' : stepSnap(snap, 1))}
          style={styles.handleArea}
        >
          <View style={styles.handle} />
        </PressableScale>
        {header}
      </View>
      {children}
    </Animated.View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    sheet: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: c.background,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      shadowColor: c.textPrimary,
      shadowOpacity: courseMap.shadow.opacity,
      shadowRadius: courseMap.shadow.radius,
      shadowOffset: { width: 0, height: courseMap.shadow.offsetY },
    },
    top: { paddingBottom: spacing.md, paddingHorizontal: spacing.xl },
    handleArea: { alignItems: 'center', paddingVertical: spacing.md },
    handle: {
      width: courseMap.sheet.handleWidth,
      height: courseMap.sheet.handleHeight,
      borderRadius: radius.pill,
      backgroundColor: c.border,
    },
  });
