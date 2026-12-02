import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { cardEntering } from '@/components/Motion';
import { PressableScale } from '@/components/PressableScale';
import { useTabSwipeBlock } from '@/components/TabSwipe';
import type { CollectionCard } from '@/lib/collections';
import { collectionCard, fontSize, fontWeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 내 장소 상단 묶음 카드 줄 (가로 스크롤): 여러 번 본 곳 → 동네 → 카테고리.
 * 카드는 연한 회색(surfaceMuted) 면 (ADR-018: 코랄은 주 버튼·진행 표시에만). 줄 전체가 한 번 가볍게 떠오른다.
 */
export function CollectionRow({ cards, onSelect }: { cards: CollectionCard[]; onSelect: (card: CollectionCard) => void }) {
  const styles = useThemedStyles(makeStyles);
  const swipeBlock = useTabSwipeBlock();
  if (cards.length === 0) return null;
  return (
    <Animated.View entering={cardEntering} style={styles.group}>
      <Text style={styles.title} accessibilityRole="header">
        모아 둔 곳
      </Text>
      <ScrollView
        {...swipeBlock}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        keyboardShouldPersistTaps="handled"
      >
        {cards.map((card) => (
          <PressableScale
            feedback="card"
            haptic="selection"
            key={card.key}
            accessibilityRole="button"
            accessibilityLabel={card.a11yLabel}
            onPress={() => onSelect(card)}
            style={styles.card}
          >
            <Text style={styles.cardTitle} numberOfLines={2}>
              {card.title}
            </Text>
            <View style={styles.spacer} />
            <Text style={card.kind === 'repeat' ? styles.subtitleStrong : styles.subtitle} numberOfLines={1}>
              {card.subtitle}
            </Text>
          </PressableScale>
        ))}
      </ScrollView>
    </Animated.View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    group: { gap: spacing.xs },
    title: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary },
    row: { gap: spacing.sm, paddingVertical: spacing.xs },
    card: {
      width: collectionCard.width,
      minHeight: collectionCard.minHeight,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      padding: spacing.md,
    },
    cardTitle: { fontSize: fontSize.body, fontWeight: fontWeight.bold, color: c.textPrimary },
    spacer: { flex: 1, minHeight: spacing.xs },
    subtitle: { fontSize: fontSize.caption, color: c.textSecondary },
    subtitleStrong: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
  });
