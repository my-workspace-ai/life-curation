/**
 * 거리 표시 — 의존이 없는 순수 함수와 상수 (Node 테스트용).
 * nearby·courseMap·parking·walkRoute가 함께 쓴다. 이 파일은 다른 lib 모듈을 import 하지 않는다 (require cycle 방지).
 */

/** 대중교통·자동차 코스에서도 이 직선 거리 안이면 걷는 시간을 보여 준다 */
export const WALKABLE_M = 1000;

/** 350 → "350m", 1234 → "1.2km", 1000 → "1km", 12345 → "12km". 음수·NaN·null 이면 null (거리 표시를 숨긴다) */
export function formatDistance(meters: number | null | undefined): string | null {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) return null;
  const m = Math.round(meters);
  if (m < 1000) return `${m}m`;
  const km = meters / 1000;
  if (km >= 10) return `${Math.round(km)}km`;
  return `${km.toFixed(1).replace(/\.0$/, '')}km`;
}

/** 화면 낭독기용: "350미터", "1.2킬로미터" */
export function spokenDistance(meters: number | null | undefined): string | null {
  const d = formatDistance(meters);
  if (d === null) return null;
  return d.endsWith('km') ? `${d.slice(0, -2)}킬로미터` : `${d.slice(0, -1)}미터`;
}
