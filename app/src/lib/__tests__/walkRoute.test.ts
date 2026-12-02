import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseLegs, type LatLng, type MapStop } from '../courseMap.ts';
import {
  applyRoutes,
  createRouteLoader,
  legRouteAccessibilityLabel,
  legText,
  NO_ROUTES,
  pathMiddle,
  routeNotice,
  routeRequests,
  ROUTE_CACHE_MAX,
  ROUTE_RETRY_MS,
  totalText,
  toWalkRoute,
  type RouteRequest,
  type WalkRoute,
} from '../walkRoute.ts';

const A: LatLng = { latitude: 37.5444, longitude: 127.0374 };
const B: LatLng = { latitude: 37.5446, longitude: 127.0559 };
const raw = (o: Record<string, unknown> = {}) => ({ distanceM: 2114, seconds: 1718, coordinates: [{ latitude: 37.5445, longitude: 127.038 }, { latitude: 37.545, longitude: 127.055 }], ...o });
const stop = (c: LatLng | null, leg: number | null = null): MapStop => ({ slot: 'lunch', source: 'saved', place_name: 'x', lat: c?.latitude ?? null, lng: c?.longitude ?? null, leg_distance_m: leg });
const route = (o: Partial<WalkRoute> = {}): WalkRoute => ({ distanceM: 2114, minutes: 29, coordinates: [A, B], ...o });
const req = (n = 0): RouteRequest => ({ to: 1, key: `k${n}`, from: A, dest: B });

test('routeRequests: 걷는 구간만, 바로 옆·좌표 없음·먼 자동차 구간은 뺀다', () => {
  assert.deepEqual(routeRequests([stop(A), stop(B)], 'walk').map((r) => r.to), [1]);
  assert.deepEqual(routeRequests([stop(A), stop(B)], 'car'), []); // 1.6km
  assert.equal(routeRequests([stop(A), stop({ ...A, latitude: 37.549 })], 'car').length, 1); // 약 500m
  assert.deepEqual(routeRequests([stop(A), stop({ ...A, latitude: 37.5445 })], 'walk'), []);
  assert.deepEqual(routeRequests([stop(A), stop(null), stop(B)], 'walk'), []);
  assert.deepEqual(routeRequests([stop(A)], 'walk'), []);
  assert.deepEqual(routeRequests([stop(A), stop({ ...A, latitude: 37.61 })], 'walk'), []); // 약 7.3km
});

test('toWalkRoute: 핀 좌표를 앞뒤에 이어 붙이고 분으로 바꾼다', () => {
  const r = toWalkRoute(raw(), A, B);
  assert.ok(r);
  assert.equal(r.minutes, 29);
  assert.deepEqual(r.coordinates[0], A);
  assert.deepEqual(r.coordinates.at(-1), B);
  assert.equal(r.coordinates.length, 4);
});

test('toWalkRoute: 모양이 다르거나 터무니없는 거리면 null', () => {
  for (const v of [
    null, 'x', {},
    raw({ distanceM: NaN }), raw({ distanceM: 0 }), raw({ seconds: -1 }), raw({ seconds: undefined }),
    raw({ coordinates: [] }), raw({ coordinates: [A, { latitude: 'x', longitude: 1 }] }), raw({ coordinates: [A, { latitude: 0, longitude: 0 }] }),
    raw({ distanceM: 100 }), raw({ distanceM: 90000 }),
  ]) assert.equal(toWalkRoute(v, A, B), null, JSON.stringify(v));
});

