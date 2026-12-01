import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCollectionCards,
  categoryCollections,
  normalizePlaceName,
  refKey,
  regionCollections,
  repeatCountByRef,
  repeatedPlaces,
  shortRegionLabels,
  visitCollections,
} from '../collections.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';

const place = (name: string | null, address: string | null, category: string | null = null): SavedPlace => ({
  id: null,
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

const post = (id: string, places: SavedPlace[]): SavedPost => ({
  id,
  platform: 'youtube',
  sourceUrl: null,
  caption: '',
  thumbnailPath: null,
  thumbnailUrl: null,
  createdAt: null,
  places,
});

test('normalizePlaceName: 공백·특수문자 제거, 소문자', () => {
  assert.equal(normalizePlaceName(' Blue Bottle 성수-점! '), 'bluebottle성수점');
  assert.equal(normalizePlaceName('카페 어니언(안국)'), '카페어니언안국');
  assert.equal(normalizePlaceName(null), '');
  assert.equal(normalizePlaceName('···'), '');
});

test('repeatedPlaces: 서로 다른 게시물의 같은 장소를 모은다 (이름 정규화)', () => {
  const posts = [
    post('p1', [place('Blue Bottle 성수', '서울 성동구 아차산로 7', '카페')]),
    post('p2', [place('blue-bottle  성수', '서울특별시 성동구 아차산로 7', '카페')]),
    post('p3', [place('BLUE BOTTLE 성수', '서울 성동구', '카페'), place('다른 곳', '서울 마포구 1')]),
  ];
  const groups = repeatedPlaces(posts);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 3);
  assert.deepEqual(groups[0].postIds, ['p1', 'p2', 'p3']);
  assert.equal(groups[0].name, 'Blue Bottle 성수'); // 가장 최근(목록 첫) 게시물 표기
  assert.equal(groups[0].region, '서울 성동구');
});

test('repeatedPlaces: 한 게시물뿐이면 빠진다, 같은 게시물 안 중복은 1로 센다', () => {
  const posts = [
    post('p1', [place('카페 A', '서울 송파구 1'), place('카페 A', '서울 송파구 1')]),
    post('p2', [place('카페 A', '서울 송파구 2')]),
    post('p3', [place('혼자', '서울 송파구 3'), place('혼자', '서울 송파구 3')]),
  ];
  const groups = repeatedPlaces(posts);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 2);
  assert.deepEqual(groups[0].postIds, ['p1', 'p2']);
  assert.equal(groups[0].refs.length, 3);
});

test('repeatedPlaces: 이름만 같고 지역이 다르면 다른 장소', () => {
  const posts = [
    post('p1', [place('스타벅스', '서울 강남구 1')]),
    post('p2', [place('스타벅스', '부산 해운대구 2')]),
  ];
  assert.deepEqual(repeatedPlaces(posts), []);
});

test('repeatedPlaces: 주소가 없으면 이름으로 묶는다 (같은 이름의 지역이 한 곳일 때)', () => {
  const posts = [
    post('p1', [place('어니언', null)]),
    post('p2', [place('어니언', '서울 성동구 1')]),
    post('p3', [place('노티드', null)]),
    post('p4', [place('노티드', '해외 주소')]),
  ];
  const groups = repeatedPlaces(posts);
  assert.equal(groups.length, 2);
  const onion = groups.find((g) => g.name === '어니언');
  assert.equal(onion?.region, '서울 성동구');
  assert.equal(onion?.count, 2);
  const knotted = groups.find((g) => g.name === '노티드');
  assert.equal(knotted?.region, null);
});

test('repeatedPlaces: 지역 모르는 항목은 같은 이름의 지역이 여럿이면 어느 쪽에도 붙이지 않는다', () => {
  const posts = [
    post('p1', [place('스타벅스', '서울 강남구 1')]),
    post('p2', [place('스타벅스', '부산 해운대구 2')]),
    post('p3', [place('스타벅스', null)]),
  ];
  assert.deepEqual(repeatedPlaces(posts), []);
});

