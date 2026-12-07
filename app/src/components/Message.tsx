import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Card } from '@/components/Card';
import { noticeEntering } from '@/components/Motion';

import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 안내·오류 카드. 오류는 색(danger)만으로 구분하지 않는다: 아이콘 + "오류" 문구 (ADR-017)
 * 나타날 때 제자리에서 옅게 나타난다 (빈 상태·오류 공통, docs/product/motion.md).
 */
export function Message({
  title,
  body,
  meta,
  tone = 'neutral',
  children,
}: {
  title: string;
  body?: string;
  meta?: string;
  tone?: 'neutral' | 'error';
  children?: ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const isError = tone === 'error';
  return (
    <Animated.View entering={noticeEntering}>
      <Card style={isError ? styles.errorCard : undefined} accessibilityRole={isError ? 'alert' : undefined}>
        {isError ? (
          <View style={styles.errorLabelRow}>
            <View style={styles.errorIcon}>
              <Text style={styles.errorIconText}>!</Text>
            </View>
            <Text style={styles.errorLabel}>오류</Text>
          </View>
        ) : null}
        <Text style={styles.messageTitle} lineBreakStrategyIOS="hangul-word">{title}</Text>
        {body ? <Text style={styles.muted} lineBreakStrategyIOS="hangul-word">{body}</Text> : null}
        {meta ? <Text style={styles.meta}>{meta}</Text> : null}
        {children}
      </Card>
    </Animated.View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    errorCard: { borderColor: c.danger },
    errorLabelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: -spacing.sm },
    errorIcon: {
      width: size.statusIcon,
      height: size.statusIcon,
      borderRadius: radius.pill,
      backgroundColor: c.dangerMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorIconText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.danger },
    errorLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.danger },
    messageTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
  });
