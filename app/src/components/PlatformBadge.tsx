import { StyleSheet, Text, View } from 'react-native';

import { PLATFORM_LABEL, type SavedPlatform } from '@/lib/analyzeClient';
import { fontSize, fontWeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

export function PlatformBadge({ platform }: { platform: SavedPlatform }) {
  const styles = useThemedStyles(makeStyles);
  const label = PLATFORM_LABEL[platform] ?? platform;
  return (
    <View style={styles.badge} accessible accessibilityLabel={`플랫폼 ${label}`}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    badge: {
      alignSelf: 'flex-start',
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.medium, color: c.textSecondary },
  });
