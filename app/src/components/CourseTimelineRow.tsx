import type { ReactNode } from 'react';
import { Linking, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { fadeEntering } from '@/components/Motion';
import { PressableScale } from '@/components/PressableScale';
import { ratingStars, SLOT_LABEL, sourceLabel, type SavedCourseStop, type Transport } from '@/lib/course';
import { isMappable, isSamePlace, kakaoRouteUrl, legAccessibilityLabel, legTransport } from '@/lib/courseMap';
import { legRouteAccessibilityLabel, legText, type WalkRoutes } from '@/lib/walkRoute';
import { courseMap, fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

function openMap(url: string) {
  Linking.openURL(url).catch(() => console.log('[course] map open failed'));
}

/**
 * 코스 상세 목록의 한 칸. 지도 핀과 같은 번호 배지(저장한 곳 = 채움, 근처 추천 = 테두리)를 세로줄로 이어 순서를 보여 준다.
 * 누르면 고른 상태가 되고 지도가 그곳으로 움직이며, 지도 버튼과 후기(children)가 펼쳐진다.
 * 장소 행 아래에는 접혀 있어도 보이는 한 줄(below, 자동차 코스의 주차장)을 둘 수 있다.
 * 앞 칸과의 사이에는 거리·걷는 시간(경로를 받으면 실제 값, 아니면 직선 거리 어림)과 카카오맵 길찾기를 둔다.
 */
export function CourseTimelineRow({
  stop,
  previous,
  index,
  transport,
  routes,
  selected,
  hasMap,
  received = false,
  visited = false,
  onOpenPost,
  onPress,
  onLayout,
  below,
  children,
}: {
  stop: SavedCourseStop;
  previous: SavedCourseStop | null;
  index: number;
  transport: Transport;
  routes: WalkRoutes;
  selected: boolean;
  /** 화면에 지도가 있는지. 없으면 지도 이야기를 하지 않는다 */
  hasMap: boolean;
  /** 링크에서 담은 코스인지 */
  received?: boolean;
  /** 저장 장소에 가 봤는지 */
  visited?: boolean;
  /** 저장 장소의 게시물을 연다. 지운 장소면 없다 */
  onOpenPost?: () => void;
  onPress: () => void;
  onLayout?: (e: LayoutChangeEvent) => void;
  /** 접혀 있어도 장소 행 바로 아래에 보이는 줄 */
  below?: ReactNode;
  children?: ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const slot = SLOT_LABEL[stop.slot];
  const saved = stop.source === 'saved';
  const leg = previous ? legText(index, stop.leg_distance_m, transport, routes) : null;
  const route = previous && leg && !isSamePlace(stop.leg_distance_m) ? kakaoRouteUrl([previous, stop], legTransport(stop.leg_distance_m ?? 0, transport)) : null;
  const source = sourceLabel(stop.source, received);

  return (
    <View onLayout={onLayout}>
      {previous ? (
        <View style={styles.legRow}>
          <View style={styles.rail}>
            <View style={styles.railLine} />
          </View>
          <Text style={styles.leg} accessibilityLabel={legRouteAccessibilityLabel(index, routes) ?? legAccessibilityLabel(stop.leg_distance_m, transport) ?? undefined}>
            {leg ?? '거리를 알 수 없어요'}
          </Text>
          {route ? (
            <PressableScale
              feedback="link"
              accessibilityRole="link"
              accessibilityLabel={`${previous.place_name}에서 ${stop.place_name}까지 카카오맵 길찾기`}
              hitSlop={spacing.md}
              onPress={() => openMap(route)}
            >
              <Text style={styles.link}>길찾기</Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
      <PressableScale
        feedback="row"
        accessibilityRole="button"
        accessibilityState={{ selected, expanded: selected }}
        accessibilityLabel={`${index + 1}번 ${slot}, ${stop.place_name}, ${source}${visited ? ', 다녀온 장소' : ''}`}
        accessibilityHint={hasMap ? (selected ? '다시 누르면 코스 전체를 보여 줘요' : '지도에서 이곳을 보여 줘요') : selected ? '다시 누르면 접어요' : '지도 버튼과 후기를 펼쳐요'}
        onPress={onPress}
        style={[styles.row, selected && styles.rowSelected]}
      >
        <View style={[styles.badge, saved ? styles.badgeSaved : styles.badgeSuggested]}>
          <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={[styles.badgeText, saved ? styles.badgeTextSaved : styles.badgeTextSuggested]}>{index + 1}</Text>
        </View>
        <View style={styles.info}>
          <Text style={styles.slot}>{`${slot} · ${source}${visited ? ' · 다녀옴' : ''}`}</Text>
          <Text style={styles.name}>{stop.place_name}</Text>
          {stop.category || stop.address ? (
            <Text style={styles.meta} numberOfLines={selected ? undefined : 1}>
              {[stop.category, stop.address].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
          {!hasMap || isMappable(stop) ? null : <Text style={styles.meta}>지도 위치를 몰라 목록에만 있어요.</Text>}
        </View>
        {stop.review && !selected ? (
          <Text style={styles.stars} accessibilityLabel={`별점 ${stop.review.rating}점`}>
            {ratingStars(stop.review.rating)}
          </Text>
        ) : null}
      </PressableScale>
      {below ? <View style={styles.below}>{below}</View> : null}
      {selected ? (
        <Animated.View entering={fadeEntering} style={styles.detail}>
          <View style={styles.actions}>
            <View style={styles.flex1}>
              <Button label="네이버 지도" variant="secondary" onPress={() => openMap(stop.naver_map_url)} accessibilityLabel={`${stop.place_name} 네이버 지도에서 보기`} />
            </View>
            <View style={styles.flex1}>
              <Button label="카카오맵" variant="secondary" onPress={() => openMap(stop.kakao_map_url)} accessibilityLabel={`${stop.place_name} 카카오맵에서 보기`} />
            </View>
          </View>
          {onOpenPost ? (
            <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${stop.place_name} 게시물 보기`} onPress={onOpenPost} style={styles.postLink}>
              <Text style={styles.link}>게시물 보기</Text>
            </PressableScale>
          ) : null}
          {children}
        </Animated.View>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex1: { flex: 1 },
    legRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.sm, minHeight: size.chipHeight },
    rail: { width: size.indexBadge, alignSelf: 'stretch', alignItems: 'center' },
    railLine: { flex: 1, width: courseMap.railWidth, backgroundColor: c.accent },
    leg: { flex: 1, fontSize: fontSize.caption, color: c.textSecondary },
    postLink: { minHeight: size.minTouch, justifyContent: 'center', alignSelf: 'flex-start' },
    link: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentText },
    row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.sm, borderRadius: radius.md },
    rowSelected: { backgroundColor: c.accentMuted },
    badge: {
      width: size.indexBadge,
      height: size.indexBadge,
      borderRadius: radius.pill,
      borderWidth: courseMap.pinBorder,
      borderColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeSaved: { backgroundColor: c.accent },
    badgeSuggested: { backgroundColor: c.surface },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold },
    badgeTextSaved: { color: c.textOnAccent },
    badgeTextSuggested: { color: c.accentText },
    info: { flex: 1, gap: spacing.xs / 2 },
    slot: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    name: { fontSize: fontSize.bodyLarge, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    meta: { fontSize: fontSize.caption, color: c.textSecondary },
    stars: { fontSize: fontSize.caption, color: c.accentText },
    detail: { gap: spacing.md, paddingTop: spacing.sm, paddingLeft: size.indexBadge + spacing.sm + spacing.md, paddingRight: spacing.sm },
    actions: { flexDirection: 'row', gap: spacing.sm },
    below: { paddingLeft: size.indexBadge + spacing.sm + spacing.md, paddingRight: spacing.sm },
  });