test('createRouteLoader: 같은 구간은 한 번만 부르고 한 번에 하나씩 부른다', async () => {
  let active = 0;
  let max = 0;
  let calls = 0;
  const l = createRouteLoader(async () => {
    calls++;
    max = Math.max(max, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return raw();
  });
  const [x, y, z] = await Promise.all([l.load(req(1)), l.load(req(2)), l.load(req(1))]);
  assert.ok(x && y && z);
  assert.equal(calls, 2);
  assert.equal(max, 1);
  assert.ok(l.peek('k1'));
  assert.equal(l.peek('k9'), null);
});

test('createRouteLoader: 실패하면 null 이고 잠시 뒤에만 다시 부른다', async () => {
  let t = 0;
  let calls = 0;
  let fail = true;
  const l = createRouteLoader(async () => {
    calls++;
    if (fail) throw new Error('throttled');
    return raw();
  }, () => t);
  assert.equal(await l.load(req()), null);
  assert.equal(await l.load(req()), null);
  assert.equal(calls, 1);
  t = ROUTE_RETRY_MS;
  fail = false;
  assert.ok(await l.load(req()));
  assert.equal(calls, 2);
});

test('createRouteLoader: 동기 예외·시간 초과에도 다음 구간을 부른다', async () => {
  const sync = createRouteLoader(() => {
    throw new Error('native');
  });
  assert.equal(await sync.load(req()), null);
  let first = true;
  const slow = createRouteLoader(() => (first ? ((first = false), new Promise(() => {})) : Promise.resolve(raw())), () => 0, 10);
  const [a, b] = await Promise.all([slow.load(req(1)), slow.load(req(2))]);
  assert.equal(a, null);
  assert.ok(b);
});

test('createRouteLoader: 화면을 나가면 부르지 않고 실패로 남기지 않는다', async () => {
  let calls = 0;
  const l = createRouteLoader(async () => (calls++, raw()));
  assert.equal(await l.load(req(), () => true), null);
  assert.equal(calls, 0);
  assert.ok(await l.load(req()));
});

test('createRouteLoader: 오래된 구간부터 비운다', async () => {
  const l = createRouteLoader(async () => raw());
  for (let i = 0; i <= ROUTE_CACHE_MAX; i++) await l.load(req(i));
  assert.equal(l.peek('k0'), null);
  assert.ok(l.peek('k1'));
});

test('pathMiddle: 길이의 가운데와 그곳의 방향', () => {
  const m = pathMiddle([{ latitude: 37, longitude: 127 }, { latitude: 37.001, longitude: 127 }, { latitude: 37.011, longitude: 127 }]);
  assert.ok(Math.abs(m.mid.latitude - 37.0055) < 1e-6);
  assert.equal(m.bearingDeg, 0);
  assert.deepEqual(pathMiddle([A, A]), { mid: A, bearingDeg: 0 });
});

test('applyRoutes: 경로를 받은 구간만 실선', () => {
  const legs = courseLegs([stop(A), stop(B, 1635), stop(A, 1635)]);
  const drawn = applyRoutes(legs, new Map([[1, route()]]));
  assert.deepEqual(drawn.map((l) => [l.real, l.distanceM]), [[true, 2114], [false, 1635]]);
  const skipped = applyRoutes(courseLegs([stop(A), stop(null), stop(B)]), new Map([[2, route()]]));
  assert.equal(skipped[0].real, false);
});

test('legText·낭독: 경로가 있으면 "약" 없이 실제 값', () => {
  const routes = new Map([[1, route()]]);
  assert.equal(legText(1, 1635, 'walk', routes), '2.1km · 걸어서 29분');
  assert.equal(legText(2, 520, 'walk', routes), '520m · 걸어서 약 10분');
  assert.equal(legText(2, null, 'walk', routes), null);
  assert.equal(legRouteAccessibilityLabel(1, routes), '앞 장소에서 2.1킬로미터, 걸어서 29분');
  assert.equal(legRouteAccessibilityLabel(2, routes), null);
  const far = new Map([[1, route({ distanceM: 9000, minutes: 121 })]]);
  assert.equal(legText(1, 6000, 'walk', far), '9km');
  assert.equal(legRouteAccessibilityLabel(1, far), '앞 장소에서 9킬로미터');
  assert.equal(totalText([null, 6000], 'walk', far), '총 9km');
});

test('totalText: 모든 구간을 받았을 때만 실제 값', () => {
  const r = new Map([[1, route()], [2, route({ distanceM: 400, minutes: 6 })]]);
  assert.equal(totalText([null, 1635, 300], 'walk', r), '총 2.5km · 걸어서 35분');
  assert.equal(totalText([null, 1635, 300], 'walk', new Map([[1, route()]])), '총 1.9km · 걸어서 약 36분');
  assert.equal(totalText([null], 'walk', NO_ROUTES), null);
});

test('routeNotice', () => {
  assert.equal(routeNotice(1, 0), null);
  assert.equal(routeNotice(3, 0, false), '거리는 직선 거리, 시간은 어림값이니 실제 길은 길찾기로 확인해 주세요.');
  assert.match(routeNotice(3, 0)!, /들르는 순서/);
  assert.match(routeNotice(3, 1)!, /실선은.*점선은/);
  assert.match(routeNotice(3, 2)!, /^실선은 Apple 지도의 도보 경로예요/);
});
