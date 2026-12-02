import { useEffect, type ReactNode } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { DeadlineBadge } from '@/components/DeadlineBadge';
import { cardLayout } from '@/components/Motion';
import type { Place } from '@/lib/analyzeClient';
import type { FadeStage } from '@/lib/fading';
import { deadlineBadge, type PlaceDeadline } from '@/lib/placeDeadline';
import { placeSubtitle } from '@/lib/placeList';
import { fade as fadeToken, fontSize, fontWeight, lineHeight, motion, placeRow, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 장소 이름 옆 작은 배지. tone="accent" 는 다녀온 장소처럼 내 기록을 드러낼 때 (accentMuted 채움) */
export interface PlaceBadge {
  label: string;
  tone?: 'neutral' | 'accent';
  /** 화면 낭독기용 (없으면 label) */
  a11yLabel?: string;
}

export type PlaceBadgeInput = string | PlaceBadge | ReadonlyArray<string | PlaceBadge | null> | null;

export function toBadges(badge: PlaceBadgeInput): PlaceBadge[] {
  if (badge === null) return [];
  const list = Array.isArray(badge) ? badge : [badge];
  return list
    .filter((b): b is string | PlaceBadge => b !== null && b !== '')
    .map((b) => (typeof b === 'string' ? { label: b } : b));
}

/**
 * 장소 한 곳 (결과 화면·내 장소·게시물 상세 공용).
 * 접힌 상태는 한 줄 요약(번호 · 이름 / 카테고리 · 지역 · 배지)만, 누르면 아래에 상세(주소·분위기·메뉴·지도, children)가 펼쳐진다.
 * - variant="nested": 게시물 카드 안 장소 묶음(PlaceGroup)의 한 행. 묶음 배경(surfaceMuted) 위에 그린다
 * - variant="card": 단독 카드 (게시물 상세). 이름을 한 단계 크게
 * 펼침 상태는 부른 쪽이 갖는다 (목록이 다시 그려져도 유지되게).
 * - deadline: 마감 배지("12월 31일까지"·"끝났어요")를 배지 줄에 단다
 * - fade: 시들어가는 책갈피 단계(lib/fading.ts). 행 왼쪽 강조 띠가 단계에 따라 옅어지고, 다녀온 곳은 띠가 없다
 */
export function PlaceRow({
  place,
  index,
  expanded,
  onToggle,
  variant = 'nested',
  badge = null,
  deadline = null,
  fade = null,
  children,
}: {
  place: Place;
  /** 1부터. 장소가 한 곳이면 null (번호를 숨긴다) */
  index: number | null;
  expanded: boolean;
  onToggle: () => void;
  variant?: 'nested' | 'card';
  badge?: PlaceBadgeInput;
  deadline?: PlaceDeadline | null;
  fade?: FadeStage | null;
  /** 펼쳤을 때 상세 아래에 붙는 내용 (예: 가 봤어요, 수정·삭제) */
  children?: ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const name = place.place_name ?? '이름 없는 장소';
  const subtitle = placeSubtitle(place);
  const badges = toBadges(badge);
  const card = variant === 'card';
  // 행이 버튼 하나로 읽히므로 마감 배지 내용을 행 라벨에 붙인다
  const deadlineInfo = deadlineBadge(deadline, new Date());
  const stripeOpacity = fade ? fadeToken.accentOpacity[fade] : 0;

  const a11yLabel = [
    index !== null ? `${index}번째 장소, ${name}` : name,
    subtitle,
    ...badges.map((b) => b.a11yLabel ?? b.label),
    deadlineInfo?.a11yLabel ?? null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <Animated.View layout={cardLayout} style={card ? styles.cardRow : styles.nestedRow}>
      {stripeOpacity > 0 ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.fadeStripe, { opacity: stripeOpacity }]}
        />
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={a11yLabel}
        accessibilityState={{ expanded }}
        accessibilityHint={expanded ? '상세를 접어요' : '주소·메뉴·지도 링크를 펼쳐요'}
        onPress={onToggle}
        style={({ pressed }) => [card ? styles.headerCard : styles.header, pressed && styles.pressed]}
      >
        {index !== null ? (
          <View style={styles.indexBadge} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text style={styles.indexText}>{index}</Text>
          </View>
        ) : null}
        <View style={styles.headerText}>
          <Text style={card ? styles.nameCard : styles.name} numberOfLines={expanded ? undefined : 1}>
            {name}
          </Text>
          {subtitle || badges.length > 0 || deadlineInfo ? (
            <View style={styles.subRow}>
              {subtitle ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  {subtitle}
                </Text>
              ) : null}
              {badges.map((b) => (
                <View key={b.label} style={b.tone === 'accent' ? styles.badgeAccent : styles.badge}>
                  <Text style={b.tone === 'accent' ? styles.badgeTextAccent : styles.badgeText} numberOfLines={1}>
                    {b.label}
                  </Text>
                </View>
              ))}
              <DeadlineBadge deadline={deadline} />
            </View>
          ) : null}
        </View>
        <Chevron expanded={expanded} />
      </Pressable>

      {expanded ? (
        <Animated.View
          entering={FadeIn.duration(motion.enterMs)}
          exiting={FadeOut.duration(motion.exitMs)}
          style={card ? styles.detailCard : styles.detail}
        >
          <PlaceDetail place={place} onMuted={!card} />
          {children}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/** 펼침 표시 (아래 꺾쇠, 펼치면 위로 돈다). 상태는 Pressable 의 accessibilityState 가 알린다 */
function Chevron({ expanded }: { expanded: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const turn = useSharedValue(expanded ? 1 : 0);
  useEffect(() => {
    turn.value = withTiming(expanded ? 1 : 0, { duration: motion.exitMs });
  }, [expanded, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${90 - turn.value * 180}deg` }] }));
  return (
    <Animated.View style={[styles.chevronBox, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={styles.chevron}>›</Text>
    </Animated.View>
  );
}

/**
 * 장소 상세: 주소 → 분위기 → 추천 메뉴 → 지도 버튼. 라벨 없이 한 줄씩, VoiceOver 는 "주소: ..." 처럼 항목 이름을 함께 읽는다.
 * onMuted: 연한 회색 묶음 위에 그릴 때 메뉴 칩을 흰 면(surface)으로 바꿔 묻히지 않게 한다.
 */
export function PlaceDetail({ place, onMuted = false }: { place: Place; onMuted?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const menu = place.recommended_menu;
  return (
    <View style={styles.detailBody}>
      <Text style={place.address ? styles.address : styles.empty} accessibilityLabel={`주소: ${place.address ?? '없음'}`} selectable>
        {place.address ?? '주소 정보 없음'}
      </Text>
      {place.mood ? (
        <Text style={styles.mood} accessibilityLabel={`분위기: ${place.mood}`}>
          {place.mood}
        </Text>
      ) : null}
      {menu.length > 0 ? (
        <View style={styles.chips} accessible accessibilityLabel={`추천 메뉴: ${menu.join(', ')}`}>
          {menu.map((m, i) => (
            <View key={`${i}-${m}`} style={onMuted ? styles.menuChipOnMuted : styles.menuChip}>
              <Text style={styles.menuChipText}>{m}</Text>
            </View>
          ))}
        </View>
      ) : null}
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

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    nestedRow: {},
    // 시들어가는 책갈피 강조 띠 (행 왼쪽 끝, 투명도는 fade.accentOpacity)
    fadeStripe: {
      position: 'absolute',
      left: 0,
      top: 0,
      bottom: 0,
      width: fadeToken.stripeWidth,
      backgroundColor: c.accent,
      zIndex: 1,
    },
    cardRow: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: placeRow.minHeight,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.md,
    },
    headerCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: placeRow.minHeight,
      paddingVertical: spacing.lg,
      paddingHorizontal: spacing.lg,
    },
    pressed: { opacity: 0.6 },
    headerText: { flex: 1, gap: spacing.xs },
    name: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    nameCard: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    subRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
    subtitle: { flexShrink: 1, fontSize: fontSize.caption, color: c.textSecondary },
    // 번호 배지는 회색 원 (ADR-018: 코랄은 주 버튼·진행 표시에만). 묶음 배경 위에서도 보이게 흰 면 + 테두리
    indexBadge: {
      width: size.indexBadge,
      height: size.indexBadge,
      borderRadius: radius.pill,
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    indexText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.textSecondary },
    badge: {
      backgroundColor: c.surface,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: spacing.sm,
      paddingVertical: placeRow.badgePaddingVertical,
    },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textPrimary },
    badgeAccent: {
      backgroundColor: c.accentMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.sm,
      paddingVertical: placeRow.badgePaddingVertical,
    },
    badgeTextAccent: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    chevronBox: { width: placeRow.chevronBox, height: placeRow.chevronBox, alignItems: 'center', justifyContent: 'center' },
    chevron: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textTertiary },
    // 상세는 이름 글자 줄에 맞춰 들여 쓴다 (번호 배지 + 간격만큼). 번호가 없어도 같은 들여쓰기로 계층을 맞춘다
    detail: {
      gap: spacing.md,
      paddingLeft: spacing.md + size.indexBadge + spacing.md,
      paddingRight: spacing.md,
      paddingBottom: spacing.lg,
    },
    detailCard: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
    detailBody: { gap: spacing.sm },
    address: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    empty: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textTertiary },
    mood: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textPrimary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    menuChip: {
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    menuChipOnMuted: {
      backgroundColor: c.surface,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    menuChipText: { fontSize: fontSize.caption, fontWeight: fontWeight.medium, color: c.textSecondary },
    mapRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
    mapButton: { flex: 1 },
  });
