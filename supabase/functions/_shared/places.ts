// 추출된 장소(PlaceResult[]) → 응답 places(Place[]). 게시물 위치 태그가 있으면 이름이 맞는 장소 하나에 주소·좌표를 붙인다.
import { nameKey } from "./claude.ts";
import type { LocatedPlace, PlaceResult, TaggedLocation } from "./types.ts";

/** 이름이 "맞다"고 볼 최소 길이 (한 글자 포함 관계로 엉뚱한 장소에 붙지 않게) */
const MIN_CONTAIN_LEN = 2;

/**
 * 장소명(placeName)과 위치 태그 이름(tagName)의 일치 점수.
 * 2: 정규화 이름 동일 / 1: 태그 이름이 장소명을 포함 ("해운대 암소갈비집 본점" ⊇ "암소갈비집", 장소명 2자 이상) / 0: 불일치.
 * 반대 방향(장소명이 태그 이름을 포함: "성수동 감자탕" ⊇ 태그 "성수동")은 태그가 동네·도시 단위인 경우가 많아 불일치로 본다.
 */
export function nameMatchScore(placeName: string, tagName: string): number {
  const kp = nameKey(placeName);
  const kt = nameKey(tagName);
  if (!kp || !kt) return 0;
  if (kp === kt) return 2;
  return kp.length >= MIN_CONTAIN_LEN && kt.includes(kp) ? 1 : 0;
}

/** 위치 태그의 주소 문자열: address 우선, 없으면 city. 둘 다 없으면 null */
export function taggedAddress(loc: TaggedLocation): string | null {
  return loc.address ?? loc.city ?? null;
}

/**
 * 위치 태그와 이름이 가장 잘 맞는 장소(동점이면 먼저 나온 것) 하나에만 태그 주소·좌표를 적용한다.
 * 이름이 맞는 장소가 없으면 아무 장소에도 붙이지 않는다 (장소가 하나뿐이어도). 나머지 장소의 lat/lng은 null.
 */
export function attachLocation(places: PlaceResult[], location: TaggedLocation | null): LocatedPlace[] {
  const out: LocatedPlace[] = places.map((p) => ({ ...p, lat: null, lng: null }));
  if (!location) return out;

  let best = -1;
  let bestScore = 0;
  out.forEach((p, i) => {
    const score = p.place_name ? nameMatchScore(p.place_name, location.name) : 0;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  });
  if (best < 0) return out;

  const target = out[best];
  const addr = taggedAddress(location);
  // 태그 주소가 city뿐이고 캡션 주소가 있으면 캡션 쪽이 더 자세할 수 있어 유지
  if (location.address) target.address = location.address;
  else if (!target.address && addr) target.address = addr;
  if (location.lat !== null && location.lng !== null) {
    target.lat = location.lat;
    target.lng = location.lng;
  }
  return out;
}
