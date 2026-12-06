import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captionTitle, PLACE_EXPANDED_LIMIT, placeSubtitle, postSummaryParts, previewPlaces } from '../placeList.ts';
import { filterPlaces } from '../postFilter.ts';
import type { SavedPlace, SavedPost } from '../myPosts.ts';

const place = (name: string, address: string | null, category: string | null, visitedAt: string | null = null): SavedPlace => ({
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
  visitedAt,
  visitNote: null,
});

test('captionTitle: 해시태그·멘션을 빼고 첫 줄을 제목으로', () => {
  assert.equal(captionTitle('성수동 하루 코스 #성수 #카페\n둘째 줄'), '성수동 하루 코스');
  assert.equal(captionTitle('#맛집 #서울\n\n@friend 을지로 노포 3곳'), '을지로 노포 3곳');
  assert.equal(captionTitle('  여러   칸   공백  '), '여러 칸 공백');
});

test('captionTitle: 글자가 남지 않으면 null', () => {
  assert.equal(captionTitle(''), null);
  assert.equal(captionTitle(null), null);
  assert.equal(captionTitle('#a #b\n✨✨\n@c'), null);
});

test('placeSubtitle: 카테고리 · 지역', () => {
  assert.equal(placeSubtitle(place('A', '서울특별시 성동구 아차산로 8', '카페')), '카페 · 서울 성동구');
});

test('placeSubtitle: 지역을 못 읽으면 주소 원문, 빈 값은 건너뜀', () => {
  assert.equal(placeSubtitle(place('A', '성수동 뒷골목', ' 카페 ')), '카페 · 성수동 뒷골목');
  assert.equal(placeSubtitle(place('A', null, '카페')), '카페');
  assert.equal(placeSubtitle(place('A', '부산 해운대구 1', null)), '부산 해운대구');
  assert.equal(placeSubtitle(place('A', '  ', '')), null);
});

test('postSummaryParts: 장소 수 · 대표 지역 · 다녀온 수', () => {
  const places = [
    place('A', '서울 성동구 1', '카페', '2026-12-01T00:00:00Z'),
    place('B', '서울 성동구 2', '카페'),
    place('C', '서울 중구 3', '한식'),
    place('D', null, null),
  ];
  assert.deepEqual(postSummaryParts({ places }), ['장소 4곳', '서울 성동구 외 1곳', '1곳 다녀옴']);
});

test('postSummaryParts: 지역 하나면 그대로, 못 읽으면 생략, 장소 없으면 안내', () => {
  assert.deepEqual(postSummaryParts({ places: [place('A', '제주특별자치도 제주시 애월읍 1', '카페')] }), ['장소 1곳', '제주 제주시']);
  assert.deepEqual(postSummaryParts({ places: [place('A', null, '카페')] }), ['장소 1곳']);
  assert.deepEqual(postSummaryParts({ places: [] }), ['찾은 장소 없음']);
});

test('postSummaryParts: 지역 수가 같으면 먼저 나온 지역', () => {
  const places = [place('A', '서울 중구 1', null), place('B', '서울 성동구 2', null)];
  assert.deepEqual(postSummaryParts({ places }), ['장소 2곳', '서울 중구 외 1곳']);
});

test('previewPlaces: 3곳 이하는 접지 않는다', () => {
  assert.deepEqual(previewPlaces(0, { expanded: false }), { indices: [], hidden: 0 });
  assert.deepEqual(previewPlaces(1, { expanded: false }), { indices: [0], hidden: 0 });
  assert.deepEqual(previewPlaces(3, { expanded: false }), { indices: [0, 1, 2], hidden: 0 });
});

test('previewPlaces: 4곳 이상은 앞 2곳만, 펼치면 전부', () => {
  assert.deepEqual(previewPlaces(8, { expanded: false }), { indices: [0, 1], hidden: 6 });
  assert.deepEqual(previewPlaces(4, { expanded: false }), { indices: [0, 1], hidden: 2 });
  assert.deepEqual(previewPlaces(8, { expanded: true }).hidden, 0);
  assert.equal(previewPlaces(8, { expanded: true }).indices.length, 8);
});

test('previewPlaces: 필터에 걸린 장소는 접혀 있어도 보인다 (순서는 원래대로)', () => {
  assert.deepEqual(previewPlaces(8, { expanded: false, matched: [6] }), { indices: [0, 6], hidden: 6 });
  assert.deepEqual(previewPlaces(8, { expanded: false, matched: [7, 5, 3] }), { indices: [3, 5, 7], hidden: 5 });
});

test('previewPlaces: 범위 밖·중복 순서는 무시', () => {
  assert.deepEqual(previewPlaces(5, { expanded: false, matched: [9, -1, 1.5, 4, 4] }), { indices: [0, 4], hidden: 3 });
});

test('previewPlaces: 숨길 장소가 1곳만 남으면 전부 보인다', () => {
  assert.deepEqual(previewPlaces(5, { expanded: false, matched: [1, 2, 3, 4] }), { indices: [0, 1, 2, 3, 4], hidden: 0 });
});

test('filterPlaces: 칩 조건은 한 장소가 함께, 검색어는 장소 이름·주소·캡션', () => {
  const post: SavedPost = {
    id: 'p', platform: 'youtube', sourceUrl: null, caption: '캡션에만 있는 말', thumbnailPath: null, thumbnailUrl: null, createdAt: null,
    places: [
      place('카페 A', '서울 성동구 1', '카페'),
      place('식당 B', '서울 성동구 2', '한식'),
      place('카페 C', '서울 중구 3', '카페', '2026-12-01T00:00:00Z'),
    ],
  };
  assert.deepEqual(filterPlaces([post], {}).map((h) => h.index), [0, 1, 2]);
  assert.deepEqual(filterPlaces([post], { category: '카페' }).map((h) => h.index), [0, 2]);
  assert.deepEqual(filterPlaces([post], { category: '카페', region: '서울 성동구' }).map((h) => h.index), [0]);
  assert.deepEqual(filterPlaces([post], { visit: 'visited' }).map((h) => h.index), [2]);
  assert.deepEqual(filterPlaces([post], { query: '식당' }).map((h) => h.index), [1]);
  assert.deepEqual(filterPlaces([post], { query: '중구' }).map((h) => h.index), [2]);
  assert.deepEqual(filterPlaces([post], { query: '캡션에만 있는 말' }).map((h) => h.index), [0, 1, 2]);
});

test('previewPlaces: 장소가 아주 많으면 펼쳐도 상한까지만 그린다 (네이버 지도 리스트)', () => {
  const big = previewPlaces(500, { expanded: true });
  assert.equal(big.indices.length, PLACE_EXPANDED_LIMIT);
  assert.equal(big.hidden, 500 - PLACE_EXPANDED_LIMIT);
  assert.deepEqual(big.indices.slice(0, 3), [0, 1, 2]);
  // 필터에 걸린 뒤쪽 장소는 펼쳐도 보인다
  assert.ok(previewPlaces(500, { expanded: true, matched: [420] }).indices.includes(420));
  // 상한 이하면 전부
  assert.deepEqual(previewPlaces(PLACE_EXPANDED_LIMIT, { expanded: true }).hidden, 0);
  // 접힌 상태는 그대로 앞 2곳
  assert.deepEqual(previewPlaces(500, { expanded: false }), { indices: [0, 1], hidden: 498 });
});
