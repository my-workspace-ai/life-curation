import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 화면 공용 카드 (홈·결과·안내). 여백·모서리·테두리를 한 곳에서 맞춘다 */
export function Card({
  children,
  style,
  accessibilityRole,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityRole?: 'alert' | 'summary';
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.card, style]} accessibilityRole={accessibilityRole}>
      {children}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.xl,
      gap: spacing.lg,
    },
  });
