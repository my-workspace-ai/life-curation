import type { MapSpot } from '@/lib/savedMap';

export interface SavedMapProps {
  spots: readonly MapSpot[];
  /** 고른 장소 (같은 위치에 겹친 곳은 여러 개) */
  selected: readonly string[];
  onSelect: (keys: string[]) => void;
  /** 지도 아래를 가리는 카드 높이 (pt) */
  coveredBottom: number;
}
