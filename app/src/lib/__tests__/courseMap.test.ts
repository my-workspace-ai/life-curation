import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  courseLegs,
  courseMapSupported,
  coursePins,
  courseTotalLabel,
  curveBetween,
  dragOffset,
  fitRegion,
  focusRegion,
  formatMinutes,
  haversineMeters,
  isMappable,
  kakaoRouteUrl,
  legAccessibilityLabel,
  legArrowVisible,
  legLabel,
  legTransport,
  mapAccessibilityLabel,
  pinSpread,
  previewNotice,
  pinsCrowded,
  settleSnap,
  sheetHeights,
  stepSnap,
  toScreen,
  unmappedNotice,
  walkMinutes,
  type MapStop,
} from '../courseMap.ts';

const stop = (o: Partial<MapStop> = {}): MapStop => ({
  slot: 'lunch',
  source: 'saved',
  place_name: '온고지신',
  lat: 37.5444,
  lng: 127.0374,
  leg_distance_m: null,
  ...o,
});
const COURSE: MapStop[] = [
  stop(),
  stop({ slot: 'sight', place_name: '서울숲', lat: 37.5443, lng: 127.0418, source: 'suggested', leg_distance_m: 388 }),
  stop({ slot: 'cafe', place_name: '카페', lat: 37.5446, lng: 127.0559, leg_distance_m: 1243 }),
  stop({ slot: 'dinner', place_name: '저녁집', lat: 37.5405, lng: 127.056, leg_distance_m: 456 }),
];
const VIEW = { width: 400, height: 800 };
const PAD = { top: 60, right: 40, bottom: 420, left: 40 };

test('지도 지원: iOS만', () => {
  assert.equal(courseMapSupported('ios'), true);
  assert.equal(courseMapSupported('android'), false);
  assert.equal(courseMapSupported('web'), false);
});

test('isMappable: 없음·범위 밖·(0,0)은 제외', () => {
  assert.equal(isMappable({ lat: 37, lng: 127 }), true);
  assert.equal(isMappable({ lat: 0, lng: 127 }), true);
  for (const p of [{ lat: 0, lng: 0 }, { lat: null, lng: 127 }, { lat: NaN, lng: 127 }, { lat: 90, lng: 0 }, { lat: 37, lng: 181 }]) {
    assert.equal(isMappable(p), false, JSON.stringify(p));
  }
});

test('coursePins: 좌표 없는 칸을 빼도 번호는 목록과 같다', () => {
  const pins = coursePins([COURSE[0], stop({ lat: null, lng: null }), COURSE[2]]);
  assert.deepEqual(pins.map((p) => [p.number, p.index, p.slotLabel, p.saved]), [[1, 0, '점심', true], [3, 2, '카페', true]]);
  assert.equal(mapAccessibilityLabel(COURSE.slice(0, 2)), '코스 지도. 1번 점심 온고지신, 2번 볼거리 서울숲');
});

test('unmappedNotice', () => {
  assert.equal(unmappedNotice(COURSE), null);
  assert.equal(unmappedNotice([stop({ place_name: 'A', lat: null }), COURSE[1]]), '지도 위치를 모르는 곳은 목록에만 있어요: A');
});

test('fitRegion: 모든 핀이 가리지 않는 영역에 들어오고 그 가운데에 온다', () => {
  const pts = coursePins(COURSE).map((p) => p.coordinate);
  const r = fitRegion(pts, VIEW, PAD);
  assert.ok(r);
  const s = pts.map((p) => toScreen(p, r, VIEW));
  for (const p of s) {
    assert.ok(p.x >= PAD.left - 0.5 && p.x <= VIEW.width - PAD.right + 0.5, `x ${p.x}`);
    assert.ok(p.y >= PAD.top - 0.5 && p.y <= VIEW.height - PAD.bottom + 0.5, `y ${p.y}`);
  }
  const midY = (Math.min(...s.map((p) => p.y)) + Math.max(...s.map((p) => p.y))) / 2;
  assert.ok(Math.abs(midY - (PAD.top + VIEW.height - PAD.bottom) / 2) < 1);
  // 화면 비율과 영역 비율이 맞는다 (MapKit 이 다시 맞추지 않게)
  const heightM = r.latitudeDelta * 111_195;
  const widthM = r.longitudeDelta * 111_195 * Math.cos((r.latitude * Math.PI) / 180);
  assert.ok(Math.abs(heightM / widthM - VIEW.height / VIEW.width) < 0.01);
});

