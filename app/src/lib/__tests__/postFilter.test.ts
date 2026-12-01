import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryOptions, filterPosts, isFiltering, isVisited, regionOf, regionOptions, visitOptions } from '../postFilter.ts';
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

test('filterPosts: 조건이 없으면 전부 (순서 유지)', () => {
  assert.deepEqual(filterPosts(posts, {}).map((p) => p.id), ['p1', 'p2', 'p3', 'p4']);
  assert.deepEqual(filterPosts(posts, { query: '   ' }).map((p) => p.id), ['p1', 'p2', 'p3', 'p4']);
});

test('filterPosts: 검색어는 장소 이름·주소·캡션 (공백·대소문자 무시)', () => {
  assert.deepEqual(filterPosts(posts, { query: '횟집' }).map((p) => p.id), ['p2']);
  assert.deepEqual(filterPosts(posts, { query: '테헤란로' }).map((p) => p.id), ['p1']);
  assert.deepEqual(filterPosts(posts, { query: '못 찾은' }).map((p) => p.id), ['p3']);
  assert.deepEqual(filterPosts(posts, { query: 'blue bottle' }).map((p) => p.id), ['p4']);
  assert.deepEqual(filterPosts(posts, { query: '송리단길카페' }).map((p) => p.id), ['p1']);
  assert.deepEqual(filterPosts(posts, { query: '없는말' }), []);
});

test('filterPosts: 카테고리·지역 칩 (장소 0곳 게시물은 빠짐)', () => {
  assert.deepEqual(filterPosts(posts, { category: '카페' }).map((p) => p.id), ['p1', 'p4']);
  assert.deepEqual(filterPosts(posts, { region: '서울 송파구' }).map((p) => p.id), ['p1', 'p4']);
  assert.deepEqual(filterPosts(posts, { region: '서울 강남구' }).map((p) => p.id), ['p1']);
});

test('filterPosts: 카테고리와 지역은 한 장소가 함께 만족해야 함', () => {
  // p1 에는 강남구 한식과 송파구 카페가 있지만 "강남구 카페"는 없다
  assert.deepEqual(filterPosts(posts, { category: '카페', region: '서울 강남구' }), []);
  assert.deepEqual(filterPosts(posts, { category: '한식', region: '서울 강남구' }).map((p) => p.id), ['p1']);
});

test('filterPosts: 검색어와 칩을 함께', () => {
  assert.deepEqual(filterPosts(posts, { category: '카페', query: 'seoul' }).map((p) => p.id), ['p4']);
});

test('categoryOptions·regionOptions: 게시물 수 많은 순, 같은 게시물의 중복은 한 번', () => {
  const extra = [...posts, post('p5', '', [place('C', '서울 송파구 1', '카페'), place('D', '서울 송파구 2', '카페')])];
  assert.deepEqual(categoryOptions(extra), [
    { label: '카페', count: 3 },
    { label: '한식', count: 1 },
    { label: '회', count: 1 },
  ]);
  assert.deepEqual(regionOptions(extra), [
    { label: '서울 송파구', count: 3 },
    { label: '부산 해운대구', count: 1 },
    { label: '서울 강남구', count: 1 },
  ]);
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

test('filterPosts: 상태 — 조건에 맞는 장소가 하나라도 있으면 보인다, 장소 0곳은 빠진다', () => {
  assert.deepEqual(filterPosts(visitPosts, { visit: 'visited' }).map((p) => p.id), ['v1', 'v2']);
  assert.deepEqual(filterPosts(visitPosts, { visit: 'unvisited' }).map((p) => p.id), ['v1', 'v3']);
  assert.deepEqual(filterPosts(visitPosts, { visit: null }).map((p) => p.id), ['v1', 'v2', 'v3', 'v4']);
});

test('filterPosts: 상태도 카테고리·지역과 같은 장소 하나가 함께 만족해야 한다', () => {
  // v1 은 카페를 다녀왔고 한식은 안 갔다 → "아직 안 간 카페"에는 들지 않는다
  assert.deepEqual(filterPosts(visitPosts, { visit: 'unvisited', category: '카페' }).map((p) => p.id), ['v3']);
  assert.deepEqual(filterPosts(visitPosts, { visit: 'visited', category: '카페' }).map((p) => p.id), ['v1']);
  assert.deepEqual(filterPosts(visitPosts, { visit: 'visited', region: '서울 성동구' }).map((p) => p.id), ['v1']);
  assert.deepEqual(filterPosts(visitPosts, { visit: 'visited', region: '서울 송파구' }).map((p) => p.id), []);
  assert.deepEqual(
    filterPosts(visitPosts, { visit: 'unvisited', region: '서울 성동구', category: '한식' }).map((p) => p.id),
    ['v1'],
  );
});

test('filterPosts: 상태와 검색어는 따로 적용된다', () => {
  assert.deepEqual(filterPosts(visitPosts, { visit: 'visited', query: '부산' }).map((p) => p.id), ['v2']);
  assert.deepEqual(filterPosts(visitPosts, { visit: 'unvisited', query: '부산' }).map((p) => p.id), []);
});

test('visitOptions: 상태별 게시물 수, 장소가 없으면 빈 배열', () => {
  assert.deepEqual(
    visitOptions(visitPosts).map((o) => [o.value, o.label, o.count]),
    [
      ['unvisited', '아직 안 간 곳', 2],
      ['visited', '가 본 곳', 2],
    ],
  );
  assert.deepEqual(visitOptions([]), []);
  assert.deepEqual(visitOptions([post('x', '', [])]), []);
  assert.deepEqual(
    visitOptions([post('x', '', [place('A', null, null)])]).map((o) => o.count),
    [1, 0],
  );
});

test('isFiltering: 상태만 걸어도 필터 중', () => {
  assert.equal(isFiltering({ visit: 'visited' }), true);
  assert.equal(isFiltering({ visit: null }), false);
});