test('repeatedPlaces: 이름 없는 장소는 무시, 게시물 수 많은 순', () => {
  const posts = [
    post('p1', [place('', '서울 성동구 1'), place('A', '서울 성동구 1'), place('B', '서울 마포구 1')]),
    post('p2', [place('', '서울 성동구 1'), place('B', '서울 마포구 1')]),
    post('p3', [place('B', '서울 마포구 2'), place('A', '서울 성동구 2')]),
  ];
  const groups = repeatedPlaces(posts);
  assert.deepEqual(
    groups.map((g) => [g.name, g.count]),
    [
      ['B', 3],
      ['A', 2],
    ],
  );
});

test('repeatCountByRef: 게시물 안 위치 → 게시물 수', () => {
  const posts = [
    post('p1', [place('X', null), place('A', '서울 성동구 1')]),
    post('p2', [place('A', '서울 성동구 1')]),
  ];
  const map = repeatCountByRef(repeatedPlaces(posts));
  assert.equal(map.get(refKey('p1', 1)), 2);
  assert.equal(map.get(refKey('p2', 0)), 2);
  assert.equal(map.get(refKey('p1', 0)), undefined);
});

test('regionCollections: 장소 2곳 이상인 동네만, 많은 순, 주소 없음은 제외, 같은 장소는 1곳', () => {
  const posts = [
    post('p1', [place('A', '서울특별시 성동구 1'), place('B', '서울 성동구 2'), place('C', '서울 마포구 3')]),
    post('p2', [place('A', '서울 성동구 1'), place('D', '서울 성동구 4'), place('E', null), place('F', null)]),
    post('p3', [place('G', '부산 해운대구 1'), place('H', '부산광역시 해운대구 2')]),
  ];
  assert.deepEqual(regionCollections(posts), [
    { value: '서울 성동구', placeCount: 3 },
    { value: '부산 해운대구', placeCount: 2 },
  ]);
});

test('regionCollections: 이름 없는 장소는 항목마다 따로 센다', () => {
  const posts = [post('p1', [place('', '서울 성동구 1'), place('', '서울 성동구 2')])];
  assert.deepEqual(regionCollections(posts), [{ value: '서울 성동구', placeCount: 2 }]);
});

test('categoryCollections: 2곳 이상, 공백 정리, 같은 장소는 1곳', () => {
  const posts = [
    post('p1', [place('A', '서울 성동구 1', '카페'), place('B', null, ' 카페 '), place('C', null, '한식')]),
    post('p2', [place('A', '서울 성동구 1', '카페'), place('D', null, null)]),
  ];
  assert.deepEqual(categoryCollections(posts), [{ value: '카페', placeCount: 2 }]);
});

test('shortRegionLabels: 구 이름만, 겹치면 전체', () => {
  const m = shortRegionLabels(['서울 성동구', '서울 중구', '부산 중구', '세종']);
  assert.equal(m.get('서울 성동구'), '성동구');
  assert.equal(m.get('서울 중구'), '서울 중구');
  assert.equal(m.get('부산 중구'), '부산 중구');
  assert.equal(m.get('세종'), '세종');
});

