import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';

import { PressableScale } from '@/components/PressableScale';
import { drawerFrame } from '@/lib/motionPolicy';
import { drawerIcon, drawerMotion, duration, fade, fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 내 장소의 서랍 줄. 누르면 서랍 화면.
 * dropped > 0 이면 지난번에 본 뒤 내려간 곳이 있다: 책갈피가 서랍 안으로 한 번 내려가고 문구로 알려 준다.
 */
export function DrawerEntry({ count, dropped, onPress }: { count: number; dropped: number; onPress: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const note = dropped > 0 ? `${dropped}곳이 새로 내려왔어요` : '안 간 채 시간이 지난 곳이에요';
  return (
    <PressableScale
      feedback="card"
      accessibilityRole="button"
      accessibilityLabel={`서랍에 ${count}곳, ${note}`}
      accessibilityHint="서랍을 열어 다시 꺼내요"
      onPress={onPress}
      style={styles.card}
    >
      <DrawerIcon key={dropped > 0 ? `drop-${dropped}` : 'idle'} animate={dropped > 0} />
      <View style={styles.text}>
        <Text style={styles.title}>서랍 {count}곳</Text>
        <Text style={styles.note}>{note}</Text>
      </View>
      <Text style={styles.chevron} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        ›
      </Text>
    </PressableScale>
  );
}

/** 열린 서랍 그림과 그 안으로 내려가는 책갈피 */
function DrawerIcon({ animate }: { animate: boolean }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const reduced = useReducedMotion();
  const progress = useSharedValue(animate ? 0 : 1);

  useEffect(() => {
    if (!animate) return;
    progress.value = withDelay(
      duration.slow,
      withTiming(1, { duration: drawerMotion.ms, easing: Easing.in(Easing.cubic), reduceMotion: ReduceMotion.Never }),
      ReduceMotion.Never,
    );
  }, [animate, progress]);

  const style = useAnimatedStyle(() => {
    const f = drawerFrame(progress.value, 'down', reduced);
    return { opacity: f.opacity, transform: [{ translateY: f.translateY }] };
  });

  return (
    <View style={styles.icon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[styles.ribbon, { backgroundColor: colors.accent }, style]} />
      <View style={styles.front}>
        <View style={styles.handle} />
      </View>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: size.minTouch,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      padding: spacing.md,
    },
    text: { flex: 1, gap: spacing.xs },
    title: { fontSize: fontSize.body, fontWeight: fontWeight.bold, color: c.textPrimary },
    note: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textSecondary },
    chevron: { fontSize: fontSize.title, color: c.textTertiary },
    icon: { width: drawerIcon.width, height: drawerIcon.height, justifyContent: 'flex-end', overflow: 'hidden' },
    ribbon: {
      position: 'absolute',
      top: 0,
      alignSelf: 'center',
      width: fade.bookmark.width,
      height: fade.bookmark.height,
      borderTopLeftRadius: radius.sm / 2,
      borderTopRightRadius: radius.sm / 2,
    },
    front: {
      height: drawerIcon.front,
      borderRadius: radius.sm / 2,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.textTertiary,
      backgroundColor: c.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    handle: { width: drawerIcon.handleWidth, height: drawerIcon.handleHeight, borderRadius: radius.pill, backgroundColor: c.textTertiary },
  });
