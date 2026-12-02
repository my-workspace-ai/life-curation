import { StyleSheet, View, type ViewStyle } from 'react-native';

import type { FadeStage } from '@/lib/fading';
import { fade, spacing } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/**
 * 시들어가는 책갈피 (안 간 장소 카드 오른쪽 위). 저장 후 경과일 단계(lib/fading.ts)에 따라 옅어지고,
 * 곧 잊힐 곳이면 살짝 기울어진다. 다녀온 장소(visited)는 그리지 않는다 → Bookmark.tsx 의 VisitBookmark 를 쓴다.
 * 모양은 Bookmark.tsx 의 책갈피와 같다 (세로 띠 + 아래 V 홈, 홈은 카드 바탕색을 겹쳐 그려 surface 카드 위에서만 쓴다).
 * 단계 이름은 화면 낭독기에 따로 읽히도록 카드 쪽에서 글자로 보여 준다 (이 그림은 숨김).
 */
export function FadingBookmark({ stage, style }: { stage: FadeStage; style?: ViewStyle }) {
  const { colors } = useTheme();
  if (stage === 'visited') return null;
  const shape = fade.bookmark;
  const half = shape.width / 2;
  const tilt = stage === 'forgotten' ? fade.forgottenTiltDeg : 0;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.anchor,
        { opacity: fade.bookmarkOpacity[stage], transform: [{ rotate: `${tilt}deg` }] },
        style,
      ]}
    >
      <View style={{ width: shape.width, height: shape.height, backgroundColor: colors.accent }}>
        <View
          style={[
            styles.notch,
            { borderLeftWidth: half, borderRightWidth: half, borderBottomWidth: shape.notch, borderBottomColor: colors.surface },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', top: 0, right: spacing.sm, transformOrigin: 'top' },
  notch: {
    position: 'absolute',
    left: 0,
    bottom: 0,
    width: 0,
    height: 0,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
});
