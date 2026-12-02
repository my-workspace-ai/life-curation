import { requireOptionalNativeModule } from 'expo';

import { createRouteLoader, type FetchRoute } from './walkRoute';

interface WalkingRouteNative {
  walkingRoute(id: number, fromLat: number, fromLng: number, toLat: number, toLng: number): Promise<unknown>;
  cancel(id: number): void;
}

/** iOS 로컬 모듈 (modules/walking-route). 다른 플랫폼이나 모듈이 없는 예전 빌드에서는 null */
const native = requireOptionalNativeModule<WalkingRouteNative>('WalkingRoute');

let nextId = 1;

function fetchWith(module: WalkingRouteNative): FetchRoute {
  return (from, dest, signal) => {
    const id = nextId++;
    signal.addEventListener('abort', () => module.cancel(id));
    return module.walkingRoute(id, from.latitude, from.longitude, dest.latitude, dest.longitude);
  };
}

/** 앱 실행 중 하나. 경로 모듈이 없으면 null */
export const routeLoader = native ? createRouteLoader(fetchWith(native)) : null;
