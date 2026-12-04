import { useEffect, useMemo, useRef, useState } from 'react';

import { authDeps } from './auth';
import type { Transport } from './course';
import { createParkingCache, parkingKey, parkingTargets, parkingUnsupported, type ParkingPoint, type ParkingSpot } from './parking';
import { placesClient, withPlacesAuth } from './placesClient';

/** parking 을 모르는 서버(NOT_DEPLOYED, 모르는 action 의 BAD_REQUEST)에 이때까지 다시 묻지 않는다 */
let unsupportedUntil = 0;
const UNSUPPORTED_MS = 10 * 60_000;

type Stop = { lat: number; lng: number; leg_distance_m: number | null };

/**
 * 자동차 코스에서 주차장을 붙일 장소마다 받은 답 (순번 → 답). 실패하거나 서버가 모르면 조용히 비운다.
 * 화면이 열려 있는 동안 같은 좌표는 다시 부르지 않는다.
 */
export function useParking(stops: readonly Stop[] | null, transport: Transport): ReadonlyMap<number, ParkingSpot> {
  const cache = useRef(createParkingCache()).current;
  const targets = useMemo(() => (stops ? parkingTargets(stops, transport) : []), [stops, transport]);
  const points: ParkingPoint[] = useMemo(() => targets.map((i) => ({ lat: (stops as readonly Stop[])[i].lat, lng: (stops as readonly Stop[])[i].lng })), [targets, stops]);
  const signature = points.map(parkingKey).join('|');
  const [turn, setTurn] = useState(0);
  // 좌표가 바뀌어도 앞서 보낸 요청의 답은 기억에 넣고 다시 그린다. 화면을 떠났으면 그리지 않는다
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const ask = cache.missing(points);
    if (ask.length === 0) return;
    if (Date.now() < unsupportedUntil) {
      cache.fail(ask);
      return;
    }
    cache.pending(ask);
    void withPlacesAuth((t) => placesClient.parking(ask, t), authDeps)
      .then((r) => {
        if (r.ok) cache.put(ask, r.spots);
        else {
          cache.fail(ask);
          if (parkingUnsupported(r.error)) unsupportedUntil = Date.now() + UNSUPPORTED_MS;
          console.log(`[parking] failed code=${r.error.code}`);
        }
      })
      .catch(() => cache.fail(ask))
      .finally(() => {
        if (mounted.current) setTurn((n) => n + 1);
      });
    // 좌표가 같으면 다시 보지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return useMemo(() => {
    const out = new Map<number, ParkingSpot>();
    targets.forEach((i, n) => {
      const spot = cache.get(points[n]);
      if (spot?.best) out.set(i, spot);
    });
    return out;
    // turn: 답을 받으면 다시 읽는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, points, turn]);
}
