import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryOptions, emptyPostHits, filterPlaces, isFiltering, isVisited, regionOf, regionOptions, savedSpots, timingOptions, visitOptions, type PostFilter } from '../postFilter.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';

const place = (name: string, address: string | null, category: string | null): SavedPlace => ({
  id: `id-${name}`,
  origin: 'ai',
  updatedAt: null,
  place_name: name,
  address,
  category,
  recommended_menu: [],
  mood: null,
  lat: null,
  lng: null,
  naver_map_url: null,
  kakao_map_url: null,
});

const post = (id: string, caption: string, places: SavedPlace[]): SavedPost => ({
  id,
  platform: 'youtube',
  sourceUrl: null,
  caption,
  thumbnailPath: null,
  thumbnailUrl: null,
  createdAt: null,
  places,
});

const posts = [
  post('p1', '송리단길 카페 투어 #잠실', [
    place('카페 A', '서울특별시 송파구 백제고분로 1', '카페'),
    place('식당 B', '서울 강남구 테헤란로 2', '한식'),
  ]),
  post('p2', '부산 여행', [place('해운대 횟집', '부산광역시 해운대구 해운대로 3', '회')]),
  post('p3', '장소 못 찾은 영상', []),
  post('p4', 'Seoul cafe', [place('Blue Bottle', '서울 송파구 올림픽로 4', '카페')]),
];

test('regionOf: 시·도 약칭 + 시·군·구', () => {
  assert.equal(regionOf('서울특별시 송파구 백제고분로 1'), '서울 송파구');
  assert.equal(regionOf('서울 송파구'), '서울 송파구');
  assert.equal(regionOf('경기도 성남시 분당구 판교역로 1'), '경기 성남시');
  assert.equal(regionOf('제주특별자치도 제주시 애월읍'), '제주 제주시');
  assert.equal(regionOf('강원특별자치도 강릉시 해안로'), '강원 강릉시');
  assert.equal(regionOf('경상남도 함양군 함양읍'), '경남 함양군');
  assert.equal(regionOf('세종특별자치시 한누리대로 1'), '세종');
  assert.equal(regionOf('부산'), '부산');
});

test('regionOf: 시·도를 알 수 없으면 null', () => {
  assert.equal(regionOf(null), null);
  assert.equal(regionOf(''), null);
  assert.equal(regionOf('성수동'), null);
  assert.equal(regionOf('Tokyo Shibuya'), null);
});

const names = (list: SavedPost[], f: PostFilter, keep?: Set<string>) => filterPlaces(list, f, keep).map((h) => h.place.place_name);

test('filterPlaces: 조건이 없으면 모든 장소 (순서 유지)', () => {
  assert.deepEqual(names(posts, {}), ['카페 A', '식당 B', '해운대 횟집', 'Blue Bottle']);
  assert.deepEqual(names(posts, { query: '   ' }), ['카페 A', '식당 B', '해운대 횟집', 'Blue Bottle']);
});

test('filterPlaces: 검색어는 장소 이름·주소·캡션 (공백·대소문자 무시). 장소 없는 게시물은 따로', () => {
  assert.deepEqual(names(posts, { query: '횟집' }), ['해운대 횟집']);
  assert.deepEqual(names(posts, { query: '테헤란로' }), ['식당 B']);
  assert.deepEqual(names(posts, { query: 'blue bottle' }), ['Blue Bottle']);
  assert.deepEqual(names(posts, { query: '송리단길카페' }), ['카페 A', '식당 B']);
  assert.deepEqual(names(posts, { query: '없는말' }), []);
  assert.deepEqual(emptyPostHits(posts, { query: '못 찾은' }).map((p) => p.id), ['p3']);
  assert.deepEqual(emptyPostHits(posts, { query: '못 찾은', category: '카페' }), []);
  assert.deepEqual(emptyPostHits(posts, {}), []);
});

test('filterPlaces: 카페를 고르면 카페만. 같은 게시물의 다른 종류는 나오지 않는다', () => {
  assert.deepEqual(names(posts, { category: '카페' }), ['카페 A', 'Blue Bottle']);
  assert.deepEqual(names(posts, { region: '서울 송파구' }), ['카페 A', 'Blue Bottle']);
  assert.deepEqual(names(posts, { region: '서울 강남구' }), ['식당 B']);
  assert.deepEqual(names(posts, { category: '카페', region: '서울 강남구' }), []);
  assert.deepEqual(names(posts, { category: '카페', query: 'seoul' }), ['Blue Bottle']);
});

test('categoryOptions·regionOptions: 서로 다른 장소 수. 고른 목록의 줄 수와 같다', () => {
  const extra = [...posts, post('p5', '', [place('C', '서울 송파구 1', '카페'), place('카페 a', '서울 송파구 9', '카페')])];
  assert.deepEqual(categoryOptions(extra), [
    { label: '카페', count: 3 },
    { label: '한식', count: 1 },
    { label: '회', count: 1 },
  ]);
  for (const o of categoryOptions(extra)) assert.equal(filterPlaces(extra, { category: o.label }).length, o.count);
  for (const o of regionOptions(extra)) assert.equal(filterPlaces(extra, { region: o.label }).length, o.count);
  for (const o of visitOptions(extra)) assert.equal(filterPlaces(extra, { visit: o.value }).length, o.count);
});

