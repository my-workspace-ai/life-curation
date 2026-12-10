/**
 * 코스 만들기 화면의 입력 줄이기 판단 (순수 함수, Node 테스트용).
 * 화면을 열면 저장한 곳이 가장 많은 동네로 바로 짜고, 고칠 것은 결과 위에서 고친다.
 * 설계: docs/product/ux-simplify.md 9절.
 */
import { SLOT_LABEL, SLOT_ORDER, type CourseSlot, type Transport } from './course.ts';
import type { NewCourseDraft, PlannedInputs } from './courseDraft.ts';

/** 요약 한 줄의 이동수단 ("점심·카페 · 걸어서") */
export const SUMMARY_TRANSPORT: Record<Transport, string> = { walk: '걸어서', transit: '대중교통으로', car: '차로' };

/** 인원 칩 값("" | "1"~"5") → 요약 문구. 정하지 않았으면 null */
export function partyLabel(party: string): string | null {
  const n = Number(party);
  if (party === '' || !Number.isInteger(n) || n < 1) return null;
  return n >= 5 ? '5명 이상' : `${n}명`;
}

/** 맨 위 요약 한 줄. 고른 칸(순서대로)·이동수단, 인원을 정했으면 인원까지 */
export function courseSummary(input: { slots: Iterable<CourseSlot>; transport: Transport; party: string }): string {
  const picked = new Set(input.slots);
  const slots = SLOT_ORDER.filter((s) => picked.has(s)).map((s) => SLOT_LABEL[s]).join('·') || '고른 칸 없음';
  return [slots, SUMMARY_TRANSPORT[input.transport], partyLabel(input.party)].filter(Boolean).join(' · ');
}

/** 화면을 열 때 자동으로 짤지. 이어서 볼 코스가 없고, 동네와 후보와 칸이 있을 때만 */
export function shouldAutoPlan(input: { resumedPlan: boolean; region: string | null; placeCount: number; slotCount: number }): boolean {
  return !input.resumedPlan && input.region !== null && input.placeCount > 0 && input.slotCount > 0;
}

/** 동네 칩을 눌렀을 때 바로 다시 짤지. 고른 동네를 다시 누르면 부르지 않는다 */
export function shouldPlanOnRegion(selected: string | null, tapped: string): boolean {
  return tapped !== selected;
}

/** 이어서 보는 코스를 짠 값. 짠 코스가 없으면 null */
export function plannedOfDraft(d: NewCourseDraft | null): PlannedInputs | null {
  if (!d?.plan || d.region === null) return null;
  return d.planned ?? { region: d.region, slots: [...d.slots], transport: d.plan.transport, taste: d.taste.trim() };
}

/** 펼친 칸의 값이 짠 코스와 달라 "다시 짜기"를 보일지. 인원은 코스를 바꾸지 않아 비교하지 않는다 */
export function needsReplan(
  planned: PlannedInputs | null,
  current: { region: string | null; slots: Iterable<CourseSlot>; transport: Transport; taste: string },
): boolean {
  if (planned === null) return false;
  const a = new Set(planned.slots);
  const b = new Set(current.slots);
  const sameSlots = a.size === b.size && [...a].every((s) => b.has(s));
  return planned.region !== current.region || !sameSlots || planned.transport !== current.transport || planned.taste.trim() !== current.taste.trim();
}

/** 서버에 보낼 값. 자동으로 짤 때(화면 열기·동네 칩·차 질문)는 취향을 보내지 않는다 (AI 한도를 쓰지 않게) */
export function planInputs(
  input: { region: string; slots: Iterable<CourseSlot>; transport: Transport; taste: string },
  withTaste: boolean,
): PlannedInputs {
  const picked = new Set(input.slots);
  return { region: input.region, slots: SLOT_ORDER.filter((s) => picked.has(s)), transport: input.transport, taste: withTaste ? input.taste.trim() : '' };
}
