import { Linking, StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { cheaperLine, parkingAccessibilityLabel, parkingLine, type ParkingSpot } from '@/lib/parking';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

const open = (url: string) => {
  Linking.openURL(url).catch(() => console.log('[parking] map open failed'));
};

/**
 * 장소 아래 주차장 한 줄: "주차 · 이름 거리 · 공영 · 요금". 누르면 카카오맵.
 * 더 싼 곳이 있으면 아래 작은 줄 "근처 ○○이 더 싸요 (요금)"도 카카오맵으로 연다.
 */
export function ParkingLine({ spot }: { spot: ParkingSpot | undefined }) {
  const styles = useThemedStyles(makeStyles);
  const best = spot?.best;
  if (!best) return null;
  const cheaper = spot.cheaper;
  return (
    <View style={styles.card}>
      <PressableScale feedback="row" accessibilityRole="link" accessibilityLabel={parkingAccessibilityLabel(best)} onPress={() => open(best.kakao_map_url)} style={styles.row}>
        <Text style={styles.line} lineBreakStrategyIOS="hangul-word">{parkingLine(best)}</Text>
      </PressableScale>
      {cheaper ? (
        <PressableScale feedback="row" accessibilityRole="link" accessibilityLabel={`${cheaperLine(cheaper)}. 카카오맵에서 보기`} onPress={() => open(cheaper.kakao_map_url)} style={styles.row}>
          <Text style={styles.cheaper} lineBreakStrategyIOS="hangul-word">{cheaperLine(cheaper)}</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: { backgroundColor: c.surfaceMuted, borderRadius: radius.md, paddingHorizontal: spacing.md },
    row: { minHeight: size.minTouch, justifyContent: 'center', paddingVertical: spacing.xs },
    line: { fontSize: fontSize.caption, lineHeight: lineHeight.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    cheaper: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.accentText },
  });
