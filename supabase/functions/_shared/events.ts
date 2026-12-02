// analyze 요청 기록 (관리자 화면의 사용 현황·비용 추정 근거). 테이블: supabase/migrations/20261202090000_admin.sql analyze_events
// URL·캡션·IP는 담지 않는다. 기록은 응답을 막지 않고(background), 실패해도 로그만 남긴다.
import type { AnalyzeStore, Background } from "./guard.ts";
import type { ErrorCode, Platform } from "./types.ts";
import { safeDetail } from "./types.ts";

export type EventCache = "hit" | "miss" | "off" | "saved";
/** course_taste = places 함수 course action의 취향 문장 Claude 호출 (analyze 요청 수·실패 수에는 넣지 않고 비용만 센다) */
export type EventOutcome = "ok" | ErrorCode | "course_taste";

/** analyze_events 한 행 (DB 컬럼 이름 그대로) */
export interface AnalyzeEventRow {
  user_id: string | null;
  platform: Platform | null;
  cache: EventCache;
  outcome: EventOutcome;
  places_count: number | null;
  claude_input_tokens: number;
  claude_output_tokens: number;
  hikerapi_calls: number;
  youtube_units: number;
  duration_ms: number;
}

/** 외부 호출이 없어 비용과 무관한 결과는 기록하지 않는다 (잘못된 요청·위조 토큰 폭주로 테이블이 커지지 않게) */
const SKIPPED_OUTCOMES: ReadonlySet<EventOutcome> = new Set<EventOutcome>(["BAD_REQUEST", "UNSUPPORTED_URL", "AUTH_INVALID"]);

/** 요청 하나를 처리하는 동안 핸들러가 채우는 기록. 응답 직전에 toRow()로 한 행을 만든다 */
export class EventRecorder {
  userId: string | null = null;
  platform: Platform | null = null;
  cache: EventCache = "off";
  outcome: EventOutcome | null = null;
  placesCount: number | null = null;
  claudeInputTokens = 0;
  claudeOutputTokens = 0;
  hikerapiCalls = 0;
  youtubeUnits = 0;
  private readonly nowMs: () => number;
  private readonly startedAt: number;

  constructor(nowMs: () => number) {
    this.nowMs = nowMs;
    this.startedAt = nowMs();
  }

  /** 기록할 행. 결과가 정해지지 않았거나 기록 대상이 아니면 null */
  toRow(): AnalyzeEventRow | null {
    if (this.outcome === null || SKIPPED_OUTCOMES.has(this.outcome)) return null;
    return {
      user_id: this.userId,
      platform: this.platform,
      cache: this.cache,
      outcome: this.outcome,
      places_count: this.placesCount,
      claude_input_tokens: this.claudeInputTokens,
      claude_output_tokens: this.claudeOutputTokens,
      hikerapi_calls: this.hikerapiCalls,
      youtube_units: this.youtubeUnits,
      duration_ms: Math.max(0, Math.round(this.nowMs() - this.startedAt)),
    };
  }
}

/** 저장소가 기록을 지원하면 응답 뒤에 한 행을 쓴다. 실패는 로그만 */
export function recordEvent(
  store: AnalyzeStore | null,
  recorder: EventRecorder,
  background: Background,
  log: (line: string) => void,
): void {
  if (!store?.insertEvent) return;
  const row = recorder.toRow();
  if (!row) return;
  const insert = store.insertEvent.bind(store);
  background(
    insert(row).catch((e: unknown) => log(`[analyze] event=error detail=${JSON.stringify(safeDetail(e))}`)),
  );
}

/** 코스 취향 문장 Claude 사용량 한 행 (platform 없음, cache off, outcome course_taste) */
export function tasteEventRow(userId: string, usage: { inputTokens: number; outputTokens: number }, durationMs: number): AnalyzeEventRow {
  return {
    user_id: userId,
    platform: null,
    cache: "off",
    outcome: "course_taste",
    places_count: null,
    claude_input_tokens: Math.max(0, Math.round(usage.inputTokens)),
    claude_output_tokens: Math.max(0, Math.round(usage.outputTokens)),
    hikerapi_calls: 0,
    youtube_units: 0,
    duration_ms: Math.max(0, Math.round(durationMs)),
  };
}
