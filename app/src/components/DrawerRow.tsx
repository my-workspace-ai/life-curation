import { useEffect, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';

import { cardLayout, fadeEntering } from '@/components/Motion';
import { PressableScale } from '@/components/PressableScale';
import { Thumbnail } from '@/components/Thumbnail';
import type { DrawerItem } from '@/lib/drawer';
import { drawerFrame } from '@/lib/motionPolicy';
import { formatSavedDate } from '@/lib/myPosts';
import { drawerMotion, fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 서랍 화면의 장소 한 줄. 누르면 게시물, 오른쪽 "꺼내기" */
export function DrawerRow({ item, leaving, disabled, onOpen, onTakeOut }: {
  item: DrawerItem;
  /** 꺼내는 중: 위로 올라가며 사라진다 */
  leaving: boolean;
  disabled: boolean;
  onOpen: () => void;
  onTakeOut: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const name = item.place.place_name ?? '이름 없는 장소';
  const date = formatSavedDate(item.post.createdAt);
  const meta = [item.place.category, date ? `${date} 저장` : null].filter(Boolean).join(' · ');
  return (
    <RisingRow leaving={leaving}>
      <View style={styles.row}>
        <PressableScale
          feedback="row"
          accessibilityRole="button"
          accessibilityLabel={[name, meta].filter(Boolean).join(', ')}
          accessibilityHint="저장한 게시물을 열어요"
          onPress={onOpen}
          style={styles.main}
        >
          <Thumbnail uri={item.post.thumbnailUrl} label="게시물 썸네일" small />
          <View style={styles.text}>
            <Text style={styles.name} numberOfLines={2}>
              {name}
            </Text>
            {meta ? <Text style={styles.meta}>{meta}</Text> : null}
          </View>
        </PressableScale>
        <PressableScale
          feedback="button"
          accessibilityRole="button"
          accessibilityLabel={`${name} 꺼내기`}
          accessibilityState={{ disabled: leaving || disabled }}
          disabled={leaving || disabled}
          onPress={onTakeOut}
          style={styles.action}
        >
          <Text style={styles.actionText}>꺼내기</Text>
        </PressableScale>
      </View>
    </RisingRow>
  );
}

function RisingRow({ leaving, children }: { leaving: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withTiming(leaving ? 1 : 0, { duration: drawerMotion.ms, easing: Easing.in(Easing.cubic), reduceMotion: ReduceMotion.Never });
  }, [leaving, progress]);

  const style = useAnimatedStyle(() => {
    const f = drawerFrame(progress.value, 'up', reduced);
    return { opacity: f.opacity, transform: [{ translateY: f.translateY }] };
  });
  return (
    <Animated.View entering={fadeEntering} layout={cardLayout}>
      <Animated.View style={style}>{children}</Animated.View>
    </Animated.View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.md,
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.md,
    },
    main: { flexGrow: 1, flexShrink: 1, flexBasis: size.thumbWidth * 2, flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: size.minTouch },
    text: { flex: 1, gap: spacing.xs },
    name: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    meta: { fontSize: fontSize.caption, color: c.textSecondary },
    action: {
      minHeight: size.minTouch,
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      borderRadius: radius.md,
      backgroundColor: c.accentMuted,
    },
    actionText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
  });
