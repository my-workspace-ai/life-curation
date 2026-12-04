/**
 * 코스 지도 순수 함수 (Node 테스트용). 설계: docs/product/course-map.md
 * 카메라 영역·곡선·거리·도보 시간·핀 라벨·시트 위치를 계산한다. 지도 라이브러리를 import 하지 않는다.
 */
import { SLOT_LABEL, type CourseSlot, type Transport } from './course.ts';
import { formatDistance, spokenDistance, WALKABLE_M } from './distance.ts';

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface MapRegion extends LatLng {
  latitudeDelta: number;
  longitudeDelta: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface EdgePadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 지도에 필요한 칸 정보 (CourseStop·PublicStop 공통) */
export interface MapStop {
  slot: CourseSlot;
  source: 'saved' | 'suggested';
  place_name: string;
  lat: number | null;
  lng: number | null;
  leg_distance_m: number | null;
}

/** 코스 지도를 그리는 플랫폼. iOS는 Apple 지도(키 불필요), Android는 Google 지도 키가 필요해 목록만 보여 준다 */
export function courseMapSupported(os: string): boolean {
  return os === 'ios';
}

// ---- 핀 ----

export interface CoursePin {
  /** 코스 안 순서 (0부터, 목록의 칸 번호와 같음) */
  index: number;
  /** 화면 번호 (1부터) */
  number: number;
  slotLabel: string;
  name: string;
  saved: boolean;
  coordinate: LatLng;
}

/** 지도에 찍을 수 있는 좌표인지. (0, 0)은 좌표가 없는 값으로 본다 */
export function isMappable(p: { lat: number | null; lng: number | null }): p is { lat: number; lng: number } {
  if (typeof p.lat !== 'number' || typeof p.lng !== 'number' || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return false;
  if (Math.abs(p.lat) > MAX_LAT || Math.abs(p.lng) > 180) return false;
  return !(p.lat === 0 && p.lng === 0);
}

/** 칸 → 핀. 좌표가 없는 칸은 빼되 번호는 목록과 같게 둔다 (1, 3, 4 처럼 건너뛴다) */
export function coursePins(stops: readonly MapStop[]): CoursePin[] {
  const out: CoursePin[] = [];
  stops.forEach((s, index) => {
    if (!isMappable(s)) return;
    out.push({
      index,
      number: index + 1,
      slotLabel: SLOT_LABEL[s.slot],
      name: s.place_name,
      saved: s.source === 'saved',
      coordinate: { latitude: s.lat, longitude: s.lng },
    });
  });
  return out;
}

/** 지도 전체의 화면 낭독: "코스 지도. 1번 점심 온고지신, 2번 볼거리 서울숲" (핀은 따로 읽지 않는다) */
export function mapAccessibilityLabel(stops: readonly MapStop[]): string {
  return `코스 지도. ${coursePins(stops).map((p) => `${p.number}번 ${p.slotLabel} ${p.name}`).join(', ')}`;
}

/** 이 안에 있는 핀은 같은 자리로 본다 (m) */
const SAME_SPOT_M = 5;

/**
 * 같은 자리에 겹친 핀을 옆으로 벌리는 칸 수: 핀 순서(index) → -0.5, 0.5 처럼 가운데 기준.
 * 겹치지 않는 핀은 넣지 않는다. 화면 간격은 부르는 쪽이 곱한다.
 */
export function pinSpread(pins: readonly CoursePin[]): Map<number, number> {
  const groups: CoursePin[][] = [];
  for (const pin of pins) {
    const group = groups.find((g) => haversineMeters(g[0].coordinate, pin.coordinate) <= SAME_SPOT_M);
    if (group) group.push(pin);
    else groups.push([pin]);
  }
  const out = new Map<number, number>();
  for (const g of groups) {
    if (g.length > 1) g.forEach((p, i) => out.set(p.index, i - (g.length - 1) / 2));
  }
  return out;
}

/** 코스가 이보다 넓으면 지도를 그리지 않는다 (m). 좌표가 잘못됐을 가능성이 크고 한 화면에서 읽을 수 없다 */
export const MAX_COURSE_SPAN_M = 500_000;

/** 지도를 그릴 코스인지: 지원 플랫폼이고, 핀이 있고, 범위가 지나치게 넓지 않고, 날짜변경선을 넘지 않는다 */
export function courseMapVisible(os: string, stops: readonly MapStop[]): boolean {
  if (!courseMapSupported(os)) return false;
  const pts = coursePins(stops).map((p) => p.coordinate);
  return pts.length > 0 && pts.every((a, i) => pts.slice(i + 1).every((b) => Math.abs(a.longitude - b.longitude) <= 180 && haversineMeters(a, b) <= MAX_COURSE_SPAN_M));
}

/** 지도에 없는 칸 안내. 모두 지도에 있으면 null */
export function unmappedNotice(stops: readonly MapStop[]): string | null {
  const names = stops.filter((s) => !isMappable(s)).map((s) => s.place_name);
  if (names.length === 0) return null;
  return `지도 위치를 모르는 곳은 목록에만 있어요: ${names.join(', ')}`;
}

// ---- 웹 메르카토르 (MapKit·타일 지도와 같은 투영). x·y 는 0~1 ----

const MAX_LAT = 85;
const EARTH_M = 40_075_016.686;

interface Pt {
  x: number;
  y: number;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function project(c: LatLng): Pt {
  // 극에서는 투영이 무한대가 된다
  const s = Math.sin((clamp(c.latitude, -MAX_LAT, MAX_LAT) * Math.PI) / 180);
  return { x: c.longitude / 360 + 0.5, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
}

function unproject(p: Pt): LatLng {
  return {
    latitude: (Math.atan(Math.sinh(Math.PI * (1 - 2 * p.y))) * 180) / Math.PI,
    longitude: clamp((p.x - 0.5) * 360, -180, 180),
  };
}

// ---- 카메라 ----

/** 전체 보기에서 코스가 아주 좁아도 이보다 더 확대하지 않는다 (m) */
export const MIN_SPAN_M = 200;
/** 장소 하나를 볼 때 보여 줄 폭 (m) */
export const FOCUS_SPAN_M = 600;
const MIN_AVAILABLE_PT = 40;

/** MapKit 이 받는 한계(위도 180도·경도 360도)보다 조금 작게 */
const MAX_LAT_DELTA = 170;
const MAX_LNG_DELTA = 350;

/**
 * 지도에 넘겨도 되는 영역. 폭과 중심을 유효한 범위로 자르고, 유한하지 않거나 폭이 없으면 null.
 * 범위를 벗어난 영역을 MapKit 에 주면 앱이 종료된다 (NSInvalidArgumentException: Invalid Region).
 */
export function safeRegion(r: MapRegion): MapRegion | null {
  if (![r.latitude, r.longitude, r.latitudeDelta, r.longitudeDelta].every(Number.isFinite)) return null;
  if (r.latitudeDelta <= 0 || r.longitudeDelta <= 0) return null;
  const latitudeDelta = Math.min(r.latitudeDelta, MAX_LAT_DELTA);
  const longitudeDelta = Math.min(r.longitudeDelta, MAX_LNG_DELTA);
  const maxLat = 90 - latitudeDelta / 2;
  const maxLng = 180 - longitudeDelta / 2;
  return { latitude: clamp(r.latitude, -maxLat, maxLat), longitude: clamp(r.longitude, -maxLng, maxLng), latitudeDelta, longitudeDelta };
}

/**
 * 모든 점이 padding 안쪽(시트·헤더에 가리지 않는 영역)에 들어오고 그 가운데에 오는 지도 영역.
 * 유효한 점이 없거나 화면 크기를 모르면 null. 결과는 늘 safeRegion 을 거친다.
 */
export function fitRegion(points: readonly LatLng[], viewport: Viewport, padding: EdgePadding, minSpanM: number = MIN_SPAN_M): MapRegion | null {
  const valid = points.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  if (valid.length === 0 || !(viewport.width > 0 && viewport.height > 0)) return null;
  const pts = valid.map(project);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const availW = Math.max(MIN_AVAILABLE_PT, viewport.width - padding.left - padding.right);
  const availH = Math.max(MIN_AVAILABLE_PT, viewport.height - padding.top - padding.bottom);
  const midLat = unproject({ x: 0.5, y: (minY + maxY) / 2 }).latitude;
  const minSpan = minSpanM / (EARTH_M * Math.cos((midLat * Math.PI) / 180));
  // 화면 1pt 에 해당하는 투영 거리
  const unitsPerPt = Math.max((maxX - minX) / availW, (maxY - minY) / availH, minSpan / Math.min(availW, availH));
  // 가리지 않는 영역의 가운데가 화면 가운데에서 떨어진 만큼 지도를 반대로 민다
  const offsetX = (padding.left - padding.right) / 2;
  const offsetY = (padding.top - padding.bottom) / 2;
  const cx = (minX + maxX) / 2 - offsetX * unitsPerPt;
  const cy = (minY + maxY) / 2 - offsetY * unitsPerPt;
  const halfH = (viewport.height * unitsPerPt) / 2;
  const center = unproject({ x: cx, y: cy });
  return safeRegion({
    ...center,
    latitudeDelta: unproject({ x: cx, y: cy - halfH }).latitude - unproject({ x: cx, y: cy + halfH }).latitude,
    longitudeDelta: viewport.width * unitsPerPt * 360,
  });
}

/** 장소 하나를 가운데 두고 가까이 보는 영역 */
export function focusRegion(point: LatLng, viewport: Viewport, padding: EdgePadding): MapRegion | null {
  return fitRegion([point], viewport, padding, FOCUS_SPAN_M);
}

/** 영역 안에서 점의 화면 위치 (pt) */
export function toScreen(point: LatLng, region: MapRegion, viewport: Viewport): Pt {
  const p = project(point);
  const c = project(region);
  const unitsPerPt = region.longitudeDelta / 360 / viewport.width;
  return { x: viewport.width / 2 + (p.x - c.x) / unitsPerPt, y: viewport.height / 2 + (p.y - c.y) / unitsPerPt };
}

/** 이름표 핀("1 점심")끼리 겹치는 거리 (pt). 겹치면 번호만 있는 핀으로 그린다 */
export const PIN_LABEL_BOX = { width: 68, height: 40 } as const;

export function pinsCrowded(points: readonly LatLng[], region: MapRegion | null, viewport: Viewport): boolean {
  if (!region) return false;
  const pts = points.map((p) => toScreen(p, region, viewport));
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      if (Math.abs(pts[i].x - pts[j].x) < PIN_LABEL_BOX.width && Math.abs(pts[i].y - pts[j].y) < PIN_LABEL_BOX.height) return true;
    }
  }
  return false;
}

// ---- 잇는 선 ----

/** 곡선이 직선에서 벗어나는 정도 (구간 길이 대비). 실제 길이 아니라 순서를 잇는 선임을 드러낸다 */
export const CURVE_RATIO = 0.12;
const CURVE_SAMPLES = 16;

export interface CourseLeg {
  /** 출발·도착 칸 순서 (0부터) */
  from: number;
  to: number;
  coordinates: LatLng[];
  /** 곡선 가운데 점 (방향 화살표 자리) */
  mid: LatLng;
  /** 화면에서 진행 방향. 위(북) 0도, 시계 방향 */
  bearingDeg: number;
  distanceM: number;
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 두 점을 잇는 부드러운 곡선. 진행 방향의 왼쪽으로 휜다 (갔다 돌아오는 구간이 겹치지 않게) */
export function curveBetween(a: LatLng, b: LatLng): LatLng[] {
  const p = project(a);
  const q = project(b);
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  // y 가 아래로 커지는 좌표에서 진행 방향의 왼쪽
  const ctrl = { x: (p.x + q.x) / 2 + dy * CURVE_RATIO * 2, y: (p.y + q.y) / 2 - dx * CURVE_RATIO * 2 };
  const out: LatLng[] = [];
  for (let i = 0; i <= CURVE_SAMPLES; i++) {
    const t = i / CURVE_SAMPLES;
    const u = 1 - t;
    out.push(unproject({ x: u * u * p.x + 2 * u * t * ctrl.x + t * t * q.x, y: u * u * p.y + 2 * u * t * ctrl.y + t * t * q.y }));
  }
  out[0] = a;
  out[CURVE_SAMPLES] = b;
  return out;
}

/** 핀을 순서대로 잇는 구간. 좌표 없는 칸은 건너뛰고 앞뒤를 잇는다 */
export function courseLegs(stops: readonly MapStop[]): CourseLeg[] {
  const pins = coursePins(stops);
  const legs: CourseLeg[] = [];
  for (let i = 1; i < pins.length; i++) {
    const a = pins[i - 1];
    const b = pins[i];
    const p = project(a.coordinate);
    const q = project(b.coordinate);
    const coordinates = curveBetween(a.coordinate, b.coordinate);
    const server = b.index === a.index + 1 ? stops[b.index].leg_distance_m : null;
    legs.push({
      from: a.index,
      to: b.index,
      coordinates,
      mid: coordinates[CURVE_SAMPLES / 2],
      bearingDeg: ((Math.atan2(q.x - p.x, p.y - q.y) * 180) / Math.PI + 360) % 360,
      distanceM: server ?? Math.round(haversineMeters(a.coordinate, b.coordinate)),
    });
  }
  return legs;
}

/** 화살표를 그릴 만큼 구간이 화면에서 긴지 (짧으면 핀에 가린다) */
export function legArrowVisible(leg: CourseLeg, region: MapRegion | null, viewport: Viewport): boolean {
  if (!region) return false;
  const a = toScreen(leg.coordinates[0], region, viewport);
  const b = toScreen(leg.coordinates[leg.coordinates.length - 1], region, viewport);
  return Math.hypot(a.x - b.x, a.y - b.y) >= MIN_ARROW_PT;
}
const MIN_ARROW_PT = 96;

// ---- 거리·시간 어림 ----

/** 직선 거리 → 실제 걷는 거리 어림 배수 (서울·부산 3구간의 Apple 도보 경로로 맞춤, 문서 4절) */
export const DETOUR_FACTOR = 1.3;
/** 걷는 속도 (m/분) */
export const WALK_M_PER_MIN = 70;
/** 대중교통·자동차 코스에서도 이 직선 거리 안이면 걷는 시간을 보여 준다 (값은 distance.ts, 기존 import 경로 유지용 재수출) */
export { WALKABLE_M };

/** 걸어서 걸리는 시간 어림 (분, 1 이상). 거리를 모르면 null */
export function walkMinutes(meters: number | null | undefined): number | null {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) return null;
  return Math.max(1, Math.round((meters * DETOUR_FACTOR) / WALK_M_PER_MIN));
}

/** 이보다 오래 걸리는 구간은 걷는 시간을 적지 않는다 (분) */
export const MAX_WALK_MIN = 120;

/** 반올림하면 0m 인 구간 */
export function isSamePlace(meters: number | null | undefined): boolean {
  return typeof meters === 'number' && meters >= 0 && Math.round(meters) === 0;
}

/** 75 → "1시간 15분", 60 → "1시간", 8 → "8분" */
export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}분`;
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
}

const RIDE_LABEL: Record<Exclude<Transport, 'walk'>, string> = { transit: '대중교통 이동', car: '자동차 이동' };

/** 이 구간을 걷는 구간으로 보여 주는지 */
function isWalkLeg(meters: number, transport: Transport): boolean {
  return transport === 'walk' || meters <= WALKABLE_M;
}

/** 칸 사이 이동 안내: "520m · 걸어서 약 10분" / "3.2km · 대중교통 이동" / "같은 곳". 너무 먼 걷기 구간은 거리만, 거리를 모르면 null */
export function legLabel(meters: number | null | undefined, transport: Transport): string | null {
  const d = formatDistance(meters);
  const min = walkMinutes(meters);
  if (d === null || min === null) return null;
  if (isSamePlace(meters)) return '같은 곳';
  if (!isWalkLeg(meters as number, transport)) return `${d} · ${RIDE_LABEL[transport as Exclude<Transport, 'walk'>]}`;
  return min > MAX_WALK_MIN ? d : `${d} · 걸어서 약 ${formatMinutes(min)}`;
}

/** 화면 낭독: "앞 장소에서 직선 거리 520미터, 걸어서 약 10분" */
export function legAccessibilityLabel(meters: number | null | undefined, transport: Transport): string | null {
  const label = legLabel(meters, transport);
  if (label === null) return null;
  if (isSamePlace(meters)) return '앞 장소와 같은 곳';
  return [`앞 장소에서 직선 거리 ${spokenDistance(meters)}`, ...label.split(' · ').slice(1)].join(', ');
}

/** 코스 전체 요약: "총 1.8km · 걸어서 약 33분". 걷지 않거나 너무 먼 구간이 있으면 거리만. 구간이 없으면 null */
export function courseTotalLabel(distancesM: ReadonlyArray<number | null>, transport: Transport): string | null {
  const legs = distancesM.filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d >= 0);
  if (legs.length === 0) return null;
  if (legs.every(isSamePlace)) return '모두 같은 곳';
  const total = formatDistance(legs.reduce((s, d) => s + d, 0));
  if (total === null) return null;
  if (!legs.every((d) => isWalkLeg(d, transport) && (walkMinutes(d) ?? 0) <= MAX_WALK_MIN)) return `총 ${total}`;
  const min = legs.reduce((s, d) => s + (isSamePlace(d) ? 0 : (walkMinutes(d) ?? 0)), 0);
  return `총 ${total} · 걸어서 약 ${formatMinutes(min)}`;
}

/** 코스 만들기 결과·공개 코스의 선과 숫자 안내. 지도가 없으면 선 이야기를 뺀다 */
export function previewNotice(stopCount: number, hasMap: boolean): string | null {
  if (stopCount < 2) return null;
  return `${hasMap ? '선은 들르는 순서예요. ' : ''}거리는 직선 거리, 시간은 어림값이에요.`;
}

// ---- 길찾기 (카카오맵 링크, 무료) ----

const KAKAO_MODE: Record<Transport, string> = { walk: 'walk', transit: 'traffic', car: 'car' };
/** 카카오맵 링크 경유지 상한 5 + 출발·도착 */
const KAKAO_ROUTE_MAX = 7;

/**
 * 카카오맵 길찾기 링크. 좌표 있는 칸이 2곳 미만이면 null.
 * 대중교통은 경유지를 받지 않아 두 곳일 때만 만든다 (카카오맵 URL 안내).
 */
export function kakaoRouteUrl(stops: readonly MapStop[], transport: Transport): string | null {
  const pins = coursePins(stops);
  if (pins.length < 2 || pins.length > KAKAO_ROUTE_MAX) return null;
  if (transport === 'transit' && pins.length > 2) return null;
  const parts = pins.map((p) => {
    // 쉼표·빗금은 링크 구분자라 이름에서 뺀다. 짝 없는 서로게이트는 encodeURIComponent 가 던지므로 바꾼다
    const name = p.name.replace(/[,/\\?#%]/g, ' ').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').replace(/\s+/g, ' ').trim() || `${p.number}번`;
    return `${encodeURIComponent(name)},${p.coordinate.latitude},${p.coordinate.longitude}`;
  });
  return `https://map.kakao.com/link/by/${KAKAO_MODE[transport]}/${parts.join('/')}`;
}

