/**
 * 주변 보기 — 화면에서 쓰는 순수 로직 (Node 테스트용).
 * 계약: docs/api-contract.md "주변 추천 — `nearby` action".
 */
import { describePlacesFailure, type NearbySuggestion, type PlacesFailure, type PlacesFailureCode } from './placesClient.ts';

/** 거리 표시는 distance.ts에 있다 (require cycle 방지). 기존 import 경로 유지용 재수출 */
export { formatDistance, spokenDistance } from './distance.ts';

/** "주변 보기"를 보여도 되는 장소인지: 저장된 행(id)이고 좌표가 둘 다 있어야 한다 (서버는 좌표 없으면 400) */
export function canShowNearby(p: { id: string | null; lat: number | null; lng: number | null }): p is { id: string; lat: number; lng: number } {
  return typeof p.id === 'string' && p.id !== '' && typeof p.lat === 'number' && typeof p.lng === 'number';
}

/** 추천 하나를 구분하는 키 (담기 상태 추적용. 같은 이름의 다른 지점도 구분) */
export function suggestionKey(s: Pick<NearbySuggestion, 'place_name' | 'address' | 'lat' | 'lng'>): string {
  return [s.place_name, s.address ?? '', s.lat ?? '', s.lng ?? ''].join('|');
}

/** 시트를 열 때 남은 자리와 시트에서 담은 수로, 더 담을 수 있는지 */
export function canAddMore(capacityAtOpen: number, addedInSheet: number): boolean {
  return capacityAtOpen - addedInSheet > 0;
}

const NEARBY_TITLE: Partial<Record<PlacesFailureCode, string>> = {
  // 좌표가 없는 장소이거나, nearby 를 모르는 옛 서버(알 수 없는 action → 400)
  BAD_REQUEST: '주변 장소를 볼 수 없어요',
  NOT_FOUND: '장소를 찾을 수 없어요',
  NOT_DEPLOYED: '주변 보기를 아직 쓸 수 없어요',
  RATE_LIMITED: '주변 보기를 너무 많이 했어요',
};

const NEARBY_MESSAGE: Partial<Record<PlacesFailureCode, string>> = {
  BAD_REQUEST: '지도 위치가 있는 장소에서만 볼 수 있어요. 서버 업데이트 중일 수도 있으니 잠시 뒤 다시 시도해 주세요.',
};

/** 주변 보기 실패 문구. 장소 편집 문구를 바탕으로 주변 보기에 맞지 않는 제목만 바꾼다 */
export function describeNearbyFailure(f: PlacesFailure): { title: string; message: string; retryable: boolean } {
  const d = describePlacesFailure(f);
  const code = f.error.code;
  return {
    title: NEARBY_TITLE[code] ?? d.title,
    message: NEARBY_MESSAGE[code] ?? d.message,
    retryable: d.retryable,
  };
}
