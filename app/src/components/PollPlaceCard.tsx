import type { ReactNode } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

type PlaceLike = { place_name: string; address: string | null; category: string | null; naver_map_url: string; kakao_map_url: string };

/** 투표 후보·결과 카드: 이름, 종류·주소, 한 줄(이유·득표), 지도 링크, 아래 버튼 */
export function PollPlaceCard({ place, line, highlighted = false, badge, children }: {
  place: PlaceLike;
  line?: string;
  highlighted?: boolean;
  badge?: string;
  children?: ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const open = (url: string) => {
    Linking.openURL(url).catch(() => console.log('[poll] map open failed'));
  };
  const meta = [place.category, place.address].filter(Boolean).join(' · ');
  return (
    <View style={[styles.card, highlighted && styles.highlighted]}>
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
      <Text style={styles.name} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{place.place_name}</Text>
      {meta ? <Text style={styles.meta}>{meta}</Text> : null}
      {line ? <Text style={[styles.line, highlighted && styles.onMuted]}>{line}</Text> : null}
      <View style={styles.row}>
        <TextLink label="네이버 지도" a11y={`${place.place_name} 네이버 지도에서 보기`} onMuted={highlighted} onPress={() => open(place.naver_map_url)} />
        <TextLink label="카카오맵" a11y={`${place.place_name} 카카오맵에서 보기`} onMuted={highlighted} onPress={() => open(place.kakao_map_url)} />
        {children}
      </View>
    </View>
  );
}

export function TextLink({ label, a11y, onPress, disabled = false, onMuted = false }: { label: string; a11y: string; onPress: () => void; disabled?: boolean; onMuted?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={styles.link}>
      <Text style={[styles.linkText, onMuted && styles.onMuted, disabled && styles.linkDisabled]}>{label}</Text>
    </PressableScale>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.lg, gap: spacing.xs },
    onMuted: { color: c.accentOnMuted },
    highlighted: { borderColor: c.accent, backgroundColor: c.accentMuted },
    badge: { alignSelf: 'flex-start', backgroundColor: c.accent, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs / 2 },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.textOnAccent },
    name: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    meta: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    line: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.accentText },
    row: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.lg },
    link: { minHeight: size.minTouch, justifyContent: 'center' },
    linkText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    linkDisabled: { color: c.textTertiary },
  });
