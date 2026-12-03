import { useRef } from 'react';
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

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
  oneLine = false,
  disabled = false,
  more,
}: {
  title: string;
  choices: Choice[];
  selected: ReadonlySet<string>;
  onToggle: (value: string) => void;
  multiple?: boolean;
  /** 감지 않고 한 줄로 (가로 스크롤) */
  oneLine?: boolean;
  disabled?: boolean;
  /** 끝에 두는 펼침 칩 */
  more?: { label: string; accessibilityLabel: string; expanded: boolean; onPress: () => void };
}) {
  const styles = useThemedStyles(makeStyles);
  // 한 줄이면 처음에 고른 칩이 화면 밖에 있을 수 있어 그 자리로 옮긴다
  const line = useRef<ScrollViewInstance>(null);
  const revealed = useRef(false);
  const chips = choices.map((c) => {
    const active = selected.has(c.value);
    return (
      <PressableScale
        feedback="chip"
        key={c.value}
        accessibilityRole={multiple ? 'checkbox' : 'radio'}
        accessibilityState={multiple ? { checked: active, disabled } : { selected: active, disabled }}
        accessibilityLabel={c.accessibilityLabel ?? `${title} ${c.label}`}
        disabled={disabled}
        onPress={() => onToggle(c.value)}
        hitSlop={spacing.xs}
        onLayout={oneLine && active ? (e) => {
          if (revealed.current) return;
          revealed.current = true;
          line.current?.scrollTo({ x: Math.max(0, e.nativeEvent.layout.x - spacing.xxl), animated: false });
        } : undefined}
        style={[styles.chip, active && styles.chipActive]}
      >
        <Text style={[styles.chipText, active && styles.chipTextActive]}>
          {multiple && active ? `✓ ${c.label}` : c.label}
        </Text>
      </PressableScale>
    );
  });
  if (more) {
    chips.push(
      <PressableScale feedback="chip" key="more" accessibilityRole="button" accessibilityState={{ expanded: more.expanded, disabled }} accessibilityLabel={more.accessibilityLabel} disabled={disabled} onPress={more.onPress} hitSlop={spacing.xs} style={styles.chip}>
        <Text style={styles.chipText}>{more.label}</Text>
      </PressableScale>,
    );
  }
  return (
    <View style={styles.group} accessibilityRole={multiple ? undefined : 'radiogroup'}>
      <Text style={styles.title}>{title}</Text>
      {oneLine ? (
        <ScrollView ref={line} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.line}>
          {chips}
        </ScrollView>
      ) : (
        <View style={styles.row}>{chips}</View>
      )}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    group: { gap: spacing.sm },
    title: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    line: { flexDirection: 'row', gap: spacing.sm },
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
