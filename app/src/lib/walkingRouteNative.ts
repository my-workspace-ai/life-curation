import { requireOptionalNativeModule } from 'expo';

import type { LatLng } from './courseMap';
import { createRouteLoader } from './walkRoute';

interface WalkingRouteNative {
  walkingRoute(fromLat: number, fromLng: number, toLat: number, toLng: number): Promise<unknown>;
}

/** iOS 로컬 모듈 (modules/walking-route). 다른 플랫폼이나 모듈이 없는 예전 빌드에서는 null */
const native = requireOptionalNativeModule<WalkingRouteNative>('WalkingRoute');

/** 앱 실행 중 하나. 경로 모듈이 없으면 null */
export const routeLoader = native
  ? createRouteLoader((from: LatLng, dest: LatLng) => native.walkingRoute(from.latitude, from.longitude, dest.latitude, dest.longitude))
  : null;