test('fitRegion: 점 하나·같은 점은 최소 폭, 점이나 화면이 없으면 null', () => {
  const p = { latitude: 37.5, longitude: 127 };
  const r = fitRegion([p, p], VIEW, { top: 0, right: 0, bottom: 0, left: 0 });
  assert.ok(r && r.longitudeDelta > 0);
  const widthM = r.longitudeDelta * 111_320 * Math.cos((37.5 * Math.PI) / 180);
  assert.ok(Math.abs(widthM - 200) < 2, `${widthM}`);
  assert.equal(fitRegion([], VIEW, PAD), null);
  assert.equal(fitRegion([p], { width: 0, height: 0 }, PAD), null);
});

test('fitRegion: 가리는 영역이 화면보다 커도 유한한 영역', () => {
  const r = fitRegion(coursePins(COURSE).map((p) => p.coordinate), VIEW, { ...PAD, bottom: 900 });
  assert.ok(r && Object.values(r).every(Number.isFinite) && r.latitudeDelta > 0);
});

test('focusRegion: 고른 장소가 가리지 않는 영역의 가운데', () => {
  const c = coursePins(COURSE)[2].coordinate;
  const r = focusRegion(c, VIEW, PAD);
  assert.ok(r);
  const s = toScreen(c, r, VIEW);
  assert.ok(Math.abs(s.x - 200) < 0.5 && Math.abs(s.y - (60 + 380) / 2) < 0.5);
});

test('pinsCrowded: 가까운 핀이 있으면 true', () => {
  const pts = coursePins(COURSE).map((p) => p.coordinate);
  assert.equal(pinsCrowded(pts, fitRegion(pts, VIEW, PAD), VIEW), false);
  const close = [...pts, { latitude: 37.5444, longitude: 127.0375 }];
  assert.equal(pinsCrowded(close, fitRegion(close, VIEW, PAD), VIEW), true);
  assert.equal(pinsCrowded(pts, null, VIEW), false);
});

test('curveBetween: 양 끝은 그대로, 가운데는 진행 방향 왼쪽으로 휜다', () => {
  const a = { latitude: 37.5, longitude: 127 };
  const b = { latitude: 37.5, longitude: 127.02 };
  const go = curveBetween(a, b);
  assert.equal(go.length, 17);
  assert.deepEqual(go[0], a);
  assert.deepEqual(go[16], b);
  assert.ok(go[8].latitude > 37.5); // 동쪽으로 가면 왼쪽은 북쪽
  assert.ok(curveBetween(b, a)[8].latitude < 37.5); // 되돌아오는 선은 반대편
  assert.ok(curveBetween(a, a).every((p) => Math.abs(p.latitude - 37.5) < 1e-9));
});

test('courseLegs: 서버 거리를 쓰고 좌표 없는 칸은 건너뛴다', () => {
  const legs = courseLegs(COURSE);
  assert.deepEqual(legs.map((l) => [l.from, l.to, l.distanceM]), [[0, 1, 388], [1, 2, 1243], [2, 3, 456]]);
  assert.ok(Math.abs(legs[1].bearingDeg - 90) < 5);
  assert.ok(Math.abs(legs[2].bearingDeg - 180) < 5);
  const skipped = courseLegs([COURSE[0], stop({ lat: null }), COURSE[2]]);
  assert.equal(skipped.length, 1);
  assert.deepEqual([skipped[0].from, skipped[0].to], [0, 2]);
  assert.ok(Math.abs(skipped[0].distanceM - 1631) < 5); // 서버 거리(1243)는 다른 구간 값이라 쓰지 않는다
  assert.deepEqual(courseLegs([COURSE[0]]), []);
});

