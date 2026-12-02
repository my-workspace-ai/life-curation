import type { MapStop } from '@/lib/courseMap';

export interface CourseMapProps {
  stops: readonly MapStop[];
  /** 고른 칸 순서 (0부터). null 이면 코스 전체 */
  selected?: number | null;
  onSelect?: (index: number | null) => void;
  /** 지도 아래쪽을 가리는 시트 높이 (pt). 카메라·법적 표시가 이만큼 위로 올라간다 */
  coveredBottom?: number;
  /** 작은 미리보기: 움직이거나 누를 수 없다 */
  preview?: boolean;
}
