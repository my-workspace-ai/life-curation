import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import MapView, { Marker, type MapPressEvent, type Region } from 'react-native-maps';
import { useReducedMotion } from 'react-native-reanimated';

import { PressableScale } from '@/components/PressableScale';
import { useTabSwipeBlock } from '@/components/TabSwipe';
import { fitRegion, safeRegion, type EdgePadding, type MapRegion, type Viewport } from '@/lib/courseMap';
import { clusterSpots, nearScreen, revealRegion, savedMapLabel, zoomInto, type SpotCluster } from '@/lib/savedMap';
import { courseMap, fontSize, fontWeight, radius, savedMap, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

import type { SavedMapProps } from './SavedMapTypes';

/**
 * 저장한 곳 전체 지도 (iOS, Apple 지도). 겹치는 핀은 수로 묶고 누르면 다가간다.
 * - 화면 근처의 핀만 그리고, 같은 확대 단계에서는 지도를 옮겨도 묶음이 바뀌지 않는다 (lib/savedMap.ts)
 * - 고른 핀이 아래 카드나 위 버튼에 가리면 확대는 그대로 두고 옮긴다
 * - 핀은 낭독기에 따로 읽히지 않으므로 지도 요약 하나만 주고 목록으로 안내한다
 */
export function SavedMap({ spots, selected, onSelect, coveredBottom }: SavedMapProps) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const reduced = useReducedMotion();
  const swipeBlock = useTabSwipeBlock();
  const ref = useRef<MapView>(null);
  const lastPinPress = useRef(0);
  const [layout, setLayout] = useState<Viewport | null>(null);
  const [region, setRegion] = useState<MapRegion | null>(null);

  const padding = useMemo<EdgePadding>(
    () => ({ top: courseMap.edge.top, left: savedMap.side, right: savedMap.side, bottom: savedMap.bottom }),
    [],
  );
  const overview = useMemo(() => (layout ? fitRegion(spots.map((s) => s.coordinate), layout, padding) : null), [spots, layout, padding]);
  const shown = region ?? overview;
  const clusters = useMemo(() => (shown && layout ? nearScreen(clusterSpots(spots, shown, layout), shown) : []), [spots, shown, layout]);
  const chosen = useMemo(() => new Set(selected), [selected]);

  const move = (to: MapRegion | null) => {
    const safe = to ? safeRegion(to) : null;
    if (safe) ref.current?.animateToRegion(safe, reduced ? 0 : courseMap.cameraMs);
  };

  // 조건을 바꿔 보여 줄 곳이 달라졌을 때만 전체를 다시 보인다
  const keys = spots.map((s) => s.key).join('\n');
  const lastKeys = useRef<string | null>(null);
  useEffect(() => {
    if (!overview) return;
    const before = lastKeys.current;
    lastKeys.current = keys;
    if (before !== null && before !== keys) move(overview);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, overview]);

  // 카드 높이를 알게 된 뒤 고른 핀이 가려졌으면 옮긴다. 사용자가 지도를 옮길 때는 따라가지 않는다
  const picked = spots.find((s) => s.key === selected[0]) ?? null;
  useEffect(() => {
    if (!picked || !shown || !layout) return;
    move(revealRegion(picked.coordinate, shown, layout, { ...padding, bottom: coveredBottom + savedMap.bottom }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked?.key, coveredBottom, layout]);

  const press = (c: SpotCluster) => {
    lastPinPress.current = Date.now();
    Keyboard.dismiss();
    if (c.spots.length === 1) return onSelect([c.key]);
    const into = shown && layout ? zoomInto(c, shown, layout, padding) : null;
    if (!into) return onSelect(c.spots.map((s) => s.key));
    onSelect([]);
    move(into);
  };

  return (
    <View
      {...swipeBlock}
      style={styles.flex}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setLayout((v) => (v && v.width === width && v.height === height ? v : { width, height }));
      }}
    >
      {layout && overview ? (
        <View style={StyleSheet.absoluteFill} accessible accessibilityRole="image" accessibilityLabel={savedMapLabel(spots.length)}>
          <View style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <MapView
              ref={ref}
              style={StyleSheet.absoluteFill}
              initialRegion={overview}
              userInterfaceStyle={scheme}
              rotateEnabled={false}
              pitchEnabled={false}
              showsCompass={false}
              onRegionChangeComplete={(r: Region) => setRegion(safeRegion(r))}
              onPress={(e: MapPressEvent) => {
                Keyboard.dismiss();
                if (e.nativeEvent.action === 'marker-press' || Date.now() - lastPinPress.current < courseMap.pinPressGuardMs) return;
                onSelect([]);
              }}
            >
              {clusters.map((c) => {
                const on = c.spots.some((s) => chosen.has(s.key));
                const many = c.spots.length > 1;
                const visited = c.spots.every((s) => s.visited);
                const height = on ? courseMap.pinSelectedHeight : courseMap.pinHeight;
                return (
                  <Marker
                    // 모양이 바뀌면 새로 만든다 (iOS 주석 뷰의 크기를 내용에 따라 다시 계산하도록)
                    key={`${c.key}-${c.spots.length}-${on}-${visited}-${scheme}`}
                    coordinate={c.coordinate}
                    centerOffset={{ x: 0, y: -(height + courseMap.pinTail) / 2 }}
                    zIndex={on ? 100 : many ? 20 : 10}
                    tracksViewChanges={false}
                    onPress={(e) => {
                      e.stopPropagation();
                      press(c);
                    }}
                  >
                    <View style={styles.wrap}>
                      <View style={[styles.pin, { height }, visited ? styles.pinVisited : styles.pinNew, on && styles.pinOn]}>
                        {many ? (
                          <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={[styles.count, visited ? styles.textVisited : styles.textNew]}>{`${c.spots.length}곳`}</Text>
                        ) : (
                          <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} numberOfLines={1} style={[styles.name, on && styles.nameOn, visited ? styles.textVisited : styles.textNew]}>
                            {visited ? `✓ ${c.spots[0].name}` : c.spots[0].name}
                          </Text>
                        )}
                      </View>
                      <View style={[styles.tail, { borderTopColor: visited ? colors.textTertiary : colors.accent }]} />
                    </View>
                  </Marker>
                );
              })}
            </MapView>
          </View>
        </View>
      ) : null}
      {spots.length > 1 ? (
        <PressableScale
          feedback="chip"
          haptic={null}
          accessibilityRole="button"
          accessibilityLabel="지도에서 모두 보기"
          onPress={() => {
            onSelect([]);
            move(overview);
          }}
          style={styles.all}
        >
          <Text style={styles.allText}>전체 보기</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.surfaceMuted },
    wrap: { alignItems: 'center' },
    pin: {
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: courseMap.pinHeight,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.pill,
      borderWidth: courseMap.pinBorder,
    },
    pinNew: { backgroundColor: c.accent, borderColor: c.surface },
    pinVisited: { backgroundColor: c.surface, borderColor: c.textTertiary },
    pinOn: { borderColor: c.textPrimary },
    name: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, maxWidth: savedMap.nameMaxWidth },
    nameOn: { maxWidth: courseMap.pinNameMaxWidth },
    count: { fontSize: fontSize.body, fontWeight: fontWeight.bold },
    textNew: { color: c.textOnAccent },
    textVisited: { color: c.textSecondary },
    tail: {
      width: 0,
      height: 0,
      borderLeftWidth: courseMap.pinTail,
      borderRightWidth: courseMap.pinTail,
      borderTopWidth: courseMap.pinTail,
      borderLeftColor: 'transparent',
      borderRightColor: 'transparent',
    },
    all: {
      position: 'absolute',
      top: spacing.md,
      right: spacing.md,
      minHeight: size.minTouch,
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    allText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
  });
