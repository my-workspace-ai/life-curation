import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseLegs, courseMapVisible, coursePins, fitRegion, focusRegion, safeRegion, type LatLng, type MapRegion, type MapStop } from '../courseMap.ts';

const VIEW = { width: 400, height: 800 };
const PAD = { top: 60, right: 40, bottom: 420, left: 40 };
const at = (latitude: number, longitude: number): LatLng => ({ latitude, longitude });
const stop = (lat: number | null, lng: number | null): MapStop => ({ slot: 'lunch', source: 'saved', place_name: 'x', lat, lng, leg_distance_m: null });

/** MapKit 이 예외를 던지지 않는 영역 */
function assertValid(r: MapRegion | null, label: string) {
  assert.ok(r, label);
  assert.ok(Object.values(r).every(Number.isFinite), `${label} ${JSON.stringify(r)}`);
  assert.ok(r.latitudeDelta > 0 && r.latitudeDelta < 180, `${label} latitudeDelta ${r.latitudeDelta}`);
  assert.ok(r.longitudeDelta > 0 && r.longitudeDelta < 360, `${label} longitudeDelta ${r.longitudeDelta}`);
  assert.ok(Math.abs(r.latitude) + r.latitudeDelta / 2 <= 90 + 1e-9, `${label} 위도 범위`);
  assert.ok(Math.abs(r.longitude) + r.longitudeDelta / 2 <= 180 + 1e-9, `${label} 경도 범위`);
}

const WIDE: Array<[string, LatLng[]]> = [
  ['날짜변경선', [at(0.1, 179.9), at(0.1, -179.9)]],
  ['날짜변경선 바로 옆', [at(0, 180), at(0, 179.9999)]],
  ['북극', [at(90, 10), at(89.9, -170)]],
  ['남극', [at(-90, 0)]],
  ['극과 극', [at(85, -180), at(-85, 180)]],
  ['서울-호놀룰루', [at(37.5665, 126.978), at(21.3069, -157.8583)]],
];

test('fitRegion·focusRegion: 어떤 좌표든 MapKit 이 받는 영역', () => {
  for (const [label, pts] of WIDE) {
    for (const pad of [PAD, { ...PAD, bottom: 900 }, { top: 0, right: 0, bottom: 0, left: 0 }]) {
      assertValid(fitRegion(pts, VIEW, pad), label);
      for (const p of pts) assertValid(focusRegion(p, VIEW, pad), label);
    }
  }
});

test('fitRegion: 유한하지 않은 점은 빼고, 남는 점이나 화면 크기가 없으면 null', () => {
  assert.equal(fitRegion([at(NaN, 127)], VIEW, PAD), null);
  assert.equal(fitRegion([at(37, Infinity)], VIEW, PAD), null);
  assert.equal(focusRegion(at(NaN, NaN), VIEW, PAD), null);
  assert.equal(fitRegion([at(37, 127)], { width: NaN, height: 800 }, PAD), null);
  assert.equal(fitRegion([at(37, 127)], VIEW, { ...PAD, top: NaN }), null);
  assert.deepEqual(fitRegion([at(37, 127), at(NaN, 1)], VIEW, PAD), fitRegion([at(37, 127)], VIEW, PAD));
});

test('safeRegion: 자르고, 유한하지 않거나 폭이 없으면 null, 정상 영역은 그대로', () => {
  assertValid(safeRegion({ latitude: 95, longitude: 400, latitudeDelta: 500, longitudeDelta: 900 }), '넘침');
  assertValid(safeRegion({ latitude: -89, longitude: -179, latitudeDelta: 20, longitudeDelta: 20 }), '가장자리');
  for (const bad of [{ latitude: NaN }, { longitude: Infinity }, { latitudeDelta: NaN }, { longitudeDelta: 0 }, { latitudeDelta: -1 }]) {
    assert.equal(safeRegion({ latitude: 37, longitude: 127, latitudeDelta: 1, longitudeDelta: 1, ...bad }), null, JSON.stringify(bad));
  }
  const ok = { latitude: 37.5, longitude: 127, latitudeDelta: 0.02, longitudeDelta: 0.01 };
  assert.deepEqual(safeRegion(ok), ok);
});

test('courseMapVisible: 코스가 지나치게 넓거나 날짜변경선을 넘으면 목록만', () => {
  const seoul = stop(37.5665, 126.978);
  assert.equal(courseMapVisible('ios', [seoul, stop(35.1796, 129.0756)]), true); // 부산, 약 325km
  assert.equal(courseMapVisible('ios', [seoul]), true);
  assert.equal(courseMapVisible('android', [seoul]), false);
  assert.equal(courseMapVisible('ios', [stop(null, null)]), false);
  assert.equal(courseMapVisible('ios', [seoul, stop(21.3069, -157.8583)]), false);
  assert.equal(courseMapVisible('ios', [seoul, stop(35.6812, 139.7671)]), false); // 도쿄
  assert.equal(courseMapVisible('ios', [stop(0.1, 179.9), stop(0.1, -179.9)]), false);
  assert.equal(courseMapVisible('ios', [seoul, stop(NaN, 127)]), true); // 좌표가 잘못된 칸은 핀에서 빠진다
});

test('courseLegs: 날짜변경선 근처 곡선도 유효한 좌표', () => {
  for (const leg of courseLegs([stop(10, 179.99), stop(-10, 179.99), stop(10, 179.99)])) {
    for (const c of leg.coordinates) assert.ok(Math.abs(c.longitude) <= 180 && Math.abs(c.latitude) < 90);
  }
  assert.equal(coursePins([stop(0.1, 179.9)]).length, 1);
});
