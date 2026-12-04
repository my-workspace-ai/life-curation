import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import type { SavedPlace } from '@/lib/myPosts';
import { formatVisitedLabel, isVisited } from '@/lib/placeVisit';
import type { VisitToggle as Toggle } from '@/lib/useVisitToggle';
import { fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 목록과 지도 카드의 "가 봤어요". 방금 남긴 기록은 "되돌리기"와 "한 줄 남기기"를 바로 보여 준다 */
export function VisitToggle({ place, visit, onNote, onMuted = false }: { place: SavedPlace; visit: Toggle; onNote: () => void; onMuted?: boolean }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  if (!place.id) return null;
  const name = place.place_name ?? '이 장소';
  const visited = isVisited(place);
  const busy = visit.busy.has(place.id);
  const justNow = visited && visit.fresh.has(place.id) && !place.visitNote;
  const label = visited ? `✓ ${formatVisitedLabel(place.visitedAt)}` : '가 봤어요';
  return (
    <View style={styles.row}>
      <PressableScale
        feedback="chip"
        haptic={null}
        accessibilityRole="switch"
        accessibilityLabel={`${name} 가 봤어요`}
        accessibilityState={{ checked: visited, busy, disabled: busy }}
        accessibilityHint={visited ? '다시 누르면 다녀온 기록을 지워요' : '다녀온 곳으로 표시해요'}
        disabled={busy}
        onPress={() => visit.toggle(place)}
        style={[styles.chip, visited ? styles.on : onMuted ? styles.offOnMuted : styles.off]}
      >
        <Text style={visited ? styles.textOn : styles.textOff}>{label}</Text>
      </PressableScale>
      {busy ? <ActivityIndicator size="small" color={colors.textTertiary} accessibilityLabel="기록하는 중" /> : null}
      {justNow && !busy ? (
        <>
          <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${name} 가 봤어요 되돌리기`} onPress={() => visit.toggle(place)} style={styles.link}>
            <Text style={styles.linkText}>되돌리기</Text>
          </PressableScale>
          <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${name} 한 줄 기록 남기기`} onPress={onNote} style={styles.link}>
            <Text style={styles.linkText}>한 줄 남기기</Text>
          </PressableScale>
        </>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm, rowGap: spacing.xs },
    chip: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: radius.pill },
    off: { backgroundColor: c.surfaceMuted },
    offOnMuted: { backgroundColor: c.surface },
    on: { backgroundColor: c.accentMuted },
    textOff: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    textOn: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    link: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.xs },
    linkText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
  });
