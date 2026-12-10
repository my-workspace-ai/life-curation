/**
 * 추천 받은 후보를 고치는 도구(바꾸기·빼기·하나 더 넣기)를 펼칠지. 순수 로직 (Node 테스트용).
 * 추천이 고른 후보를 그대로 보내는 것이 기본이라 도구는 접어 두고 "후보 고치기"를 눌렀을 때만 펼친다.
 * 후보가 모자라 그대로는 보낼 수 없으면 저절로 펼친다 (docs/product/ux-simplify.md 7-1절).
 */
import { OPTIONS_MIN } from './polls.ts';

export function pickToolsOpen(toggled: boolean, count: number): boolean {
  return toggled || count < OPTIONS_MIN;
}

/** 접기 링크를 보여 줄지. 후보가 모자라 저절로 펼친 동안에는 접을 수 없다 */
export function pickToolsToggle(toggled: boolean, count: number): { label: string; a11y: string } | null {
  if (count < OPTIONS_MIN) return null;
  return toggled ? { label: '고치기 끝', a11y: '후보 고치기 접기' } : { label: '후보 고치기', a11y: '후보를 바꾸거나 빼거나 더 넣기' };
}
