import { Pressable, StyleSheet, Text } from 'react-native';

import { fontSize, fontWeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

type Props = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
  /** 화면 낭독기용 (라벨만으로 대상이 모호할 때. 예: 장소가 여러 개인 카드의 지도 버튼) */
  accessibilityLabel?: string;
  accessibilityHint?: string;
};

export function Button({ label, onPress, variant = 'primary', disabled, accessibilityLabel, accessibilityHint }: Props) {
  const styles = useThemedStyles(makeStyles);
  const primary = variant === 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.base,
        primary ? styles.primary : styles.secondary,
        (pressed || disabled) && styles.dimmed,
      ]}
    >
      <Text style={[styles.label, primary ? styles.labelPrimary : styles.labelSecondary]}>{label}</Text>
    </Pressable>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    base: {
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.md,
      alignItems: 'center',
    },
    // 코랄 채움 → 글자는 textOnAccent
    primary: { backgroundColor: c.accent },
    secondary: {
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    dimmed: { opacity: 0.6 },
    label: { fontSize: fontSize.body, fontWeight: fontWeight.semibold },
    labelPrimary: { color: c.textOnAccent },
    labelSecondary: { color: c.textPrimary },
  });