test('buildCollectionCards: 여러 번 본 곳 → 동네 → 카테고리 → 상태 순, 장소가 없으면 빈 배열', () => {
  assert.deepEqual(buildCollectionCards([]), []);
  assert.deepEqual(buildCollectionCards([post('p1', [])]), []);
  assert.deepEqual(
    buildCollectionCards([post('p1', [place('A', '서울 성동구 1', '카페')])]).map((c) => c.kind),
    ['visit'],
  );

  const posts = [
    post('p1', [place('A', '서울 성동구 1', '카페'), place('B', '서울 성동구 2', '카페')]),
    post('p2', [place('A', '서울 성동구 1', '카페')]),
  ];
  const cards = buildCollectionCards(posts);
  assert.deepEqual(
    cards.map((c) => [c.kind, c.title, c.subtitle]),
    [
      ['repeat', 'A', '영상 2개에서 본 곳'],
      ['region', '성동구 · 2곳', '이 동네에 저장해 둔 곳'],
      ['category', '카페 · 2곳', '같은 종류로 모아 둔 곳'],
      ['visit', '아직 안 간 곳 · 2곳', '가 보고 싶어 모아 둔 곳'],
    ],
  );
  const region = cards[1];
  assert.equal(region.kind === 'region' && region.region, '서울 성동구');
  assert.match(region.a11yLabel, /서울 성동구/);
});

test('buildCollectionCards: 종류별 개수 제한', () => {
  const posts = [
    post('p1', ['A', 'B', 'C', 'D'].map((n) => place(n, '서울 성동구 1'))),
    post('p2', ['A', 'B', 'C', 'D'].map((n) => place(n, '서울 성동구 1'))),
  ];
  const cards = buildCollectionCards(posts, { repeat: 2, region: 1, category: 1 });
  assert.equal(cards.filter((c) => c.kind === 'repeat').length, 2);
});

const visitedPlace = (name: string, address: string | null, visitedAt = '2026-12-01T10:00:00Z'): SavedPlace => ({
  ...place(name, address),
  visitedAt,
});

test('visitCollections: 아직 안 간 곳 → 가 본 곳, 0곳인 묶음은 뺀다', () => {
  assert.deepEqual(visitCollections([]), []);
  assert.deepEqual(visitCollections([post('p1', [place('A', '서울 성동구 1')])]), [{ status: 'unvisited', placeCount: 1 }]);
  assert.deepEqual(visitCollections([post('p1', [visitedPlace('A', '서울 성동구 1')])]), [{ status: 'visited', placeCount: 1 }]);
  assert.deepEqual(
    visitCollections([
      post('p1', [visitedPlace('A', '서울 성동구 1'), place('B', '서울 성동구 2'), place(null, null)]),
      post('p2', [place('C', '부산 해운대구 1')]),
    ]),
    [
      { status: 'unvisited', placeCount: 3 },
      { status: 'visited', placeCount: 1 },
    ],
  );
});

test('visitCollections: 같은 장소는 한 곳으로 세고, 한 번이라도 다녀왔으면 가 본 곳', () => {
  const posts = [
    post('p1', [visitedPlace('Blue Bottle', '서울 성동구 1')]),
    post('p2', [place('blue bottle', '서울특별시 성동구 1')]),
    post('p3', [place('Blue Bottle', '부산 해운대구 1')]),
  ];
  assert.deepEqual(visitCollections(posts), [
    { status: 'unvisited', placeCount: 1 },
    { status: 'visited', placeCount: 1 },
  ]);
});

test('visitCollections: 빈 문자열 visitedAt 은 안 간 곳', () => {
  assert.deepEqual(visitCollections([post('p1', [visitedPlace('A', null, '')])]), [{ status: 'unvisited', placeCount: 1 }]);
});

test('buildCollectionCards: 상태 카드는 필터 값과 접근성 라벨을 가진다', () => {
  const cards = buildCollectionCards([post('p1', [visitedPlace('A', '서울 성동구 1'), place('B', null)])]);
  const visits = cards.filter((c) => c.kind === 'visit');
  assert.deepEqual(
    visits.map((c) => [c.key, c.title, c.kind === 'visit' && c.status]),
    [
      ['visit:unvisited', '아직 안 간 곳 · 1곳', 'unvisited'],
      ['visit:visited', '가 본 곳 · 1곳', 'visited'],
    ],
  );
  assert.equal(visits[0].a11yLabel, '아직 안 간 곳 1곳. 아직 안 간 곳만 보기');
});
