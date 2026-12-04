import { Linking, StyleSheet, Text, View } from 'react-native';

import { DeadlineBadge } from '@/components/DeadlineBadge';
import { toBadges, type PlaceBadgeInput } from '@/components/PlaceCard';
import { PressableScale } from '@/components/PressableScale';
import { Thumbnail } from '@/components/Thumbnail';
import { VisitToggle } from '@/components/VisitToggle';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { deadlineBadge, readPlaceDeadlineOf } from '@/lib/placeDeadline';
import { placeSubtitle } from '@/lib/placeList';
import type { PlaceHit } from '@/lib/postFilter';
import type { VisitToggle as Toggle } from '@/lib/useVisitToggle';
import { fontSize, fontWeight, lineHeight, placeRow, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 장소 한 곳 카드: 검색·필터 목록의 한 줄과 지도에서 고른 핀. 누르면 게시물의 그 장소를 연다 */
export function SavedPlaceCard({ hit, badge, visit, onOpen, onNote, onAsk }: { hit: PlaceHit; badge: PlaceBadgeInput; visit: Toggle; onOpen: () => void; /** 한 줄 기록 입력칸을 연다 */ onNote: () => void; /** 이곳으로 약속을 만든다 */ onAsk?: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const { post, place } = hit;
  const name = place.place_name ?? '이름 없는 장소';
  const subtitle = placeSubtitle(place);
  const badges = toBadges(badge);
  const deadline = readPlaceDeadlineOf(place);
  const deadlineLabel = deadlineBadge(deadline, new Date())?.a11yLabel;
  const links = [
    { label: '네이버 지도', url: place.naver_map_url },
    { label: '카카오맵', url: place.kakao_map_url },
  ].filter((l): l is { label: string; url: string } => l.url !== null);

  return (
    <View style={styles.card}>
      <PressableScale
        feedback="row"
        accessibilityRole="button"
        accessibilityLabel={[name, subtitle, ...badges.map((b) => b.a11yLabel ?? b.label), deadlineLabel].filter(Boolean).join(', ')}
        accessibilityHint="저장한 게시물에서 이곳을 열어요"
        onPress={onOpen}
        style={styles.main}
      >
        <Thumbnail uri={post.thumbnailUrl} label={`${PLATFORM_LABEL[post.platform] ?? post.platform} 게시물 썸네일`} small />
        <View style={styles.text}>
          <Text style={styles.name} numberOfLines={2}>
            {name}
          </Text>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
          {badges.length > 0 || deadlineLabel ? (
            <View style={styles.badges}>
              {badges.map((b) => (
                <View key={b.label} style={b.tone === 'accent' ? styles.badgeAccent : styles.badge}>
                  <Text style={b.tone === 'accent' ? styles.badgeTextAccent : styles.badgeText}>{b.label}</Text>
                </View>
              ))}
              <DeadlineBadge deadline={deadline} />
            </View>
          ) : null}
        </View>
        <Text style={styles.chevron} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          ›
        </Text>
      </PressableScale>
      <View style={styles.footer}>
        <VisitToggle place={place} visit={visit} onNote={onNote} />
        <View style={styles.links}>
          {onAsk ? (
            <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${name}, 같이 가자고 하기`} accessibilityHint="날짜와 친구를 골라 이곳으로 약속을 보내요" onPress={onAsk} style={styles.link}>
              <Text style={styles.ask}>같이 가자고 하기</Text>
            </PressableScale>
          ) : null}
          {links.map((l) => (
            <PressableScale
              key={l.label}
              feedback="link"
              accessibilityRole="link"
              accessibilityLabel={`${name} ${l.label}에서 열기`}
              onPress={() => void Linking.openURL(l.url).catch(() => console.log('[place] map open failed'))}
              style={styles.link}
            >
              <Text style={styles.linkText}>{l.label}</Text>
            </PressableScale>
          ))}
        </View>
      </View>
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
      paddingTop: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.sm,
      gap: spacing.sm,
    },
    main: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    text: { flex: 1, gap: spacing.xs },
    name: { fontSize: fontSize.bodyLarge, lineHeight: lineHeight.body, fontWeight: fontWeight.bold, color: c.textPrimary },
    subtitle: { fontSize: fontSize.caption, color: c.textSecondary },
    badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
    badge: { backgroundColor: c.surfaceMuted, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: placeRow.badgePaddingVertical },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textPrimary },
    badgeAccent: { backgroundColor: c.accentMuted, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: placeRow.badgePaddingVertical },
    badgeTextAccent: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    chevron: { fontSize: fontSize.title, color: c.textTertiary },
    footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.sm },
    links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.sm },
    link: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.xs },
    ask: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentText },
    linkText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
  });
