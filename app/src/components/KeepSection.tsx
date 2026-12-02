import { useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { applySchedule, withLater } from '@/lib/drawer';
import { setPlaceLater, takeOutPlaces } from '@/lib/drawerClient';
import { refreshDrawerNudges } from '@/lib/drawerNudgeSync';
import { daysToDrawer, isHeld, LATER_LABEL, placeFadeStage } from '@/lib/fading';
import { alertFailure, haptic } from '@/lib/haptics';
import type { SavedPlace, SavedPost } from '@/lib/myPosts';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 게시물 화면 장소 카드의 시듦 상태와 멈추기 (나중에 갈 곳, 더 두기, 서랍에서 꺼내기).
 * 예정일이 없는 서버(마이그레이션 전)와 가 본 곳에서는 그리지 않는다. 화면을 먼저 바꾸고 실패하면 되돌린다.
 */
export function KeepSection({ post, place, onChange }: {
  post: SavedPost;
  place: SavedPlace;
  onChange: (change: (p: SavedPost) => SavedPost) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const now = new Date();
  const left = daysToDrawer(place, now);
  const later = Boolean(place.laterAt);
  if (!place.id || place.visitedAt || (left === null && !later)) return null;
  const placeId = place.id;
  const name = place.place_name ?? '이 장소';
  const stage = placeFadeStage(post, place, now);
  const status = later
    ? '나중에 갈 곳이라 시들지 않아요.'
    : isHeld(place, now)
      ? '약속에 들어 있어 시들지 않아요.'
      : stage === 'drawer'
        ? '서랍에 들어 있어요.'
        : stage === 'forgotten'
          ? left === null || left < 1
            ? '약속을 확인하지 못해 서랍으로 내리지 않았어요.'
            : `${left === 1 ? '내일' : `${left}일 뒤`} 서랍으로 내려가요.`
          : null;

  const one = (list: SavedPost[]) => list[0];
  const run = async (before: SavedPost, request: Promise<unknown[] | null>, done: string) => {
    setBusy(true);
    const rows = await request;
    setBusy(false);
    if (rows === null) {
      const old = before.places.find((p) => p.id === placeId);
      onChange((p) => ({ ...p, places: p.places.map((x) => (x.id === placeId && old ? { ...x, laterAt: old.laterAt, drawerOn: old.drawerOn, fadeFrom: old.fadeFrom } : x)) }));
      alertFailure('바꾸지 못했어요', '연결을 확인하고 다시 시도해 주세요.');
      return;
    }
    onChange((p) => one(applySchedule([p], rows)));
    haptic('success');
    void refreshDrawerNudges();
    AccessibilityInfo.announceForAccessibility(done);
  };
  const toggleLater = () => {
    onChange((p) => one(withLater([p], placeId, later ? null : new Date().toISOString())));
    void run(post, setPlaceLater(placeId, !later), later ? '나중에 갈 곳을 해제했어요' : '나중에 갈 곳으로 표시했어요');
  };
  const keep = () => void run(post, takeOutPlaces([placeId]), stage === 'drawer' ? '서랍에서 꺼냈어요' : '시듦을 처음부터 다시 세요');
  const keepLabel = stage === 'drawer' ? '꺼내기' : stage === 'forgotten' ? '더 두기' : null;

  return (
    <View style={styles.wrap}>
      {status ? <Text style={styles.status}>{status}</Text> : null}
      <View style={styles.actions}>
        {keepLabel ? (
          <PressableScale
            feedback="chip"
            haptic={null}
            accessibilityRole="button"
            accessibilityLabel={`${name} ${keepLabel}`}
            accessibilityHint="시듦을 처음부터 다시 세요"
            accessibilityState={{ disabled: busy, busy }}
            disabled={busy}
            onPress={keep}
            style={[styles.chip, styles.chipStrong]}
          >
            <Text style={styles.chipStrongText}>{keepLabel}</Text>
          </PressableScale>
        ) : null}
        <PressableScale
          feedback="chip"
          haptic={null}
          accessibilityRole="switch"
          accessibilityLabel={`${name} ${LATER_LABEL}`}
          accessibilityHint={later ? '다시 누르면 그날부터 시듦을 세요' : '시들지 않게 남겨 둬요'}
          accessibilityState={{ checked: later, disabled: busy, busy }}
          disabled={busy}
          onPress={toggleLater}
          style={[styles.chip, later && styles.chipStrong]}
        >
          <Text style={later ? styles.chipStrongText : styles.chipText}>{later ? `✓ ${LATER_LABEL}` : LATER_LABEL}</Text>
        </PressableScale>
      </View>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: spacing.sm },
    status: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textSecondary },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    chip: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: radius.pill, backgroundColor: c.surfaceMuted },
    chipStrong: { backgroundColor: c.accentMuted },
    chipText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    chipStrongText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
  });
