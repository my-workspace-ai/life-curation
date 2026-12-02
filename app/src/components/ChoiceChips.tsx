import { StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

export interface Choice {
  value: string;
  label: string;
  /** 화면 낭독기용 (라벨만으로 모호할 때) */
  accessibilityLabel?: string;
}

/**
 * 여러 줄로 감기는 선택 칩 (코스 만들기 입력용). 고른 칩은 accentMuted 채움 + accentOnMuted 글자 (ADR-018).
 * 하나만 고르는 줄과 여러 개를 고르는 줄 모두 쓴다: 고른 상태는 selected 로 받고 누르면 onToggle 만 부른다.
 */
export function ChoiceChips({
  title,
  choices,
  selected,
  onToggle,
  multiple = false,
}: {
  title: string;
  choices: Choice[];
  selected: ReadonlySet<string>;
  onToggle: (value: string) => void;
  multiple?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.group} accessibilityRole={multiple ? undefined : 'radiogroup'}>
      <Text style={styles.title}>{title}</Text>
      <View style={styles.row}>
        {choices.map((c) => {
          const active = selected.has(c.value);
          return (
            <PressableScale
              feedback="chip"
              key={c.value}
              accessibilityRole={multiple ? 'checkbox' : 'radio'}
              accessibilityState={multiple ? { checked: active } : { selected: active }}
              accessibilityLabel={c.accessibilityLabel ?? `${title} ${c.label}`}
              onPress={() => onToggle(c.value)}
              hitSlop={spacing.xs}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {multiple && active ? `✓ ${c.label}` : c.label}
              </Text>
            </PressableScale>
          );
        })}
      </View>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    group: { gap: spacing.sm },
    title: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    chip: {
      minHeight: size.chipHeight,
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      borderRadius: radius.pill,
      backgroundColor: c.surfaceMuted,
    },
    chipActive: { backgroundColor: c.accentMuted },
    chipText: { fontSize: fontSize.body, color: c.textPrimary },
    chipTextActive: { color: c.accentOnMuted, fontWeight: fontWeight.semibold },
  });
