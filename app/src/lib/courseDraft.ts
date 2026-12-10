import type { CoursePlan, CourseSlot, CourseStop, Transport } from './course.ts';
import { haversineMeters } from './courseMap.ts';
import { createMemoryDraft } from './memoryDraft.ts';
import type { SavedPost } from './myPosts.ts';
import { kindOfCategory, type CourseDraft, type DraftPlace } from './pollCourse.ts';

/** 짠 코스와 바꿔 넣을 수 있는 내 장소 */
export type EditablePlan = CoursePlan & { pool?: DraftPlace[] };

/** 한 구간의 최대 직선 거리. 서버(_shared/course.ts TRANSPORT_RULES)와 같다 */
const LEG_MAX_M: Record<Transport, number> = { walk: 1_500, transit: 5_000, car: 15_000 };

const metersBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number =>
  haversineMeters({ latitude: a.lat, longitude: a.lng }, { latitude: b.lat, longitude: b.lng });

/** 짠 코스의 어느 칸에서든 한 구간 안에 있는 후보 장소 (가까운 순) */
export function swapPool(posts: readonly SavedPost[], ids: ReadonlySet<string>, stops: readonly CourseStop[], transport: Transport): DraftPlace[] {
  const out: Array<DraftPlace & { far: number }> = [];
  for (const p of posts.flatMap((post) => post.places)) {
    const kind = kindOfCategory(p.category);
    if (!p.id || !ids.has(p.id) || !p.place_name || typeof p.lat !== 'number' || typeof p.lng !== 'number' || kind === null) continue;
    const at = { lat: p.lat, lng: p.lng };
    const far = Math.min(...stops.map((s) => metersBetween(s, at)));
    if (!(far <= LEG_MAX_M[transport])) continue;
    const q = encodeURIComponent(p.place_name);
    out.push({
      far, kind, manual: false,
      stop: {
        source: 'saved', place_id: p.id, place_name: p.place_name, address: p.address, category: p.category, ...at, leg_distance_m: null,
        naver_map_url: p.naver_map_url ?? `https://map.naver.com/p/search/${q}`, kakao_map_url: p.kakao_map_url ?? `https://map.kakao.com/link/search/${q}`,
      },
    });
  }
  return out.sort((a, b) => a.far - b.far).map(({ far: _far, ...c }) => c);
}

/** 짠 코스 → 바꾸고 빼는 초안. 지금 후보가 아닌 저장 장소는 넣지 않는다 */
export function draftOfPlan(plan: EditablePlan, ids: ReadonlySet<string>): CourseDraft {
  return { stops: plan.stops, pinned: null, pool: (plan.pool ?? []).filter((c) => c.stop.place_id === null || ids.has(c.stop.place_id)), missing: plan.missing, notice: null, retry: false };
}

/** 바꾼 초안을 짠 코스에 담는다 */
export function planWithDraft(plan: EditablePlan, d: CourseDraft): EditablePlan {
  return { ...plan, stops: d.stops, missing: d.missing, pool: d.pool, totalDistanceM: d.stops.reduce((n, s) => n + (s.leg_distance_m ?? 0), 0) };
}

/** 코스를 짤 때 보낸 값. 펼친 칸의 값과 다르면 "다시 짜기"를 보인다 (courseQuick.ts) */
export interface PlannedInputs {
  region: string;
  slots: CourseSlot[];
  transport: Transport;
  /** 보낸 취향. 보내지 않았으면 빈 문자열 */
  taste: string;
}

/** 코스 만들기에서 고르던 값과 짠 코스. 뒤로 밀어 화면을 떠나도 잃지 않게 앱이 켜져 있는 동안만 기억한다 */
export interface NewCourseDraft {
  region: string | null;
  excluded: string[];
  slots: CourseSlot[];
  transport: Transport;
  date: string | null;
  party: string;
  taste: string;
  plan: EditablePlan | null;
  title: string;
  /** plan 을 짠 값. 없으면 region·slots·taste 와 plan.transport 로 본다 */
  planned?: PlannedInputs | null;
}

export const newCourseDraft = createMemoryDraft<NewCourseDraft>(30 * 60_000);

/** 지금 저장한 장소로 이어 쓸 수 있는 초안. 동네가 사라졌으면 버리고, 짠 코스의 장소가 지워졌거나 날짜가 지났으면 그 값만 비운다 */
export function usableDraft(d: NewCourseDraft | null, regions: ReadonlyArray<{ region: string; places: ReadonlyArray<{ id: string }> }>, today: string): NewCourseDraft | null {
  const found = d ? regions.find((r) => r.region === d.region) : undefined;
  if (!d || !found) return null;
  const ids = new Set(found.places.map((p) => p.id));
  const gone = d.plan?.stops.some((s) => s.place_id !== null && !ids.has(s.place_id)) ?? false;
  return { ...d, excluded: d.excluded.filter((id) => ids.has(id)), plan: gone ? null : d.plan, date: d.date !== null && d.date < today ? null : d.date };
}
