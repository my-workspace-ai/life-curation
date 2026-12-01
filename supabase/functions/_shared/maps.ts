// 장소 → 네이버·카카오 지도 웹 링크. 외부 API 호출 없음 (URL 조립만).
// 웹 URL이라 iOS에서 지도 앱이 설치돼 있으면 앱으로, 없으면 브라우저로 열린다.
import type { LocatedPlace, Place } from "./types.ts";

export const NAVER_MAP_BASE = "https://map.naver.com/p/search/";
export const KAKAO_SEARCH_BASE = "https://map.kakao.com/link/search/";
export const KAKAO_PIN_BASE = "https://map.kakao.com/link/map/";
/** 네이버 지도 좌표 중심 확대 수준 */
const NAVER_ZOOM = 17;

/**
 * 검색어에 붙일 지역: 주소의 앞 두 덩어리 ("부산 기장군 기장읍 ..." → "부산 기장군").
 * 도로명까지 넣으면 검색이 오히려 빗나가서 시·구 수준만 쓴다. 장소명에 이미 들어 있는 덩어리는 뺀다.
 */
export function regionOf(address: string | null, placeName: string): string {
  if (!address) return "";
  const tokens = address
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[,.]+|[,.]+$/g, "")) // "Seongdong-gu," → "Seongdong-gu"
    .filter((t) => t !== "" && !/^\d{5}$/.test(t)) // 우편번호(5자리) 제외
    .slice(0, 2);
  return tokens.filter((t) => !placeName.includes(t)).join(" ");
}

/** 지도 검색어: "장소명 지역" */
export function mapQuery(placeName: string, address: string | null): string {
  return [placeName.trim(), regionOf(address, placeName)].filter(Boolean).join(" ");
}

/** 좌표 표기: 소수 6자리(약 10cm)까지, 뒤쪽 0 제거 */
function fmt(n: number): string {
  return String(Number(n.toFixed(6)));
}

export interface MapLinks {
  naver_map_url: string;
  kakao_map_url: string;
}

/**
 * 좌표가 없으면 두 지도 모두 "장소명 지역" 검색 URL.
 * 좌표가 있으면 카카오는 그 좌표에 핀(이름 표시), 네이버는 같은 검색을 그 좌표 중심으로 연다.
 */
export function buildMapLinks(placeName: string, address: string | null, lat: number | null, lng: number | null): MapLinks {
  const query = encodeURIComponent(mapQuery(placeName, address));
  if (lat === null || lng === null) {
    return { naver_map_url: `${NAVER_MAP_BASE}${query}`, kakao_map_url: `${KAKAO_SEARCH_BASE}${query}` };
  }
  // 카카오 link/map 은 "이름,위도,경도" 를 쉼표로 나누므로 이름의 쉼표는 공백으로
  const pinName = encodeURIComponent(placeName.replace(/,/g, " ").replace(/\s+/g, " ").trim());
  return {
    naver_map_url: `${NAVER_MAP_BASE}${query}?c=${fmt(lng)},${fmt(lat)},${NAVER_ZOOM},0,0,0,dh`,
    kakao_map_url: `${KAKAO_PIN_BASE}${pinName},${fmt(lat)},${fmt(lng)}`,
  };
}

/** 응답용: 각 장소에 지도 링크를 붙인다 */
export function withMapLinks(places: LocatedPlace[]): Place[] {
  return places.map((p) => ({ ...p, ...buildMapLinks(p.place_name ?? "", p.address, p.lat, p.lng) }));
}
