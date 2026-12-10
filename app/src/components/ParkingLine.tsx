import { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { chooseParking, otherParkingLabel, otherParkingLine, parkingAccessibilityLabel, parkingLine, type ParkingSpot } from '@/lib/parking';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

const open = (url: string) => {
  Linking.openURL(url).catch(() => console.log('[parking] map open failed'));
};

/**
 * 장소 아래 주차장 한 곳: "주차 · 이름 거리 · 공영 · 요금". 누르면 카카오맵.
 * 가까운 곳과 더 싼 곳 중 하나만 보여 주고(규칙은 lib/parking.ts chooseParking), 나머지는 "더 싼 주차장 보기" 같은 글자 링크로 펼친다.
 */
export function ParkingLine({ spot }: { spot: ParkingSpot | undefined }) {
  const styles = useThemedStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  const choice = chooseParking(spot);
  if (!choice) return null;
  const { main, other, otherIs } = choice;
  return (
    <View style={styles.card}>
      <PressableScale feedback="row" accessibilityRole="link" accessibilityLabel={parkingAccessibilityLabel(main)} onPress={() => open(main.kakao_map_url)} style={styles.row}>
        <Text style={styles.line} lineBreakStrategyIOS="hangul-word">{parkingLine(main)}</Text>
      </PressableScale>
      {other && otherIs && expanded ? (
        <PressableScale feedback="row" accessibilityRole="link" accessibilityLabel={`${otherParkingLine(other, otherIs)}. 카카오맵에서 보기`} onPress={() => open(other.kakao_map_url)} style={styles.row}>
          <Text style={styles.line} lineBreakStrategyIOS="hangul-word">{otherParkingLine(other, otherIs)}</Text>
        </PressableScale>
      ) : null}
      {other && otherIs ? (
        <PressableScale feedback="link" accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded((v) => !v)} style={styles.row}>
          <Text style={styles.toggle} lineBreakStrategyIOS="hangul-word">{otherParkingLabel(otherIs, expanded)}</Text>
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
    toggle: { fontSize: fontSize.caption, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.accentText },
  });
