import { Fragment, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { LayoutAnimationConfig, type EntryExitAnimationFunction } from 'react-native-reanimated';

import { cardLayout, fadeEntering, fadeExiting } from '@/components/Motion';
import { PlaceRow, type PlaceBadgeInput } from '@/components/PlaceCard';
import { PressableScale } from '@/components/PressableScale';
import type { Place } from '@/lib/analyzeClient';
import type { FadeStage } from '@/lib/fading';
import type { PlaceDeadline } from '@/lib/placeDeadline';
import { previewPlaces } from '@/lib/placeList';
import { fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 접힘 설정. 없으면 장소를 모두 보인다 (결과 화면) */
export interface PlaceGroupCollapse {
  /** "외 N곳"을 펼쳤는지 (부른 쪽이 게시물별로 기억한다) */
  expanded: boolean;
  onToggle: () => void;
  /** 필터에 걸린 장소 순서 (접혀 있어도 보인다) */
  matched?: readonly number[];
  /** 펼쳐도 다 못 그린 장소(previewPlaces 의 expandedLimit 초과)를 볼 곳을 연다. 없으면 그 줄을 두지 않는다 */
  onMore?: () => void;
}

/**
 * 게시물 안 장소 묶음 (2단). 연한 회색 면 위에 장소 행(PlaceRow)을 구분선으로 나눠 쌓는다.
 * - 장소가 많으면(lib/placeList.previewPlaces) 앞 몇 곳만 보이고 마지막 줄 "외 N곳 더 보기"로 펼친다.
 *   펼쳐도 상한을 넘는 곳은 "나머지 N곳은 게시물에서 보기"(collapse.onMore)로 보낸다
 * - 장소 행을 누르면 그 장소의 상세(주소·메뉴·지도)만 펼친다
 * 처음 그릴 때는 등장 애니메이션 없이, 펼쳐서 새로 보이는 행만 옅게 나타난다. itemEntering 을 주면 처음부터 그 애니메이션으로 나타난다.
 */
export function PlaceGroup<P extends Place>({
  places,
  badgesFor,
  deadlineFor,
  fadeFor,
  renderExtra,
  collapse = null,
  initiallyOpen = false,
  itemEntering,
}: {
  places: readonly P[];
  badgesFor?: (place: P, index: number) => PlaceBadgeInput;
  /** 장소 행 마감 배지 (내 장소) */
  deadlineFor?: (place: P, index: number) => PlaceDeadline | null;
  /** 장소 행 시들어가는 책갈피 단계 (내 장소) */
  fadeFor?: (place: P, index: number) => FadeStage | null;
  /** 펼친 장소 행의 상세 아래에 붙는 내용 (내 장소의 "가 봤어요") */
  renderExtra?: (place: P, index: number) => ReactNode;
  collapse?: PlaceGroupCollapse | null;
  /** 장소 행 상세를 처음부터 펼쳐 둘지 (결과 화면에서 장소가 한 곳일 때) */
  initiallyOpen?: boolean;
  itemEntering?: (index: number) => EntryExitAnimationFunction;
}) {
  const styles = useThemedStyles(makeStyles);
  const [open, setOpen] = useState<ReadonlySet<string>>(() =>
    initiallyOpen ? new Set(places.map((p, i) => rowKey(p, i))) : new Set(),
  );
  if (places.length === 0) return null;

  const numbered = places.length > 1;
  const preview = collapse
    ? previewPlaces(places.length, { expanded: collapse.expanded, matched: collapse.matched })
    : { indices: places.map((_, i) => i), hidden: 0 };
  // 접었을 때 숨는 장소가 있을 때만 "외 N곳 더 보기"·"접기" 줄을 둔다
  const showToggle =
    collapse !== null && previewPlaces(places.length, { expanded: false, matched: collapse.matched }).hidden > 0;

  const toggleRow = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const rows = preview.indices.map((i, n) => {
    const place = places[i];
    const key = rowKey(place, i);
    return (
      <Fragment key={key}>
        {n > 0 ? <View style={styles.separator} /> : null}
        <Animated.View entering={itemEntering ? itemEntering(i) : fadeEntering} exiting={fadeExiting}>
          <PlaceRow
            place={place}
            index={numbered ? i + 1 : null}
            expanded={open.has(key)}
            onToggle={() => toggleRow(key)}
            badge={badgesFor ? badgesFor(place, i) : null}
            deadline={deadlineFor ? deadlineFor(place, i) : null}
            fade={fadeFor ? fadeFor(place, i) : null}
          >
            {renderExtra ? renderExtra(place, i) : null}
          </PlaceRow>
        </Animated.View>
      </Fragment>
    );
  });

  const body = (
    <Animated.View layout={cardLayout} style={styles.group}>
      {rows}
      {collapse?.expanded && collapse.onMore && preview.hidden > 0 ? (
        <>
          <View style={styles.separator} />
          <PressableScale
            feedback="link"
            accessibilityRole="button"
            accessibilityLabel={`나머지 장소 ${preview.hidden}곳은 게시물에서 보기`}
            onPress={collapse.onMore}
            style={styles.more}
          >
            <Text style={styles.moreText}>{`나머지 ${preview.hidden}곳은 게시물에서 보기`}</Text>
          </PressableScale>
        </>
      ) : null}
      {showToggle && collapse ? (
        <>
          <View style={styles.separator} />
          <PressableScale
            feedback="link"
            accessibilityRole="button"
            accessibilityState={{ expanded: collapse.expanded }}
            accessibilityLabel={collapse.expanded ? '장소 목록 접기' : `나머지 장소 ${preview.hidden}곳 더 보기`}
            onPress={collapse.onToggle}
            style={styles.more}
          >
            <Text style={styles.moreText}>{collapse.expanded ? '접기' : `외 ${preview.hidden}곳 더 보기`}</Text>
          </PressableScale>
        </>
      ) : null}
    </Animated.View>
  );

  return itemEntering ? body : <LayoutAnimationConfig skipEntering>{body}</LayoutAnimationConfig>;
}

/** 행 펼침 상태 키 (저장된 장소는 id, 분석 결과는 순서 + 이름) */
function rowKey(place: Place & { id?: string | null }, index: number): string {
  return place.id ?? `${index}-${place.place_name ?? ''}`;
}

/** 이름 글자 줄까지의 들여쓰기 (행 안쪽 여백 + 번호 배지 + 간격). 구분선과 "더 보기"를 이 선에 맞춘다 */
const NAME_INSET = spacing.md + size.indexBadge + spacing.md;

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    group: { backgroundColor: c.surfaceMuted, borderRadius: radius.md, overflow: 'hidden' },
    separator: { height: StyleSheet.hairlineWidth, backgroundColor: c.border, marginLeft: NAME_INSET },
    more: { minHeight: size.minTouch, justifyContent: 'center', paddingLeft: NAME_INSET, paddingRight: spacing.md },
    moreText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
  });
