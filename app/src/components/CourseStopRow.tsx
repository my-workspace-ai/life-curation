import type { ReactNode } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { SLOT_LABEL, sourceLabel, type CourseStop, type Transport } from '@/lib/course';
import { legAccessibilityLabel, legLabel } from '@/lib/courseMap';
import { courseMap, fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 코스 한 칸: 순번·칸 이름(점심 등)·장소 이름·카테고리·출처(저장한 곳 / 근처 추천)·앞 칸에서 직선 거리와 걷는 시간·지도 버튼.
 * 코스 만들기 결과와 공개 코스에서 쓴다 (코스 상세는 CourseTimelineRow). children 에 별점·후기를 붙인다.
 */
export function CourseStopRow({
  stop,
  index,
  transport,
  received = false,
  children,
}: {
  stop: CourseStop;
  index: number;
  transport: Transport;
  /** 링크에서 담은 코스인지 */
  received?: boolean;
  children?: ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const slot = SLOT_LABEL[stop.slot];
  const saved = stop.source === 'saved';
  const leg = legLabel(stop.leg_distance_m, transport);
  const spokenLeg = legAccessibilityLabel(stop.leg_distance_m, transport) ?? undefined;
  const open = (url: string) => {
    Linking.openURL(url).catch(() => console.log('[course] map open failed'));
  };

  return (
    <View style={styles.card}>
      {leg ? (
        <Text style={styles.leg} accessibilityLabel={spokenLeg}>
          ↓ {leg}
        </Text>
      ) : null}
      <View style={styles.header}>
        <View style={[styles.badge, saved ? styles.badgeSaved : styles.badgeSuggested]}>
          <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={[styles.badgeText, saved ? styles.badgeTextSaved : styles.badgeTextSuggested]}>{index}</Text>
        </View>
        <View style={styles.info}>
          <View style={styles.tags}>
            <Text style={styles.slot}>{slot}</Text>
            <Text style={stop.source === 'saved' ? styles.sourceSaved : styles.sourceSuggested}>
              {sourceLabel(stop.source, received)}
            </Text>
          </View>
          <Text style={styles.name} accessibilityRole="header">
            {stop.place_name}
          </Text>
          {stop.category || stop.address ? (
            <Text style={styles.meta}>{[stop.category, stop.address].filter(Boolean).join(' · ')}</Text>
          ) : null}
        </View>
      </View>
      <View style={styles.actions}>
        <View style={styles.flex1}>
          <Button
            label="네이버 지도"
            variant="secondary"
            onPress={() => open(stop.naver_map_url)}
            accessibilityLabel={`${slot} ${stop.place_name} 네이버 지도에서 보기`}
          />
        </View>
        <View style={styles.flex1}>
          <Button
            label="카카오맵"
            variant="secondary"
            onPress={() => open(stop.kakao_map_url)}
            accessibilityLabel={`${slot} ${stop.place_name} 카카오맵에서 보기`}
          />
        </View>
      </View>
      {children}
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
      padding: spacing.lg,
      gap: spacing.md,
    },
    leg: { fontSize: fontSize.caption, color: c.textTertiary },
    header: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
    badge: {
      width: size.indexBadge,
      height: size.indexBadge,
      borderRadius: radius.pill,
      borderWidth: courseMap.pinBorder,
      borderColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold },
    badgeSaved: { backgroundColor: c.accent },
    badgeSuggested: { backgroundColor: c.surface },
    badgeTextSaved: { color: c.textOnAccent },
    badgeTextSuggested: { color: c.accentText },
    info: { flex: 1, gap: spacing.xs },
    tags: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
    slot: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentText },
    sourceSaved: {
      fontSize: fontSize.caption,
      color: c.accentOnMuted,
      backgroundColor: c.accentMuted,
      borderRadius: radius.sm,
      paddingHorizontal: spacing.xs,
      overflow: 'hidden',
    },
    sourceSuggested: {
      fontSize: fontSize.caption,
      color: c.textSecondary,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.sm,
      paddingHorizontal: spacing.xs,
      overflow: 'hidden',
    },
    name: { fontSize: fontSize.bodyLarge, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    actions: { flexDirection: 'row', gap: spacing.sm },
    flex1: { flex: 1 },
  });
