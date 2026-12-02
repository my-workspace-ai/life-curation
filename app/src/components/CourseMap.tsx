import type { CourseMapProps } from './CourseMapTypes';

/** iOS 외에는 지도를 그리지 않는다 (Android 는 Google 지도 키가 필요). lib/courseMap.ts courseMapSupported 와 짝 */
export function CourseMap(_props: CourseMapProps): null {
  return null;
}

/** iOS 외에는 미리보기도 그리지 않는다 */
export function CourseMapPreview(_props: Pick<CourseMapProps, 'stops'>): null {
  return null;
}
