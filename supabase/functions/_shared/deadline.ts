// analyze 요청 전체 마감 (앱 타임아웃 45초 안에 서버가 끝나도록).
// 각 외부 호출의 타임아웃 = min(그 단계 기본값, 남은 시간). 남은 시간이 너무 적으면 그 단계를 건너뛴다.

/** handleAnalyze 시작부터 응답까지의 상한. 앱 TIMEOUT_MS(45초)보다 여유 있게 */
export const ANALYZE_DEADLINE_MS = 40_000;

/** 이보다 짧은 타임아웃으로는 외부 호출을 시작하지 않는다 (어차피 실패할 호출로 시간만 씀) */
export const MIN_STEP_MS = 500;

/** 저장 단계에서 RPC 몫으로 남겨 두는 시간 (썸네일 복사는 이 시간을 빼고 남는 만큼만) */
export const RPC_RESERVE_MS = 3_000;

/** 썸네일 다운로드·업로드 각각에 최소 이만큼은 있어야 시작한다 (부가 기능이라 짧은 시간에 무리하지 않음) */
export const MIN_THUMBNAIL_STEP_MS = 2_000;

export interface Deadline {
  /** 남은 ms (음수면 0) */
  remaining(): number;
  /** 이 단계에 줄 타임아웃 = min(maxMs, 남은 시간 - reserveMs). MIN_STEP_MS 미만이면 null (건너뜀) */
  budget(maxMs: number, reserveMs?: number): number | null;
}

/** nowMs: 현재 시각(ms). 테스트는 가짜 시계를 넘긴다 */
export function createDeadline(nowMs: () => number, totalMs: number = ANALYZE_DEADLINE_MS): Deadline {
  const end = nowMs() + totalMs;
  const remaining = () => Math.max(0, end - nowMs());
  return {
    remaining,
    budget(maxMs: number, reserveMs = 0): number | null {
      const ms = Math.min(maxMs, remaining() - reserveMs);
      return ms >= MIN_STEP_MS ? ms : null;
    },
  };
}

/** 마감이 없는 경우(단위 테스트·직접 호출)용: 항상 기본값 */
export const NO_DEADLINE: Deadline = {
  remaining: () => Number.POSITIVE_INFINITY,
  budget: (maxMs: number) => maxMs,
};