test('savedSpots: 이름과 지역이 같으면 한 곳, 좌표가 멀면 다른 지점', () => {
  const at = (p: SavedPlace, lat: number | null, lng: number | null): SavedPlace => ({ ...p, lat, lng });
  const s = (lat: number | null, lng: number | null) => at(place('스타벅스', '서울 강남구 1', '카페'), lat, lng);
  assert.equal(savedSpots([post('a', '', [s(37.5, 127)]), post('b', '', [s(37.5001, 127)])]).length, 1);
  assert.equal(savedSpots([post('a', '', [s(37.5, 127)]), post('b', '', [s(37.51, 127)])]).length, 2);
  assert.equal(savedSpots([post('a', '', [s(37.5, 127)]), post('b', '', [s(null, null)])]).length, 1);
  assert.equal(filterPlaces([post('a', '', [s(37.5, 127)]), post('b', '', [s(37.5001, 127)])], {})[0].postCount, 2);
});

test('isFiltering', () => {
  assert.equal(isFiltering({}), false);
  assert.equal(isFiltering({ query: ' ' }), false);
  assert.equal(isFiltering({ category: '카페' }), true);
  assert.equal(isFiltering({ region: '서울 송파구' }), true);
  assert.equal(isFiltering({ query: 'a' }), true);
});

const visited = (p: SavedPlace, visitedAt = '2026-12-01T10:00:00Z'): SavedPlace => ({ ...p, visitedAt });

const visitPosts = [
  post('v1', '성수 카페 둘', [
    visited(place('카페 갔음', '서울 성동구 1', '카페')),
    place('식당 안감', '서울 성동구 2', '한식'),
  ]),
  post('v2', '부산', [visited(place('횟집 갔음', '부산 해운대구 1', '회'))]),
  post('v3', '송파', [place('카페 안감', '서울 송파구 1', '카페')]),
  post('v4', '장소 없음', []),
];

test('isVisited: visitedAt 이 있을 때만', () => {
  assert.equal(isVisited({ visitedAt: '2026-12-01T10:00:00Z' }), true);
  assert.equal(isVisited({ visitedAt: null }), false);
  assert.equal(isVisited({ visitedAt: '' }), false);
  assert.equal(isVisited({}), false);
});

test('filterPlaces: 방문은 장소 단위. 같은 장소는 한 번이라도 다녀왔으면 가 본 곳', () => {
  assert.deepEqual(names(visitPosts, { visit: 'visited' }), ['카페 갔음', '횟집 갔음']);
  assert.deepEqual(names(visitPosts, { visit: 'unvisited' }), ['식당 안감', '카페 안감']);
  assert.deepEqual(names(visitPosts, { visit: 'unvisited', category: '카페' }), ['카페 안감']);
  assert.deepEqual(names(visitPosts, { visit: 'visited', query: '부산' }), ['횟집 갔음']);
  const again = [...visitPosts, post('v5', '', [place('카페 갔음', '서울 성동구 1', '카페')])];
  assert.deepEqual(names(again, { visit: 'unvisited' }), ['식당 안감', '카페 안감']);
});

test('filterPlaces: 방금 누른 줄은 되돌릴 수 있게 남고, 수에는 넣지 않는다', () => {
  assert.deepEqual(names(visitPosts, { visit: 'unvisited' }, new Set(['id-카페 갔음'])), ['카페 갔음', '식당 안감', '카페 안감']);
  assert.deepEqual(names(visitPosts, { visit: 'unvisited', category: '한식' }, new Set(['id-카페 갔음'])), ['식당 안감']);
});

test('timingOptions: 다른 게시물에서 다녀온 같은 장소는 곧 잊힐 곳이 아니다', () => {
  const now = new Date('2026-12-04T03:00:00Z');
  const old = { ...post('o', '', [place('가', '서울 중구 1', null)]), createdAt: '2026-10-01T00:00:00Z' };
  const other = { ...post('n', '', [visited(place('가', '서울 중구 1', null))]), createdAt: '2026-11-30T00:00:00Z' };
  assert.equal(timingOptions([old], now)[0].count, 1);
  assert.deepEqual(timingOptions([other, old], now), []);
});

test('visitOptions: 상태별 장소 수, 장소가 없으면 빈 배열', () => {
  assert.deepEqual(visitOptions(visitPosts).map((o) => [o.value, o.label, o.count]), [
    ['unvisited', '아직 안 간 곳', 2],
    ['visited', '가 본 곳', 2],
  ]);
  assert.deepEqual(visitOptions([post('x', '', [])]), []);
  assert.deepEqual(visitOptions([post('x', '', [place('A', null, null)])]).map((o) => o.count), [1, 0]);
});

test('isFiltering: 상태만 걸어도 필터 중', () => {
  assert.equal(isFiltering({ visit: 'visited' }), true);
  assert.equal(isFiltering({ visit: null }), false);
});