test('legArrowVisible: 화면에서 짧은 구간은 화살표를 숨긴다', () => {
  const pts = coursePins(COURSE).map((p) => p.coordinate);
  const r = fitRegion(pts, VIEW, PAD);
  const legs = courseLegs(COURSE);
  assert.equal(legArrowVisible(legs[1], r, VIEW), true);
  assert.equal(legArrowVisible(legs[1], null, VIEW), false);
  const wide = { ...r!, latitudeDelta: r!.latitudeDelta * 20, longitudeDelta: r!.longitudeDelta * 20 };
  assert.equal(legArrowVisible(legs[1], wide, VIEW), false);
});

test('haversineMeters', () => {
  assert.ok(Math.abs(haversineMeters({ latitude: 37.5, longitude: 127 }, { latitude: 37.51, longitude: 127 }) - 1112) < 2);
});

test('walkMinutes·formatMinutes', () => {
  assert.equal(walkMinutes(520), 10);
  assert.equal(walkMinutes(0), 1);
  for (const v of [null, undefined, -1, NaN]) assert.equal(walkMinutes(v), null);
  assert.deepEqual([8, 60, 75].map(formatMinutes), ['8분', '1시간', '1시간 15분']);
});

test('legLabel: 걷기는 시간, 먼 대중교통·자동차는 이동수단', () => {
  assert.equal(legLabel(520, 'walk'), '520m · 걸어서 약 10분');
  assert.equal(legLabel(520, 'car'), '520m · 걸어서 약 10분');
  assert.equal(legLabel(3200, 'transit'), '3.2km · 대중교통 이동');
  assert.equal(legLabel(3200, 'car'), '3.2km · 자동차 이동');
  assert.equal(legLabel(4000, 'walk'), '4km · 걸어서 약 1시간 14분');
  assert.equal(legLabel(null, 'walk'), null);
  assert.equal(legAccessibilityLabel(520, 'walk'), '앞 장소에서 직선 거리 520미터, 걸어서 약 10분');
  assert.equal(legAccessibilityLabel(null, 'walk'), null);
  assert.equal(legTransport(520, 'transit'), 'walk');
  assert.equal(legTransport(3200, 'transit'), 'transit');
});

test('courseTotalLabel: 전부 걷는 구간일 때만 시간을 더한다', () => {
  assert.equal(courseTotalLabel([null, 388, 1243, 456], 'walk'), '총 2.1km · 걸어서 약 38분');
  assert.equal(courseTotalLabel([null, 388, 3200], 'transit'), '총 3.6km');
  assert.equal(courseTotalLabel([null], 'walk'), null);
  assert.equal(courseTotalLabel([], 'walk'), null);
});

test('걷는 시간 상한과 같은 곳', () => {
  assert.equal(legLabel(6400, 'walk'), '6.4km · 걸어서 약 1시간 59분');
  assert.equal(legLabel(7000, 'walk'), '7km');
  assert.equal(legAccessibilityLabel(7000, 'walk'), '앞 장소에서 직선 거리 7킬로미터');
  assert.equal(legLabel(0, 'walk'), '같은 곳');
  assert.equal(legLabel(0.4, 'car'), '같은 곳');
  assert.equal(legAccessibilityLabel(0, 'walk'), '앞 장소와 같은 곳');
  assert.equal(courseTotalLabel([null, 388, 7000], 'walk'), '총 7.4km');
  assert.equal(courseTotalLabel([null, 0, 520], 'walk'), '총 520m · 걸어서 약 10분');
  assert.equal(courseTotalLabel([null, 0], 'walk'), '모두 같은 곳');
});

