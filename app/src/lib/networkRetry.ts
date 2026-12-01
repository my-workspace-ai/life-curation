/**
 * NETWORK_ERROR(응답을 받기 전 연결 실패)만 짧게 기다렸다가 자동으로 다시 보낸다.
 * iOS 는 공유로 앱이 다시 앞에 나온 직후 첫 요청이 끊긴 연결을 재사용해 실패하는 경우가 있다.
 * 같은 URL 을 다시 보내도 서버가 저장분·캐시로 응답하므로 중복 저장되지 않는다.
 */
import type { AnalyzeOptions, AnalyzeOutcome } from './analyzeClient.ts';

type Analyze = (url: string, opts?: AnalyzeOptions) => Promise<AnalyzeOutcome>;

export const NETWORK_RETRY_DELAYS_MS = [700, 2000];

export function withNetworkRetry(
  analyze: Analyze,
  { delaysMs = NETWORK_RETRY_DELAYS_MS, sleep = defaultSleep }: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Analyze {
  return async (url, opts) => {
    let outcome = await analyze(url, opts);
    for (const ms of delaysMs) {
      if (outcome.ok || outcome.error.code !== 'NETWORK_ERROR') break;
      await sleep(ms);
      outcome = await analyze(url, opts);
    }
    return outcome;
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
