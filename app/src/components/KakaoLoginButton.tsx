import { ActivityIndicator, StyleSheet, Text } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 카카오 로그인 버튼 (카카오 브랜드 색: kakao / textOnKakao 토큰, 라이트·다크 동일) */
export function KakaoLoginButton({ onPress, loading }: { onPress: () => void; loading?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <PressableScale
      feedback="button"
      accessibilityRole="button"
      accessibilityLabel="카카오로 로그인"
      accessibilityState={{ disabled: !!loading, busy: !!loading }}
      onPress={onPress}
      disabled={loading}
      style={[styles.base, loading && styles.dimmed]}
    >
      {loading ? <ActivityIndicator color={colors.textOnKakao} /> : <Text style={styles.label}>카카오로 로그인</Text>}
    </PressableScale>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    base: {
      minHeight: size.minTouch,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.kakao,
    },
    dimmed: { opacity: 0.6 },
    label: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textOnKakao },
  });
