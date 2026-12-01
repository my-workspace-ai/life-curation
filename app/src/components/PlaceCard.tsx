import { Linking, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import type { Place } from '@/lib/analyzeClient';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 장소 카드 (결과 화면·My Page 공용).
 * - variant="card": 단독 카드 (결과 화면)
 * - variant="inline": 게시물 카드 안의 한 항목 (My Page, 메뉴·분위기 생략)
 */
export function PlaceCard({
  place,
  index,
  variant = 'card',
}: {
  place: Place;
  index: number | null;
  variant?: 'card' | 'inline';
}) {
  const styles = useThemedStyles(makeStyles);
  const inline = variant === 'inline';
  const menu = place.recommended_menu;

  return (
    <View style={inline ? styles.inline : styles.card}>
      <View style={styles.placeHeader}>
        {index !== null ? (
          <View style={styles.indexBadge} accessibilityLabel={`${index}번째 장소`}>
            <Text style={styles.indexText}>{index}</Text>
          </View>
        ) : null}
        <Text style={inline ? styles.placeNameInline : styles.placeName} accessibilityRole="header">
          {place.place_name}
        </Text>
      </View>

      <Field label="주소" value={place.address} />
      <Field label="카테고리" value={place.category} />
      {inline ? null : (
        <>
          <Field label="분위기" value={place.mood} />
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>추천 메뉴</Text>
            {menu.length > 0 ? (
              <View style={styles.chips}>
                {menu.map((m, i) => (
                  <View key={`${i}-${m}`} style={styles.chip}>
                    <Text style={styles.chipText}>{m}</Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text style={styles.fieldEmpty}>-</Text>
            )}
          </View>
        </>
      )}

      <MapButtons place={place} />
    </View>
  );
}

/** 네이버·카카오 지도 웹 링크 (analyzeClient 의 safeMapUrl 을 통과한 것만). 지도 앱이 있으면 iOS가 앱으로 연다 */
export function MapButtons({ place }: { place: Place }) {
  const styles = useThemedStyles(makeStyles);
  const links = [
    { label: '네이버 지도', url: place.naver_map_url },
    { label: '카카오맵', url: place.kakao_map_url },
  ].filter((l): l is { label: string; url: string } => l.url !== null);
  if (links.length === 0) return null;

  const open = (url: string) => {
    Linking.openURL(url).catch((e) => console.log(`[place] map open failed: ${String(e)}`));
  };

  return (
    <View style={styles.mapRow}>
      {links.map((l) => (
        <View key={l.label} style={styles.mapButton}>
          <Button
            label={l.label}
            variant="secondary"
            onPress={() => open(l.url)}
            accessibilityLabel={`${place.place_name ?? '장소'} ${l.label}에서 열기`}
          />
        </View>
      ))}
    </View>
  );
}

export function Field({ label, value }: { label: string; value: string | null }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.field} accessible accessibilityLabel={`${label}: ${value ?? '없음'}`}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text style={value ? styles.fieldValue : styles.fieldEmpty}>{value ?? '-'}</Text>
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
    inline: {
      gap: spacing.md,
      paddingTop: spacing.lg,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    placeHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    placeName: {
      flexShrink: 1,
      fontSize: fontSize.title,
      lineHeight: lineHeight.title,
      fontWeight: fontWeight.bold,
      color: c.textPrimary,
    },
    placeNameInline: {
      flexShrink: 1,
      fontSize: fontSize.bodyLarge,
      fontWeight: fontWeight.bold,
      color: c.textPrimary,
    },
    indexBadge: {
      width: size.indexBadge,
      height: size.indexBadge,
      borderRadius: radius.pill,
      backgroundColor: c.accentMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    indexText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.accentOnMuted },
    field: { gap: spacing.xs },
    fieldLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary },
    fieldValue: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textPrimary },
    fieldEmpty: { fontSize: fontSize.body, color: c.textTertiary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    chip: {
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    chipText: { fontSize: fontSize.body, color: c.textPrimary },
    mapRow: { flexDirection: 'row', gap: spacing.sm },
    mapButton: { flex: 1 },
  });
