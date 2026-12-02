import { StyleSheet, Text, View } from 'react-native';

import { deadlineBadge, type PlaceDeadline } from '@/lib/placeDeadline';
import { fontSize, fontWeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 마감 배지: "12월 31일까지" · "내일까지" · "오늘까지" · "끝났어요".
 * 7일 이내(urgent)는 코랄 연한 채움, 그 뒤는 회색, 끝난 것은 흐린 회색. 마감이 없으면 그리지 않는다.
 */
export function DeadlineBadge({ deadline, now }: { deadline: PlaceDeadline | null; now?: Date }) {
  const styles = useThemedStyles(makeStyles);
  const badge = deadlineBadge(deadline, now ?? new Date());
  if (badge === null) return null;
  return (
    <View style={[styles.badge, styles[badge.tone]]} accessible accessibilityLabel={badge.a11yLabel}>
      <Text style={[styles.text, styles[`${badge.tone}Text`]]}>{badge.label}</Text>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    badge: {
      alignSelf: 'flex-start',
      borderRadius: radius.pill,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs / 2,
    },
    urgent: { backgroundColor: c.accentMuted },
    upcoming: { backgroundColor: c.surfaceMuted },
    ended: { backgroundColor: c.surfaceMuted },
    text: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold },
    urgentText: { color: c.accentOnMuted },
    upcomingText: { color: c.textSecondary },
    endedText: { color: c.textTertiary },
  });
