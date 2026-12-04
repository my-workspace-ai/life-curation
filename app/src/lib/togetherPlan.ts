import { router } from 'expo-router';
import { Share } from 'react-native';

import { createMemoryDraft } from './memoryDraft';
import type { OverlapNotice } from './friendAlerts';
import { friendsWithOverlap, planMessage } from './friends';
import { friendsApi } from './friendsApi';
import { planRoute } from './directPlan';
import { pollsReady, putHandoffPlaces } from './polls';

/** 겹친 곳을 확인해 볼 친구 수 */
const FRIENDS_TO_CHECK = 3;

/** 다녀온 뒤에 열 화면. 안 간 겹친 곳이 남은 친구, 없으면 추천 화면, 추천을 쓸 수 없으면 null */
export async function nextTogetherRoute(): Promise<string | null> {
  const s = await friendsApi.state();
  for (const f of friendsWithOverlap(s.ok ? s.value : null).slice(0, FRIENDS_TO_CHECK)) {
    const r = await friendsApi.overlaps(f.id);
    if (r.ok && r.value.places.some((p) => !p.visited)) return `/friends/${f.id}`;
  }
  return (await pollsReady.soon()) ? '/poll/new' : null;
}

/** 내 장소에서 고른 곳으로 같이 가자고 한다. 한 곳이면 바로 약속, 여러 곳이면 투표 초안을 연다. 쓸 수 없으면 첫 장소를 글로 보낸다 */
export async function askTogether(places: ReadonlyArray<{ id: string; name: string; kakaoMapUrl: string | null; naverMapUrl: string | null }>, here: () => boolean): Promise<void> {
  if (places.length === 0) return;
  const ready = await pollsReady.soon();
  if (!here()) return;
  if (!ready) {
    const p = places[0];
    await Share.share({ message: planMessage({ placeName: p.name, kakaoMapUrl: p.kakaoMapUrl, naverMapUrl: p.naverMapUrl }) }).catch(() => undefined);
    return;
  }
  if (places.length === 1) return router.push(planRoute({ placeId: places[0].id }) as never);
  putHandoffPlaces(places.map((p) => p.id), Date.now(), 'picked');
  router.push('/poll/new');
}

/** 겹침 안내에서 온 장소. 친구 화면의 맨 위에 보여 주려고 앱이 켜져 있는 동안만 기억한다 */
const newOverlaps = createMemoryDraft<Record<string, string[]>>(10 * 60_000);

export function keepNewOverlaps(userId: string, notices: readonly OverlapNotice[]): void {
  const byPair: Record<string, string[]> = {};
  for (const n of notices) byPair[n.pairId] = [...(byPair[n.pairId] ?? []), ...n.places.map((p) => p.placeId)];
  newOverlaps.keep(userId, byPair);
}

export const readNewOverlaps = (userId: string | null, pairId: string): string[] => newOverlaps.read(userId)?.[pairId] ?? [];
