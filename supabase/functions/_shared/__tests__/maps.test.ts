import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMapLinks, mapQuery, regionOf, withMapLinks } from "../maps.ts";

const enc = encodeURIComponent;

test("regionOf: 주소 앞 두 덩어리, 장소명에 이미 있는 덩어리는 제외", () => {
  assert.equal(regionOf("부산 기장군 기장읍 연화리 123", "젠스시"), "부산 기장군");
  assert.equal(regionOf("부산 기장", "기장 카페"), "부산");
  assert.equal(regionOf("  서울  ", "A"), "서울");
  assert.equal(regionOf(null, "A"), "");
  assert.equal(regionOf("04779 서울 성동구", "A"), "서울 성동구");
  assert.equal(regionOf("Seongsu-dong, Seongdong-gu, Seoul", "A"), "Seongsu-dong Seongdong-gu");
});

test("mapQuery: 장소명 + 지역", () => {
  assert.equal(mapQuery(" 해운대 암소갈비집 ", "부산 해운대구 중동"), "해운대 암소갈비집 부산 해운대구");
  assert.equal(mapQuery("A", null), "A");
});

test("buildMapLinks: 좌표 없음 → 두 지도 모두 검색 URL (인코딩)", () => {
  assert.deepEqual(buildMapLinks("카페 & 바 #1", "부산 기장", null, null), {
    naver_map_url: `https://map.naver.com/p/search/${enc("카페 & 바 #1 부산 기장")}`,
    kakao_map_url: `https://map.kakao.com/link/search/${enc("카페 & 바 #1 부산 기장")}`,
  });
  // 좌표 하나만 있으면 없는 것으로
  assert.match(buildMapLinks("A", null, 35, null).kakao_map_url, /\/link\/search\//);
});

test("buildMapLinks: 좌표 있음 → 카카오 핀(이름,위도,경도), 네이버 검색 + 좌표 중심(경도,위도)", () => {
  const l = buildMapLinks("가게, 본점", "부산 해운대구", 35.16312345678, 129.1631);
  assert.equal(l.kakao_map_url, `https://map.kakao.com/link/map/${enc("가게 본점")},35.163123,129.1631`);
  assert.equal(l.naver_map_url, `https://map.naver.com/p/search/${enc("가게, 본점 부산 해운대구")}?c=129.1631,35.163123,17,0,0,0,dh`);
});

test("buildMapLinks: URL에 경로·쿼리 주입 불가 (/, ?, # 인코딩)", () => {
  const l = buildMapLinks("a/../b?x=1#y", null, null, null);
  for (const u of [l.naver_map_url, l.kakao_map_url]) {
    const parsed = new URL(u);
    assert.ok(["map.naver.com", "map.kakao.com"].includes(parsed.hostname));
    assert.equal(parsed.search, "");
    assert.equal(parsed.hash, "");
  }
});

test("withMapLinks: 각 장소에 두 링크 추가, 다른 필드 유지", () => {
  const out = withMapLinks([{ place_name: "A", address: null, category: "카페", recommended_menu: [], mood: null, lat: null, lng: null }]);
  assert.equal(out[0].category, "카페");
  assert.equal(out[0].naver_map_url, "https://map.naver.com/p/search/A");
  assert.equal(out[0].kakao_map_url, "https://map.kakao.com/link/search/A");
});
