// 테스트용 메모리 AnalyzeStore. 마이그레이션의 analyze_consume_quota와 같은 의미(전부 아니면 전무)로 동작한다.
import type { AnalyzeStore, CacheEntry, QuotaRequest } from "../guard.ts";

export interface FakeStore extends AnalyzeStore {
  cache: Map<string, CacheEntry>;
  counters: Map<string, number>;
  calls: string[];
  failWith?: Error;
}

export function fakeStore(): FakeStore {
  const s: FakeStore = {
    cache: new Map(),
    counters: new Map(),
    calls: [],
    async getCachedAnalysis(key, version, now) {
      s.calls.push(`get ${key}`);
      if (s.failWith) throw s.failWith;
      const e = s.cache.get(key);
      if (!e || e.version !== version || e.expiresAt <= now) return null;
      return structuredClone(e.payload);
    },
    async putCachedAnalysis(key, entry) {
      s.calls.push(`put ${key}`);
      if (s.failWith) throw s.failWith;
      s.cache.set(key, structuredClone(entry));
    },
    async consumeQuota(requests: QuotaRequest[]) {
      s.calls.push(`quota ${requests.map((r) => r.key).join(",")}`);
      if (s.failWith) throw s.failWith;
      for (let i = 0; i < requests.length; i++) {
        if ((s.counters.get(requests[i].key) ?? 0) >= requests[i].limit) return i + 1;
      }
      for (const r of requests) s.counters.set(r.key, (s.counters.get(r.key) ?? 0) + 1);
      return 0;
    },
  };
  return s;
}
