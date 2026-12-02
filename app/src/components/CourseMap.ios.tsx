import * as Location from 'expo-location';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import MapView, { Marker, Polyline, type MapPressEvent } from 'react-native-maps';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PressableScale } from '@/components/PressableScale';
import {
  courseLegs,
  courseMapVisible,
  coursePins,
  fitRegion,
  focusRegion,
  legArrowVisible,
  mapAccessibilityLabel,
  pinsCrowded,
  pinSpread,
  type CoursePin,
  type EdgePadding,
  type Viewport,
} from '@/lib/courseMap';
import { applyRoutes, NO_ROUTES } from '@/lib/walkRoute';
import { courseMap, fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

import type { CourseMapProps } from './CourseMapTypes';

/**
 * 코스 지도 (iOS, Apple 지도): 번호 핀 + 실제 도보 경로(실선) 또는 순서를 잇는 점선 곡선 + 방향 화살표. 설계: docs/product/course-map.md
 * - 저장한 곳은 채운 핀, 근처 추천은 테두리 핀. 겹치면 번호만 있는 핀으로 줄인다.
 * - 고르면 그 핀에 이름이 붙고 카메라가 다가간다. 고르지 않으면 코스 전체가 시트 위 영역에 들어온다.
 * - 위치 권한을 요청하지 않는다. 이미 허용돼 있을 때만 내 위치를 보여 준다.
 * - 낭독기에는 지도 요약 하나만 준다. 핀에 준 이름은 네이티브 뷰에 적용되지 않는다 (react-native-maps Fabric).
 * - 코스가 지나치게 넓으면 그리지 않는다 (courseMapVisible). 카메라 영역은 모두 safeRegion 을 거친다.
 * - 회전·기울임을 막아 화살표 방향을 북쪽 고정으로 그린다.
 */
export function CourseMap({ stops, routes = NO_ROUTES, selected = null, onSelect, coveredBottom = 0, covered = false, locationVersion = 0, preview = false }: CourseMapProps) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const ref = useRef<MapView>(null);
  const lastPinPress = useRef(0);
  const [layout, setLayout] = useState<Viewport | null>(null);
  const [showsUser, setShowsUser] = useState(false);

  const pins = useMemo(() => coursePins(stops), [stops]);
  const legs = useMemo(() => applyRoutes(courseLegs(stops), routes), [stops, routes]);
  const spread = useMemo(() => pinSpread(pins), [pins]);
  const visible = useMemo(() => courseMapVisible(Platform.OS, stops), [stops]);
  const padding = useMemo<EdgePadding>(() => {
    const edge = preview ? courseMap.previewEdge : courseMap.edge;
    return { top: edge.top, right: edge.side, left: edge.side, bottom: edge.bottom };
  }, [preview]);
  // 카메라는 시트에 가리지 않는 영역 기준으로 계산한다. MapKit 이 mapPadding(layoutMargins) 안쪽에 영역을 맞추기 때문이다
  const viewport = useMemo<Viewport | null>(
    () => (layout ? { width: layout.width, height: Math.max(0, layout.height - coveredBottom) } : null),
    [layout, coveredBottom],
  );

  const overview = useMemo(
    () => (viewport ? fitRegion(pins.map((p) => p.coordinate), viewport, padding) : null),
    [pins, viewport, padding],
  );
  const crowded = useMemo(() => (viewport ? pinsCrowded(pins.map((p) => p.coordinate), overview, viewport) : false), [pins, overview, viewport]);

  const selectedPin = pins.find((p) => p.index === selected) ?? null;
  const target = useMemo(
    () => (selectedPin && viewport ? focusRegion(selectedPin.coordinate, viewport, padding) : overview),
    [selectedPin, viewport, padding, overview],
  );

  // 처음에는 initialRegion 으로 바로 그리고, 이후 고르기·시트 높이가 바뀌면 카메라를 옮긴다.
  // 새로고침으로 stops 만 새 배열이 되면 값이 같으므로 사용자가 옮겨 둔 지도를 건드리지 않는다
  const lastTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!target) return;
    const key = JSON.stringify([selected, target]);
    const previous = lastTarget.current;
    lastTarget.current = key;
    if (previous === null || previous === key) return;
    ref.current?.animateToRegion(target, reduced ? 0 : courseMap.cameraMs);
  }, [target, selected, reduced]);

  useFocusEffect(
    useCallback(() => {
      if (preview) return;
      let alive = true;
      const read = () => {
        Location.getForegroundPermissionsAsync()
          .then((p) => {
            if (alive) setShowsUser(p.granted);
          })
          .catch(() => undefined);
      };
      read();
      // 설정 앱에서 권한을 바꾸고 돌아온 경우
      const sub = AppState.addEventListener('change', (s) => {
        if (s === 'active') read();
      });
      return () => {
        alive = false;
        sub.remove();
      };
      // locationVersion 이 바뀌면 다시 읽는다
    }, [preview, locationVersion]),
  );

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setLayout((v) => (v && v.width === width && v.height === height ? v : { width, height }));
  };

  const showAll = () => {
    onSelect?.(null);
    if (overview) ref.current?.animateToRegion(overview, reduced ? 0 : courseMap.cameraMs);
  };

  if (!visible) return null;

  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={onLayout}
      pointerEvents={preview ? 'none' : 'auto'}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
    >
      {viewport && overview ? (
        <View style={StyleSheet.absoluteFill} accessible accessibilityRole="image" accessibilityLabel={mapAccessibilityLabel(stops)}>
          <View style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <MapView
              ref={ref}
              style={StyleSheet.absoluteFill}
              initialRegion={target ?? overview}
              userInterfaceStyle={scheme}
              showsUserLocation={showsUser}
              rotateEnabled={false}
              pitchEnabled={false}
              scrollEnabled={!preview}
              zoomEnabled={!preview}
              showsCompass={false}
              showsPointsOfInterests={!preview}
              // Apple 로고와 법적 표시가 시트에 가리지 않게 올린다 (MKMapView layoutMargins, 아래 안전 영역은 MapKit 이 더한다)
              mapPadding={{ top: 0, left: 0, right: 0, bottom: Math.max(0, coveredBottom - insets.bottom) }}
              onPress={(e: MapPressEvent) => {
                // 지도 누름은 핀을 눌렀을 때도 뒤따라올 수 있다 (react-native-maps iOS 는 action 을 늘 'press' 로 준다)
                if (e.nativeEvent.action === 'marker-press' || Date.now() - lastPinPress.current < courseMap.pinPressGuardMs) return;
                onSelect?.(null);
              }}
            >
              {legs.flatMap((leg) => [
                <Polyline
                  key={`casing-${leg.from}-${leg.real}-${scheme}`}
                  coordinates={leg.coordinates}
                  strokeColor={colors.surface}
                  strokeWidth={courseMap.lineCasingWidth}
                  lineCap="round"
                  zIndex={1}
                />,
                <Polyline
                  key={`line-${leg.from}-${leg.real}-${scheme}`}
                  coordinates={leg.coordinates}
                  strokeColor={colors.accent}
                  strokeWidth={courseMap.lineWidth}
                  lineDashPattern={leg.real ? undefined : [...courseMap.lineDash]}
                  lineCap="round"
                  zIndex={2}
                />,
              ])}
              {legs
                .filter((leg) => legArrowVisible(leg, overview, viewport))
                .map((leg) => (
                  <Marker key={`arrow-${leg.from}-${leg.real}-${scheme}`} coordinate={leg.mid} zIndex={1} tappable={false} tracksViewChanges={false}>
                    <View style={styles.arrow} accessible={false} importantForAccessibility="no-hide-descendants">
                      <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={[styles.arrowText, { transform: [{ rotate: `${leg.bearingDeg}deg` }] }]}>↑</Text>
                    </View>
                  </Marker>
                ))}
              {pins.map((pin) => {
                const on = pin.index === selected;
                const shift = spread.get(pin.index);
                // 겹친 자리에서 고른 핀은 한 줄 올려 옆 핀을 가리지 않게 한다
                const lift = on && shift !== undefined ? courseMap.pinHeight + courseMap.pinTail : 0;
                const full = on ? courseMap.pinSelectedHeight : courseMap.pinHeight;
                return (
                  <Marker
                    // 모양이 바뀌면 새로 만든다 (iOS 주석 뷰 크기가 내용에 따라 다시 잡히도록)
                    key={`pin-${pin.index}-${on}-${crowded}-${shift ?? 0}-${scheme}`}
                    coordinate={pin.coordinate}
                    centerOffset={{ x: on ? 0 : (shift ?? 0) * courseMap.pinSpread, y: -(full + courseMap.pinTail) / 2 - lift }}
                    zIndex={on ? 100 : 10 + pin.number}
                    tracksViewChanges={false}
                    onPress={(e) => {
                      e.stopPropagation();
                      lastPinPress.current = Date.now();
                      onSelect?.(pin.index);
                    }}
                  >
                    <Pin pin={pin} selected={on} compact={crowded && !on} />
                  </Marker>
                );
              })}
            </MapView>
          </View>
        </View>
      ) : null}
      {!preview && pins.length > 1 ? (
        <PressableScale feedback="chip" haptic={null} accessibilityRole="button" accessibilityLabel="지도에서 코스 전체 보기" onPress={showAll} style={styles.all}>
          <Text style={styles.allText}>전체 보기</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** 카드 안에 넣는 작은 지도 (코스 만들기 결과·공개 코스). 누르거나 움직이지 않는다 */
export function CourseMapPreview({ stops }: Pick<CourseMapProps, 'stops'>) {
  const styles = useThemedStyles(makeStyles);
  if (!courseMapVisible(Platform.OS, stops)) return null;
  return (
    <View style={styles.preview}>
      <CourseMap stops={stops} preview />
    </View>
  );
}

function Pin({ pin, selected, compact }: { pin: CoursePin; selected: boolean; compact: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.pinWrap}>
      <View style={[styles.pin, pin.saved ? styles.pinSaved : styles.pinSuggested, selected && styles.pinSelected]}>
        <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={[styles.pinNumber, pin.saved ? styles.textSaved : styles.textSuggested]}>{pin.number}</Text>
        {compact ? null : (
          <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={[styles.pinLabel, pin.saved ? styles.textSaved : styles.textSuggested]} numberOfLines={1}>
            {selected ? pin.name : pin.slotLabel}
          </Text>
        )}
      </View>
      <View style={[styles.tail, pin.saved ? styles.tailSaved : styles.tailSuggested]} />
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    preview: {
      height: courseMap.previewHeight,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surfaceMuted,
      overflow: 'hidden',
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
    pinWrap: { alignItems: 'center' },
    pin: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      height: courseMap.pinHeight,
      minWidth: courseMap.pinHeight,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.pill,
      borderWidth: courseMap.pinBorder,
    },
    pinSelected: { height: courseMap.pinSelectedHeight, paddingHorizontal: spacing.md },
    pinSaved: { backgroundColor: c.accent, borderColor: c.surface },
    pinSuggested: { backgroundColor: c.surface, borderColor: c.accent },
    pinNumber: { fontSize: fontSize.body, fontWeight: fontWeight.bold },
    pinLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, maxWidth: courseMap.pinNameMaxWidth },
    textSaved: { color: c.textOnAccent },
    textSuggested: { color: c.accentText },
    tail: {
      width: 0,
      height: 0,
      borderLeftWidth: courseMap.pinTail,
      borderRightWidth: courseMap.pinTail,
      borderTopWidth: courseMap.pinTail,
      borderLeftColor: 'transparent',
      borderRightColor: 'transparent',
    },
    tailSaved: { borderTopColor: c.accent },
    tailSuggested: { borderTopColor: c.accent },
    arrow: {
      width: courseMap.arrow,
      height: courseMap.arrow,
      borderRadius: radius.pill,
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    arrowText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.accentText },
  });