test('previewNotice: 지도가 없으면 선 이야기를 뺀다', () => {
  assert.match(previewNotice(2, true)!, /^선은/);
  assert.equal(previewNotice(2, false), '거리는 직선 거리, 시간은 어림값이에요.');
  assert.equal(previewNotice(1, true), null);
});

test('pinSpread: 같은 자리 핀만 가운데 기준으로 벌린다', () => {
  const same = { lat: 37.5444, lng: 127.0374 };
  const pins = coursePins([stop(same), COURSE[1], stop(same), stop({ ...same, lat: 37.54441 })]);
  assert.deepEqual([...pinSpread(pins)], [[0, -1], [2, 0], [3, 1]]);
  assert.deepEqual([...pinSpread(coursePins([stop(same), stop(same)]))], [[0, -0.5], [1, 0.5]]);
  assert.equal(pinSpread(coursePins(COURSE)).size, 0);
});

test('dragOffset: 잡은 위치에서 움직이고 범위 안에 둔다', () => {
  const h = { peek: 120, half: 350, full: 676 };
  assert.equal(dragOffset(200, 0, h), 200); // 스프링 도중에 잡아도 그대로
  assert.equal(dragOffset(200, -50, h), 150);
  assert.equal(dragOffset(200, -900, h), 0);
  assert.equal(dragOffset(200, 900, h), 556);
});

test('kakaoRouteUrl: 이동수단·순서·이름 정리', () => {
  const two = COURSE.slice(0, 2);
  assert.equal(
    kakaoRouteUrl(two, 'walk'),
    `https://map.kakao.com/link/by/walk/${encodeURIComponent('온고지신')},37.5444,127.0374/${encodeURIComponent('서울숲')},37.5443,127.0418`,
  );
  assert.ok(kakaoRouteUrl(two, 'transit')?.includes('/by/traffic/'));
  assert.equal(kakaoRouteUrl(COURSE, 'transit'), null); // 대중교통은 경유지 불가
  assert.equal(kakaoRouteUrl(COURSE, 'car')?.split('/').length, 10);
  assert.equal(kakaoRouteUrl([COURSE[0]], 'walk'), null);
  const odd = kakaoRouteUrl([stop({ place_name: 'A,B/C' }), stop({ place_name: '\uD83D' }), ...two], 'walk');
  assert.ok(odd?.includes('/A%20B%20C,37.5444'));
  assert.ok(odd?.includes(`/${encodeURIComponent('2번')},`));
});

test('sheetHeights: 작은 화면에서도 peek ≤ half ≤ full', () => {
  const opts = { peek: 120, topGap: 24, halfRatio: 0.5 };
  assert.deepEqual(sheetHeights(700, opts), { peek: 120, half: 350, full: 676 });
  const tiny = sheetHeights(130, opts);
  assert.ok(tiny.peek <= tiny.half && tiny.half <= tiny.full);
  assert.deepEqual(sheetHeights(0, opts), { peek: 0, half: 0, full: 0 });
});

test('settleSnap: 가까운 단계, 빠르게 밀면 그 방향 다음 단계', () => {
  const h = { peek: 120, half: 350, full: 676 };
  assert.equal(settleSnap(330, 0, h, 'half'), 'half');
  assert.equal(settleSnap(600, 0, h, 'half'), 'full');
  assert.equal(settleSnap(150, 0.1, h, 'half'), 'peek');
  assert.equal(settleSnap(360, -1, h, 'half'), 'full');
  assert.equal(settleSnap(340, 1, h, 'half'), 'peek');
  assert.equal(settleSnap(690, -1, h, 'full'), 'full');
  assert.equal(settleSnap(100, 1, h, 'peek'), 'peek');
});

test('stepSnap: 끝에서 멈춘다', () => {
  assert.equal(stepSnap('peek', 1), 'half');
  assert.equal(stepSnap('full', 1), 'full');
  assert.equal(stepSnap('peek', -1), 'peek');
});
