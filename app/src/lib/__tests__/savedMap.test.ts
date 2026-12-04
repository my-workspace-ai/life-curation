// 내 장소 지도의 묶음과 카메라 (savedMap.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fitRegion, toScreen } from '../courseMap.ts';
import { clusterSpots, mapSpots, nearScreen, revealRegion, unmappedLabel, zoomInto, type MapSpot } from '../savedMap.ts';

const V = { width: 390, height: 600 };
const PAD = { top: 60, right: 50, bottom: 60, left: 50 };
const spot = (key: string, latitude: number, longitude: number): MapSpot => ({ key, name: key, visited: false, coordinate: { latitude, longitude } });
const fit = (s: MapSpot[]) => fitRegion(s.map((x) => x.coordinate), V, PAD)!;

test('mapSpots: 좌표가 있는 곳만, 없는 곳 수를 알린다', () => {
  const hit = (key: string, lat: number | null) => ({ key, place: { place_name: key, lat, lng: 127, visitedAt: null } }) as never;
  assert.deepEqual(mapSpots([hit('a', 37), hit('b', null)]).map((s) => s.key), ['a']);
  assert.equal(unmappedLabel(2, 1), '지도 위치를 모르는 1곳은 목록에 있어요');
  assert.equal(unmappedLabel(2, 2), null);
});

test('clusterSpots: 겹치면 묶고 다가가면 풀린다. 잃는 장소가 없다', () => {
  const spots = [spot('성수', 37.544, 127.056), spot('연남', 37.5625, 126.925), spot('제주', 33.46, 126.31), spot('부산', 35.154, 129.119)];
  const wide = clusterSpots(spots, fit(spots), V);
  assert.deepEqual(wide.map((c) => c.spots.length), [2, 1, 1]);
  assert.equal(wide.reduce((n, c) => n + c.spots.length, 0), 4);
  const near = zoomInto(wide[0], fit(spots), V, PAD);
  assert.ok(near);
  assert.equal(clusterSpots(wide[0].spots, near, V).length, 2);
});

test('clusterSpots: 지도를 옮겨도 묶음이 같고, 그린 핀끼리는 겹치지 않는다', () => {
  const spots = Array.from({ length: 300 }, (_, i) => spot(`${i}`, 37.5 + (i % 20) * 0.003, 127 + Math.floor(i / 20) * 0.004));
  const region = fit(spots);
  const shape = (r: typeof region) => clusterSpots(spots, r, V).map((c) => `${c.key}:${c.spots.length}`);
  assert.deepEqual(shape(region), shape({ ...region, latitude: region.latitude + 0.01, longitude: region.longitude - 0.02 }));
  const at = clusterSpots(spots, region, V).map((c) => toScreen(c.coordinate, region, V));
  for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) assert.ok(Math.abs(at[i].x - at[j].x) > 80 || Math.abs(at[i].y - at[j].y) > 34);
});

test('zoomInto: 같은 자리에 겹친 곳은 다가가지 않는다', () => {
  const spots = [spot('a', 37.5, 127), spot('b', 37.5, 127)];
  const region = fit(spots);
  assert.equal(zoomInto(clusterSpots(spots, region, V)[0], region, V, PAD), null);
});

test('nearScreen: 화면에서 먼 묶음은 그리지 않는다', () => {
  const spots = [spot('a', 37.5, 127), spot('b', 33, 126)];
  const region = fit([spots[0]]);
  assert.deepEqual(nearScreen(clusterSpots(spots, region, V), region).map((c) => c.key), ['a']);
});

test('revealRegion: 카드에 가린 핀을 보이는 곳으로 옮긴다', () => {
  const region = fit([spot('a', 37.5, 127), spot('b', 37.51, 127.01)]);
  const low = { latitude: 37.5, longitude: 127 };
  const pad = { ...PAD, bottom: 260 };
  const moved = revealRegion(low, region, V, pad)!;
  const p = toScreen(low, moved, V);
  assert.ok(p.y > pad.top && p.y < V.height - pad.bottom && p.x > 0 && p.x < V.width);
  assert.equal(revealRegion(low, moved, V, pad), null);
});
