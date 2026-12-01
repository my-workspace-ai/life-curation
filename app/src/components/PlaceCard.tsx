import { Linking, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import type { Place } from '@/lib/analyzeClient';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 카테고리 옆 작은 배지. tone="accent" 는 다녀온 장소처럼 내 기록을 드러낼 때 (accentMuted 채움) */
export interface PlaceBadge {
  label: string;
  tone?: 'neutral' | 'accent';
  /** 화면 낭독기용 (없으면 label) */
  a11yLabel?: string;
}

function toBadges(badge: string | PlaceBadge | ReadonlyArray<string | PlaceBadge | null> | null): PlaceBadge[] {
  if (badge === null) return [];
  const list = Array.isArray(badge) ? badge : [badge];
  return list
    .filter((b): b is string | PlaceBadge => b !== null && b !== '')
    .map((b) => (typeof b === 'string' ? { label: b } : b));
}

/**
 * 장소 카드 (결과 화면·My Page 공용).
 * - variant="card": 단독 카드 (결과 화면)
 * - variant="inline": 게시물 카드 안의 한 항목 (My Page, 메뉴·분위기 생략)
 *
 * 이름 → 카테고리·주소 → 분위기·추천 메뉴 순으로, 라벨 없이 한 줄씩 보여 카드 길이를 줄인다.
 * VoiceOver 는 줄마다 "주소: ..." 처럼 항목 이름을 함께 읽는다.
 */
export function PlaceCard({
  place,
  index,
  variant = 'card',
  badge = null,
}: {
  place: Place;
  index: number | null;
  variant?: 'card' | 'inline';
  /** 카테고리 옆 작은 배지 (예: 내 장소의 "다녀옴"·"영상 3개에서 본 곳"). 여러 개면 순서대로 */
  badge?: string | PlaceBadge | ReadonlyArray<string | PlaceBadge | null> | null;
}) {
  const styles = useThemedStyles(makeStyles);
  const inline = variant === 'inline';
  const menu = place.recommended_menu;
  const name = place.place_name ?? '이름 없는 장소';
  const badges = toBadges(badge);

  const body = (
    <>
      <View style={styles.placeHeader}>
        {index !== null ? (
          <View style={styles.indexBadge} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text style={styles.indexText}>{index}</Text>
          </View>
        ) : null}
        <Text
          style={inline ? styles.placeNameInline : styles.placeName}
          accessibilityRole="header"
          accessibilityLabel={index !== null ? `${index}번째 장소, ${name}` : name}
        >
          {name}
        </Text>
      </View>

      <View style={styles.meta}>
        {place.category || badges.length > 0 ? (
          <View style={styles.chips}>
            {place.category ? (
              <View style={styles.chip} accessible accessibilityLabel={`카테고리: ${place.category}`}>
                <Text style={styles.chipText}>{place.category}</Text>
              </View>
            ) : null}
            {badges.map((b) => (
              <View
                key={b.label}
                style={b.tone === 'accent' ? styles.chipAccent : styles.chip}
                accessible
                accessibilityLabel={b.a11yLabel ?? b.label}
              >
                <Text style={b.tone === 'accent' ? styles.badgeTextAccent : styles.badgeText}>{b.label}</Text>
              </View>
            ))}
          </View>
        ) : null}
        <Text style={place.address ? styles.address : styles.empty} accessibilityLabel={`주소: ${place.address ?? '없음'}`}>
          {place.address ?? '주소 정보 없음'}
        </Text>
      </View>

      {inline ? null : (
        <>
          {place.mood ? (
            <Text style={styles.mood} accessibilityLabel={`분위기: ${place.mood}`}>
              {place.mood}
            </Text>
          ) : null}
          {menu.length > 0 ? (
            <View style={styles.menu} accessible accessibilityLabel={`추천 메뉴: ${menu.join(', ')}`}>
              <Text style={styles.menuLabel}>추천 메뉴</Text>
              <View style={styles.chips}>
                {menu.map((m, i) => (
                  <View key={`${i}-${m}`} style={styles.chip}>
                    <Text style={styles.chipText}>{m}</Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </>
      )}

      <MapButtons place={place} />
    </>
  );

  return inline ? <View style={styles.inline}>{body}</View> : <Card style={styles.card}>{body}</Card>;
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

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: { gap: spacing.md },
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
    // 번호 배지는 회색 칩 (ADR-018: 코랄은 주 버튼·진행 표시에만)
    indexBadge: {
      width: size.indexBadge,
      height: size.indexBadge,
      borderRadius: radius.pill,
      backgroundColor: c.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    indexText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.textSecondary },
    meta: { gap: spacing.sm, alignItems: 'flex-start' },
    address: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    empty: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textTertiary },
    mood: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textPrimary },
    menu: { gap: spacing.xs },
    menuLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    chip: {
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    chipText: { fontSize: fontSize.caption, fontWeight: fontWeight.medium, color: c.textSecondary },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textPrimary },
    chipAccent: {
      backgroundColor: c.accentMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    badgeTextAccent: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    mapRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
    mapButton: { flex: 1 },
  });
