import { test } from "node:test";
import assert from "node:assert/strict";
import { attachLocation, nameMatchScore, taggedAddress } from "../places.ts";
import type { PlaceResult, TaggedLocation } from "../types.ts";

const P = (place_name: string, address: string | null = null): PlaceResult => ({
  place_name,
  address,
  category: null,
  recommended_menu: [],
  mood: null,
});
const LOC: TaggedLocation = { name: "해운대 암소갈비집", address: "부산 해운대구 중동2로10번길 32-10", city: "Busan", lat: 35.163, lng: 129.163 };

test("nameMatchScore: 동일 2 / 포함 1 / 한 글자 포함·불일치 0", () => {
  assert.equal(nameMatchScore("해운대 암소갈비집", "해운대암소갈비집"), 2);
  assert.equal(nameMatchScore("암소갈비집", "해운대 암소갈비집"), 1);
  assert.equal(nameMatchScore("Cafe Onion", "cafe onion 성수"), 1);
  assert.equal(nameMatchScore("집", "해운대 암소갈비집"), 0);
  assert.equal(nameMatchScore("기장 카페", "해운대 암소갈비집"), 0);
  assert.equal(nameMatchScore("!!", "??"), 0);
  // 장소명이 태그를 포함하는 방향(동네·도시 태그)은 불일치
  assert.equal(nameMatchScore("성수동 감자탕", "성수동"), 0);
  assert.equal(nameMatchScore("서울숲 카페", "서울"), 0);
});

test("attachLocation: 위치 태그 없음 → 모든 장소 lat/lng null, 나머지 그대로", () => {
  const out = attachLocation([P("A", "부산")], null);
  assert.deepEqual(out, [{ ...P("A", "부산"), lat: null, lng: null }]);
});

test("attachLocation: 이름 맞는 장소 하나에만 태그 주소·좌표", () => {
  const out = attachLocation([P("기장 카페", "부산 기장"), P("해운대 암소갈비집", "부산 해운대"), P("암소갈비집")], LOC);
  assert.deepEqual(out.map((p) => [p.address, p.lat, p.lng]), [
    ["부산 기장", null, null],
    ["부산 해운대구 중동2로10번길 32-10", 35.163, 129.163],
    [null, null, null], // 포함 관계(1점)보다 동일(2점)이 우선
  ]);
});

test("attachLocation: 이름이 안 맞으면 장소가 하나여도 붙이지 않음", () => {
  const out = attachLocation([P("기장 카페", "부산 기장")], LOC);
  assert.deepEqual(out[0], { ...P("기장 카페", "부산 기장"), lat: null, lng: null });
});

test("attachLocation: 태그에 address 없으면 city는 캡션 주소가 없을 때만, 좌표 없으면 null 유지", () => {
  const cityOnly: TaggedLocation = { name: "A가게", address: null, city: "Busan", lat: null, lng: null };
  assert.deepEqual(attachLocation([P("A가게", "부산 기장")], cityOnly)[0], { ...P("A가게", "부산 기장"), lat: null, lng: null });
  assert.equal(attachLocation([P("A가게")], cityOnly)[0].address, "Busan");
  assert.equal(taggedAddress(cityOnly), "Busan");
  assert.equal(taggedAddress({ ...cityOnly, city: null }), null);
});

test("attachLocation: 원본 배열을 바꾸지 않음", () => {
  const input = [P("해운대 암소갈비집")];
  attachLocation(input, LOC);
  assert.equal(input[0].address, null);
  assert.equal("lat" in input[0], false);
});
