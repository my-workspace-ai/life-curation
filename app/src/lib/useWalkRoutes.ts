import { useEffect, useMemo, useState } from 'react';

import type { Transport } from './course';
import type { MapStop } from './courseMap';
import { NO_ROUTES, routeRequests, type RouteRequest, type WalkRoute, type WalkRoutes } from './walkRoute';
import { routeLoader } from './walkingRouteNative';

/** 코스의 걷는 구간마다 실제 도보 경로를 받는다. 받는 대로 하나씩 채우고 실패한 구간은 비워 둔다. attempt 가 바뀌면 못 받은 구간을 다시 시도한다 */
export function useWalkRoutes(stops: readonly MapStop[] | null, transport: Transport, attempt = 0): WalkRoutes {
  // 새로고침으로 stops 가 새 배열이 돼도 구간이 같으면 다시 부르지 않는다
  const signature = JSON.stringify(stops ? routeRequests(stops, transport) : []);
  const [state, setState] = useState<{ signature: string; routes: WalkRoutes }>({ signature: '', routes: NO_ROUTES });

  useEffect(() => {
    const requests = JSON.parse(signature) as RouteRequest[];
    if (!routeLoader || requests.length === 0) return;
    const loader = routeLoader;
    const leave = new AbortController();
    const found = new Map<number, WalkRoute>();
    for (const r of requests) {
      const hit = loader.peek(r.key);
      if (hit) found.set(r.to, hit);
    }
    setState({ signature, routes: new Map(found) });
    void (async () => {
      for (const r of requests) {
        if (leave.signal.aborted) return;
        if (found.has(r.to)) continue;
        const route = await loader.load(r, leave.signal);
        if (leave.signal.aborted) return;
        if (route) {
          found.set(r.to, route);
          setState({ signature, routes: new Map(found) });
        }
      }
    })();
    return () => {
      leave.abort();
    };
  }, [signature, attempt]);

  return useMemo(() => (state.signature === signature ? state.routes : NO_ROUTES), [state, signature]);
}
