import { StyleSheet, Text } from 'react-native';

import { fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';
import { PressableScale } from './PressableScale';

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
    <PressableScale
      feedback="button"
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      disabled={disabled}
      style={[
        styles.base,
        disabled ? styles.disabled : primary ? styles.primary : styles.secondary,
      ]}
    >
      <Text style={[styles.label, disabled ? styles.labelDisabled : primary ? styles.labelPrimary : styles.labelSecondary]} lineBreakStrategyIOS="hangul-word">
        {label}
      </Text>
    </PressableScale>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    base: {
      minHeight: size.minTouch,
      justifyContent: 'center',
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
    // 비활성 버튼은 회색으로 칠해 누를 수 없음을 드러낸다
    disabled: { backgroundColor: c.surfaceMuted },
    label: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, textAlign: 'center' },
    labelPrimary: { color: c.textOnAccent },
    labelSecondary: { color: c.textPrimary },
    labelDisabled: { color: c.textTertiary },
  });