/** 구간 길찾기 이동수단: 가까우면 걷기, 아니면 코스 이동수단 */
export function legTransport(meters: number, transport: Transport): Transport {
  return isWalkLeg(meters, transport) ? 'walk' : transport;
}

// ---- 하단 시트 ----

export type SheetSnap = 'peek' | 'half' | 'full';
export const SHEET_SNAPS: readonly SheetSnap[] = ['peek', 'half', 'full'];

/** 시트가 보이는 높이 (pt). 작은 화면에서도 peek ≤ half ≤ full */
export function sheetHeights(containerH: number, opts: { peek: number; topGap: number; halfRatio: number }): Record<SheetSnap, number> {
  const full = Math.max(0, containerH - opts.topGap);
  const peek = Math.min(opts.peek, full);
  const half = Math.min(full, Math.max(peek, Math.round(containerH * opts.halfRatio)));
  return { peek, half, full };
}

/** 손을 뗐을 때 붙을 위치. 빠르게 밀면 그 방향의 다음 단계, 아니면 가장 가까운 단계 (velocity 는 아래로 양수, pt/ms) */
export function settleSnap(visible: number, velocity: number, heights: Record<SheetSnap, number>, from: SheetSnap): SheetSnap {
  if (Math.abs(velocity) >= FLING_PT_PER_MS) {
    const order = velocity < 0 ? SHEET_SNAPS : [...SHEET_SNAPS].reverse();
    const next = order.find((s) => (velocity < 0 ? heights[s] > visible : heights[s] < visible));
    return next ?? (velocity < 0 ? 'full' : 'peek');
  }
  return SHEET_SNAPS.reduce((best, s) => (Math.abs(heights[s] - visible) < Math.abs(heights[best] - visible) ? s : best), from);
}
const FLING_PT_PER_MS = 0.5;

/** 끄는 중의 시트 위치 (full 에서 아래로 내려온 거리). 잡은 순간의 위치에서 움직여 스프링 도중에 잡아도 튀지 않는다 */
export function dragOffset(grabbed: number, dy: number, heights: Record<SheetSnap, number>): number {
  return clamp(grabbed + dy, 0, heights.full - heights.peek);
}

/** 낭독기·손잡이 탭으로 한 단계 올리고 내리기 */
export function stepSnap(snap: SheetSnap, dir: 1 | -1): SheetSnap {
  const i = SHEET_SNAPS.indexOf(snap) + dir;
  return SHEET_SNAPS[Math.max(0, Math.min(SHEET_SNAPS.length - 1, i))];
}
