/**
 * 내 장소 지도 — 순수 함수 (Node 테스트용). 그리는 쪽은 components/SavedMap.ios.tsx.
 * 겹치는 핀을 하나로 묶고, 누른 핀이 아래 카드나 위 버튼에 가리지 않게 카메라를 옮긴다.
 */
import { fitRegion, isMappable, project, toScreen, type EdgePadding, type LatLng, type MapRegion, type Viewport } from './courseMap.ts';
import type { PlaceHit } from './postFilter.ts';

/** 이름표 핀끼리 겹치는 거리 (pt). 이보다 가까우면 묶는다 */
export const PIN_BOX = { width: 108, height: 44 } as const;

export interface MapSpot {
  key: string;
  name: string;
  visited: boolean;
  coordinate: LatLng;
}

export interface SpotCluster {
  key: string;
  spots: MapSpot[];
  coordinate: LatLng;
}

export function mapSpots(hits: readonly PlaceHit[]): MapSpot[] {
  return hits.flatMap(({ key, place }) =>
    isMappable(place) ? [{ key, name: place.place_name ?? '이름 없는 장소', visited: Boolean(place.visitedAt), coordinate: { latitude: place.lat, longitude: place.lng } }] : [],
  );
}

/** 지도에 없는 곳 안내. 모두 있으면 null */
export function unmappedLabel(total: number, mapped: number): string | null {
  return total > mapped ? `지도 위치를 모르는 ${total - mapped}곳은 목록에 있어요` : null;
}

/** 확대 단계. 조금 움직일 때마다 묶음이 바뀌지 않게 단계로 끊는다 */
function unitsPerPt(region: MapRegion, viewport: Viewport): number {
  return 2 ** (Math.round(Math.log2(region.longitudeDelta / 360 / viewport.width) * 2) / 2);
}

/** 화면에서 겹치는 핀을 묶는다. 같은 확대 단계에서는 지도를 옮겨도 묶음이 같다 */
export function clusterSpots(spots: readonly MapSpot[], region: MapRegion, viewport: Viewport): SpotCluster[] {
  if (!(viewport.width > 0)) return [];
  const unit = unitsPerPt(region, viewport);
  const groups: Array<{ x: number; y: number; spots: MapSpot[] }> = [];
  for (const spot of spots) {
    const p = project(spot.coordinate);
    const group = groups.find((g) => Math.abs(g.x - p.x) < PIN_BOX.width * unit && Math.abs(g.y - p.y) < PIN_BOX.height * unit);
    if (group) group.spots.push(spot);
    else groups.push({ ...p, spots: [spot] });
  }
  return groups.map((g) => ({ key: g.spots[0].key, spots: g.spots, coordinate: g.spots[0].coordinate }));
}

/** 화면 근처의 묶음만 그린다 (한 화면 밖까지) */
export function nearScreen(clusters: readonly SpotCluster[], region: MapRegion): SpotCluster[] {
  return clusters.filter(
    (c) => Math.abs(c.coordinate.latitude - region.latitude) <= region.latitudeDelta * 1.5 && Math.abs(c.coordinate.longitude - region.longitude) <= region.longitudeDelta * 1.5,
  );
}

/** 묶음을 눌렀을 때 다가갈 영역. 더 다가가도 풀리지 않으면 null (카드로 보여 준다) */
export function zoomInto(cluster: SpotCluster, region: MapRegion, viewport: Viewport, padding: EdgePadding): MapRegion | null {
  const next = fitRegion(cluster.spots.map((s) => s.coordinate), viewport, padding, CLUSTER_MIN_SPAN_M);
  if (!next || next.longitudeDelta > region.longitudeDelta * 0.8) return null;
  return clusterSpots(cluster.spots, next, viewport).length > 1 ? next : null;
}
const CLUSTER_MIN_SPAN_M = 120;

/** 고른 핀이 가려지면 보이는 영역의 가운데로 옮긴 영역 (확대는 그대로). 잘 보이면 null */
export function revealRegion(point: LatLng, region: MapRegion, viewport: Viewport, padding: EdgePadding): MapRegion | null {
  const p = toScreen(point, region, viewport);
  const inside = p.x >= padding.left && p.x <= viewport.width - padding.right && p.y >= padding.top && p.y <= viewport.height - padding.bottom;
  if (inside) return null;
  const dx = p.x - (padding.left + viewport.width - padding.right) / 2;
  const dy = p.y - (padding.top + viewport.height - padding.bottom) / 2;
  return {
    ...region,
    latitude: region.latitude - (dy / viewport.height) * region.latitudeDelta,
    longitude: region.longitude + (dx / viewport.width) * region.longitudeDelta,
  };
}

/** 지도 요약 (화면 낭독기). 핀은 따로 읽지 않으므로 목록으로 안내한다 */
export function savedMapLabel(count: number): string {
  return count === 0 ? '지도에 보여 줄 곳이 없어요' : `저장한 ${count}곳의 지도. 하나씩 들으려면 목록으로 바꿔 주세요`;
}
