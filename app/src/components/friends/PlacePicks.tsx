import { StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { haptic } from '@/lib/haptics';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

export interface PlacePick {
  key: string;
  name: string;
  detail: string | null;
}

/** 초대에 붙이거나 저장할 장소를 고른다. 눌러서 빼고 다시 넣는다 */
export function PlacePicks({ items, picked, onToggle, disabled = false }: { items: readonly PlacePick[]; picked: ReadonlySet<string>; onToggle: (key: string) => void; disabled?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View>
      {items.map((p) => {
        const on = picked.has(p.key);
        return (
          <PressableScale
            key={p.key}
            feedback="row"
            accessibilityRole="checkbox"
            accessibilityLabel={p.detail ? `${p.name}, ${p.detail}` : p.name}
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={() => {
              haptic('selection');
              onToggle(p.key);
            }}
            style={styles.row}
          >
            <View style={[styles.box, on && styles.boxOn]}>{on ? <Text style={styles.mark} allowFontScaling={false}>✓</Text> : null}</View>
            <View style={styles.grow}>
              <Text style={[styles.name, !on && styles.off]}>{p.name}</Text>
              {p.detail ? <Text style={styles.detail}>{p.detail}</Text> : null}
            </View>
          </PressableScale>
        );
      })}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    row: { minHeight: size.minTouch, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xs },
    grow: { flex: 1 },
    box: { width: size.indexBadge, height: size.indexBadge, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, backgroundColor: c.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
    boxOn: { backgroundColor: c.accent, borderColor: c.accent },
    mark: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.textOnAccent },
    name: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    off: { color: c.textTertiary },
    detail: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
  });
