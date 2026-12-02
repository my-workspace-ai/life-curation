import type { MapStop } from '@/lib/courseMap';
import type { WalkRoutes } from '@/lib/walkRoute';

export interface CourseMapProps {
  stops: readonly MapStop[];
  /** 받은 실제 도보 경로 (실선). 없으면 순서를 잇는 점선 */
  routes?: WalkRoutes;
  /** 고른 칸 순서 (0부터). null 이면 코스 전체 */
  selected?: number | null;
  onSelect?: (index: number | null) => void;
  /** 지도 아래쪽을 가리는 시트 높이 (pt). 카메라·법적 표시가 이만큼 위로 올라간다 */
  coveredBottom?: number;
  /** 작은 미리보기: 움직이거나 누를 수 없다 */
  preview?: boolean;
}
