import type { SavedMapProps } from './SavedMapTypes';

/** iOS 외에는 지도를 그리지 않는다 (Android 는 Google 지도 키가 필요). 부르는 쪽은 courseMapSupported 로 전환 버튼을 감춘다 */
export function SavedMap(_props: SavedMapProps): null {
  return null;
}
