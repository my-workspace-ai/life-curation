import type { CoursePlan, CourseSlot, Transport } from './course.ts';
import { createMemoryDraft } from './memoryDraft.ts';

/** 코스 만들기에서 고르던 값과 짠 코스. 뒤로 밀어 화면을 떠나도 잃지 않게 앱이 켜져 있는 동안만 기억한다 */
export interface NewCourseDraft {
  region: string | null;
  excluded: string[];
  slots: CourseSlot[];
  transport: Transport;
  date: string | null;
  party: string;
  taste: string;
  plan: CoursePlan | null;
  title: string;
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
