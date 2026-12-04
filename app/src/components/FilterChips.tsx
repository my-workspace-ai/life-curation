import { Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { useTabSwipeBlock } from '@/components/TabSwipe';
import type { FilterOption } from '@/lib/postFilter';
import { fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 한 줄짜리 선택 칩 (가로 스크롤). "전체" + 옵션들, 하나만 고른다. 고른 칩을 다시 누르면 "전체".
 * 고른 칩은 accentMuted 채움 + accentOnMuted 글자, 나머지는 surfaceMuted (ADR-018).
 */
export function FilterChips({
  title,
  options,
  selected,
  onSelect,
}: {
  title: string;
  options: FilterOption[];
  selected: string | null;
  onSelect: (value: string | null) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const swipeBlock = useTabSwipeBlock();
  if (options.length === 0) return null;
  const items: Array<{ value: string | null; label: string; count?: number }> = [
    { value: null, label: '전체' },
    ...options.map((o) => ({ value: o.label, label: o.label, count: o.count })),
  ];
  return (
    <View style={styles.group}>
      <Text style={styles.title}>{title}</Text>
      <ScrollView {...swipeBlock} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
        {items.map((item) => {
          const active = item.value === selected;
          return (
            <PressableScale
              feedback="chip"
              key={item.value ?? '__all__'}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={
                item.value === null ? `${title} 전체` : `${title} ${item.label}, ${item.count ?? 0}곳`
              }
              onPress={() => {
                Keyboard.dismiss();
                onSelect(active || item.value === null ? null : item.value);
              }}
              style={[styles.chip, active ? styles.chipActive : styles.chipIdle]}
            >
              <Text style={[styles.chipText, active ? styles.chipTextActive : styles.chipTextIdle]}>
                {item.label}
                {item.count !== undefined ? ` ${item.count}` : ''}
              </Text>
            </PressableScale>
          );
        })}
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    group: { gap: spacing.xs },
    title: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary },
    row: { gap: spacing.sm, paddingVertical: spacing.xs },
    chip: {
      minHeight: size.chipHeight,
      justifyContent: 'center',
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
    },
    chipIdle: { backgroundColor: c.surfaceMuted },
    chipActive: { backgroundColor: c.accentMuted },
    chipText: { fontSize: fontSize.body },
    chipTextIdle: { color: c.textSecondary },
    chipTextActive: { color: c.accentOnMuted, fontWeight: fontWeight.semibold },
  });
