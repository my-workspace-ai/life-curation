import { Alert, Linking, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { FadingBookmark } from '@/components/FadingBookmark';
import type { PlaceBadgeInput } from '@/components/PlaceCard';
import { PlaceGroup, type PlaceGroupCollapse } from '@/components/PlaceGroup';
import { PressableScale } from '@/components/PressableScale';
import { Thumbnail } from '@/components/Thumbnail';
import { VisitToggle } from '@/components/VisitToggle';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { placeFadeStage, postFadeStage } from '@/lib/fading';
import { formatSavedDate, postHeading, sourceLinkText, type SavedPlace, type SavedPost } from '@/lib/myPosts';
import { readPlaceDeadlineOf } from '@/lib/placeDeadline';
import { captionTitle, postSummaryParts } from '@/lib/placeList';
import type { VisitToggle as Toggle } from '@/lib/useVisitToggle';
import { fontSize, fontWeight, lineHeight, postCard, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 내 장소 목록의 게시물 카드 (1단) + 장소 묶음 (2단).
 * - 머리: 작은 썸네일 · "플랫폼 · 저장일" · 제목(캡션 첫 줄) · 요약(장소 수 · 대표 지역 · 다녀온 수). 누르면 게시물 상세
 * - 장소 묶음: 장소마다 한 줄. 많으면 앞 2곳 + "외 N곳 더 보기" (PlaceGroup). 펼쳐도 앞 PLACE_EXPANDED_LIMIT 곳까지만 그리고
 *   나머지는 게시물 상세로 보낸다 (네이버 지도 리스트는 한 게시물에 500곳까지 있다)
 * - 바닥: 원본 영상 (글자 버튼). 삭제는 머리를 길게 누르거나 게시물 상세에서 한다
 * - 시들어가는 책갈피: 카드 오른쪽 위 책갈피와 장소 행 왼쪽 띠가 저장 후 경과일에 따라 옅어진다 (lib/fading.ts). 다녀온 장소는 시듦 해제
 * - 장소 행에 마감 배지 ("12월 31일까지"·"끝났어요")
 * 머리만 눌리게 둔다. 카드 전체를 누를 수 있게 하면 안의 장소 행과 버튼이 화면 낭독기에서 묶여 버린다.
 */
export function PostCard({
  post,
  collapse,
  badgesFor,
  visit,
  drawerCount = 0,
  onOpen,
  onOpenPlace,
  onNote,
  onAddPlace,
  onDelete,
}: {
  post: SavedPost;
  collapse: PlaceGroupCollapse;
  badgesFor: (place: SavedPlace, index: number) => PlaceBadgeInput;
  visit: Toggle;
  /** 이 게시물에서 서랍으로 내려간 장소 수 (post.places 에는 없다) */
  drawerCount?: number;
  onOpen: () => void;
  onOpenPlace: (place: SavedPlace) => void;
  /** 한 줄 기록 입력칸을 연다 */
  onNote: (place: SavedPlace) => void;
  onAddPlace: () => void;
  onDelete: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const platformLabel = PLATFORM_LABEL[post.platform] ?? post.platform;
  const date = formatSavedDate(post.createdAt);
  const title = captionTitle(post.caption) ?? postHeading(post.platform);
  const source = sourceLinkText(post.platform);
  const summary = [...postSummaryParts(post), drawerCount > 0 ? `서랍에 ${drawerCount}곳` : null].filter(Boolean).join(' · ');
  const meta = date ? `${platformLabel} · ${date} 저장` : platformLabel;
  const now = new Date();
  const stage = postFadeStage(post, now);

  const openSource = () => {
    if (!post.sourceUrl) return;
    Linking.openURL(post.sourceUrl).catch(() => console.log('[my] source open failed'));
  };

  const onMenu = () =>
    Alert.alert(title, undefined, [
      { text: '게시물 열기', onPress: onOpen },
      { text: '게시물 삭제', style: 'destructive', onPress: onDelete },
      { text: '취소', style: 'cancel' },
    ]);

  return (
    <View style={styles.card}>
      {stage ? <FadingBookmark stage={stage} /> : null}
      <PressableScale
        feedback="row"
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${meta}, ${summary}`}
        accessibilityHint="게시물을 열어 장소를 수정하거나 추가하고, 가 봤어요를 남겨요"
        onPress={onOpen}
        onLongPress={onMenu}
        accessibilityActions={[{ name: 'activate' }, { name: 'delete', label: '게시물 삭제' }]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'delete' ? onDelete() : onOpen())}
        style={styles.header}
      >
        <Thumbnail uri={post.thumbnailUrl} label={`${platformLabel} 게시물 썸네일`} small />
        <View style={styles.headerText}>
          <Text style={styles.meta} numberOfLines={1}>
            {meta}
          </Text>
          <Text style={styles.title} numberOfLines={postCard.titleLines}>
            {title}
          </Text>
          <Text style={styles.summary} numberOfLines={1}>
            {summary}
          </Text>
        </View>
        <Text style={styles.chevron} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          ›
        </Text>
      </PressableScale>

      {post.places.length === 0 ? (
        <View style={styles.emptyPlaces}>
          <Text style={styles.muted}>이 게시물에서 장소를 찾지 못했어요. 가게 이름으로 검색해서 직접 추가해 보세요.</Text>
          <Button label="장소 추가" onPress={onAddPlace} accessibilityLabel={`${title} 게시물에 장소 추가`} />
        </View>
      ) : (
        <PlaceGroup
          places={post.places}
          collapse={{ ...collapse, onMore: onOpen }}
          badgesFor={badgesFor}
          deadlineFor={readPlaceDeadlineOf}
          fadeFor={(place) => placeFadeStage(post, place, now)}
          renderExtra={(place) => <VisitToggle place={place} visit={visit} onMuted onNote={() => onNote(place)} />}
        />
      )}

      <View style={styles.footer}>
        {post.sourceUrl ? (
          <PressableScale
            feedback="link"
            accessibilityRole="link"
            accessibilityLabel={post.platform === 'naver_list' ? source.long : `${platformLabel} ${source.long}`}
            onPress={openSource}
            hitSlop={spacing.xs}
            style={styles.textButton}
          >
            <Text style={styles.sourceText}>{source.short}</Text>
          </PressableScale>
        ) : null}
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
      paddingTop: spacing.lg,
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.xs,
      gap: spacing.md,
    },
    header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    headerText: { flex: 1, gap: spacing.xs },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    title: { fontSize: fontSize.bodyLarge, lineHeight: lineHeight.body, fontWeight: fontWeight.bold, color: c.textPrimary },
    summary: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    chevron: { fontSize: fontSize.title, color: c.textTertiary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    emptyPlaces: { gap: spacing.md, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.lg },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
    textButton: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.sm },
    sourceText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
  });
