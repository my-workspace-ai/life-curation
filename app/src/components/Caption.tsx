import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { fontSize, fontWeight, lineHeight, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 캡션 원문 (기본 접힘) */
export function Caption({ text }: { text: string }) {
  const styles = useThemedStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  return (
    <View style={styles.field}>
      <PressableScale
        feedback="link"
        onPress={() => setExpanded((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={expanded ? '캡션 원문 접기' : '캡션 원문 펼치기'}
        accessibilityState={{ expanded }}
        style={styles.captionHeader}
      >
        <Text style={styles.fieldLabel}>캡션 원문</Text>
        <Text style={styles.toggle}>{expanded ? '접기' : '펼치기'}</Text>
      </PressableScale>
      {expanded ? <Text style={styles.captionText}>{text}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    field: { gap: spacing.xs },
    fieldLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary },
    captionHeader: { minHeight: size.minTouch, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    toggle: { fontSize: fontSize.caption, color: c.accentText, fontWeight: fontWeight.medium },
    captionText: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
