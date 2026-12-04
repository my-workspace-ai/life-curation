import type { ReactNode } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { Thumbnail } from '@/components/Thumbnail';
import { PressableScale } from '@/components/PressableScale';
import { haptic } from '@/lib/haptics';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

type PlaceLike = { place_name: string; address: string | null; category: string | null; naver_map_url: string; kakao_map_url: string };

/** 투표 후보·결과 카드: 이름, 종류·주소, 한 줄(이유·득표), 지도 링크, 아래 버튼. onToggle 이 있으면 눌러서 고른다 */
export function PollPlaceCard({ place, line, highlighted = false, badge, checked, onToggle, disabled = false, photo = null, footer, children }: {
  place: PlaceLike;
  line?: string;
  highlighted?: boolean;
  badge?: string;
  checked?: boolean;
  onToggle?: () => void;
  disabled?: boolean;
  /** 내가 저장한 영상의 사진 */
  photo?: string | null;
  /** 지도 링크 아래의 버튼 */
  footer?: ReactNode;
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
      {onToggle ? (
        <PressableScale
          feedback="row"
          accessibilityRole="checkbox"
          accessibilityLabel={meta ? `${place.place_name}, ${meta}` : place.place_name}
          accessibilityState={{ checked: checked === true, disabled }}
          disabled={disabled}
          onPress={() => {
            haptic('selection');
            onToggle();
          }}
          style={styles.pick}
        >
          <View style={[styles.box, checked && styles.boxOn]}>{checked ? <Text style={styles.mark} allowFontScaling={false}>✓</Text> : null}</View>
          <View style={styles.grow}>
            <Text style={styles.name} lineBreakStrategyIOS="hangul-word">{place.place_name}</Text>
            {meta ? <Text style={styles.meta}>{meta}</Text> : null}
          </View>
        </PressableScale>
      ) : (
        <View style={styles.pick}>
          {photo ? <Thumbnail uri={photo} label={`${place.place_name} 영상 사진`} small /> : null}
          <View style={styles.grow}>
            <Text style={styles.name} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{place.place_name}</Text>
            {meta ? <Text style={styles.meta}>{meta}</Text> : null}
          </View>
        </View>
      )}
      {line ? <Text style={[styles.line, highlighted && styles.onMuted]}>{line}</Text> : null}
      <View style={styles.row}>
        <TextLink label="네이버 지도" a11y={`${place.place_name} 네이버 지도에서 보기`} onMuted={highlighted} onPress={() => open(place.naver_map_url)} />
        <TextLink label="카카오맵" a11y={`${place.place_name} 카카오맵에서 보기`} onMuted={highlighted} onPress={() => open(place.kakao_map_url)} />
        {children}
      </View>
      {footer}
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
    pick: { minHeight: size.minTouch, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    grow: { flex: 1, gap: spacing.xs },
    box: { width: size.indexBadge, height: size.indexBadge, borderRadius: radius.sm, borderWidth: 1.5, borderColor: c.textTertiary, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' },
    boxOn: { backgroundColor: c.accent, borderColor: c.accent },
    mark: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.textOnAccent },
    row: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.lg },
    link: { minHeight: size.minTouch, justifyContent: 'center' },
    linkText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    linkDisabled: { color: c.textTertiary },
  });
