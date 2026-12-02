/**
 * 관리자 핵심 지표와 분석 실패 탭의 순수 함수 (Node 테스트용).
 * 서버: admin_core_metrics() / admin_failure_insights() (supabase/migrations/20261202180000_admin_insights.sql).
 * 지표 정의: docs/product/admin.md 2절.
 */

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const n = (v: unknown): number => {
  const x = typeof v === 'string' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** 비율 (분모 0이면 null → "—") */
export function rate(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

/** 0.123 → "12.3%", null → "—" */
export function formatPercent(r: number | null): string {
  if (r === null) return '—';
  const p = r * 100;
  return `${p >= 10 || p === 0 ? Math.round(p) : p.toFixed(1)}%`;
}

// ---------------------------------------------------------------- 핵심 지표

export interface CoreMetrics {
  visit: {
    places: number;
    visited: number;
    /** 최근 30일에 저장한 장소 (아직 진행 중인 코호트) */
    recentPlaces: number;
    recentVisited: number;
    /** 30~90일 전에 저장한 장소 중 저장 후 30일 안에 가 봤어요 (다 익은 코호트) */
    maturedPlaces: number;
    maturedVisited30d: number;
  };
  visitDays: { buckets: { label: string; count: number }[]; medianDays: number | null };
  wau: { weekStart: string; users: number }[];
  /** 최근 7일 활성 회원 */
  wauNow: number;
  reminders: { channel: 'result' | 'notification'; shown: number; /** 14일이 지난 노출 (전환율 분모) */ matured: number; maturedVisited: number; /** 14일이 안 지난 노출 */ inProgress: number }[];
  course: { created: number; activated: number; arrivalOpened: number; reviewed: number };
}

export function toCoreMetrics(data: unknown): CoreMetrics | null {
  const d = obj(data);
  if (!('visit' in d)) return null;
  const v = obj(d.visit);
  const vd = obj(d.visit_days);
  const c = obj(d.course);
  const median = vd.median_days;
  return {
    visit: {
      places: n(v.places),
      visited: n(v.visited),
      recentPlaces: n(v.recent_places),
      recentVisited: n(v.recent_visited),
      maturedPlaces: n(v.matured_places),
      maturedVisited30d: n(v.matured_visited_30d),
    },
    visitDays: {
      buckets: arr(vd.buckets).map((b) => ({ label: str(obj(b).label) ?? '', count: n(obj(b).count) })),
      medianDays: typeof median === 'number' && Number.isFinite(median) ? median : null,
    },
    wau: arr(d.wau).flatMap((w) => {
      const weekStart = str(obj(w).week_start);
      return weekStart ? [{ weekStart, users: n(obj(w).users) }] : [];
    }),
    wauNow: n(d.wau_now),
    reminders: arr(d.reminders).flatMap((r) => {
      const o = obj(r);
      const channel = o.channel === 'result' || o.channel === 'notification' ? o.channel : null;
      return channel ? [{ channel, shown: n(o.shown), matured: n(o.matured), maturedVisited: n(o.matured_visited), inProgress: n(o.in_progress) }] : [];
    }),
    course: { created: n(c.created), activated: n(c.activated), arrivalOpened: n(c.arrival_opened), reviewed: n(c.reviewed) },
  };
}

export const REMINDER_CHANNEL_LABEL: Record<'result' | 'notification', string> = {
  result: '결과 화면 카드',
  notification: '공유 완료 알림',
};

export interface FunnelStep {
  label: string;
  count: number;
  /** 첫 단계 대비 */
  ofFirst: number | null;
  /** 바로 앞 단계 대비 */
  ofPrev: number | null;
}

/** 코스 퍼널: 만들기 → 시작 → 도착 알림 열람 → 후기 */
export function courseFunnel(c: CoreMetrics['course']): FunnelStep[] {
  const steps: [string, number][] = [
    ['코스 만들기', c.created],
    ['오늘 이 코스로 가요 (시작)', c.activated],
    ['도착 알림 열람', c.arrivalOpened],
    ['후기 1개 이상', c.reviewed],
  ];
  return steps.map(([label, count], i) => ({
    label,
    count,
    ofFirst: i === 0 ? null : rate(count, steps[0][1]),
    ofPrev: i === 0 ? null : rate(count, steps[i - 1][1]),
  }));
}

/** 막대 높이용 비율 (최댓값 0이면 모두 0) */
export function barRatios(values: readonly number[]): number[] {
  const max = Math.max(0, ...values);
  return values.map((v) => (max > 0 ? v / max : 0));
}

/** "2026-11-30" → "11/30" */
export function shortDate(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[1])}/${Number(m[2])}` : iso;
}

// ---------------------------------------------------------------- 분석 실패

export interface PlatformFailure {
  platform: string;
  requests: number;
  failed: number;
  ok: number;
  zeroPlaces: number;
}

export interface FailureInsights {
  days: number;
  platforms: PlatformFailure[];
  codes: { platform: string; code: string; count: number }[];
  saved: { posts: number; emptyPosts: number; aiPlaces: number; aiNoCoords: number; aiNoAddressNoCoords: number };
  unlocated: { placeName: string; address: string | null; category: string | null; platform: string | null; sourceUrl: string | null; captionExcerpt: string | null; createdAt: string | null }[];
  emptyPosts: { platform: string | null; sourceUrl: string | null; captionExcerpt: string | null; createdAt: string | null }[];
}

export function toFailureInsights(data: unknown): FailureInsights | null {
  const d = obj(data);
  if (!('platforms' in d)) return null;
  const s = obj(d.saved);
  return {
    days: n(d.days) || 30,
    platforms: arr(d.platforms).flatMap((p) => {
      const o = obj(p);
      const platform = str(o.platform);
      return platform ? [{ platform, requests: n(o.requests), failed: n(o.failed), ok: n(o.ok), zeroPlaces: n(o.zero_places) }] : [];
    }),
    codes: arr(d.codes).flatMap((c) => {
      const o = obj(c);
      const platform = str(o.platform);
      const code = str(o.code);
      return platform && code ? [{ platform, code, count: n(o.count) }] : [];
    }),
    saved: {
      posts: n(s.posts),
      emptyPosts: n(s.empty_posts),
      aiPlaces: n(s.ai_places),
      aiNoCoords: n(s.ai_no_coords),
      aiNoAddressNoCoords: n(s.ai_no_address_no_coords),
    },
    unlocated: arr(d.unlocated).flatMap((u) => {
      const o = obj(u);
      const placeName = str(o.place_name);
      return placeName
        ? [{ placeName, address: str(o.address), category: str(o.category), platform: str(o.platform), sourceUrl: str(o.source_url), captionExcerpt: str(o.caption_excerpt), createdAt: str(o.created_at) }]
        : [];
    }),
    emptyPosts: arr(d.empty_posts).map((p) => {
      const o = obj(p);
      return { platform: str(o.platform), sourceUrl: str(o.source_url), captionExcerpt: str(o.caption_excerpt), createdAt: str(o.created_at) };
    }),
  };
}

export const PLATFORM_LABEL: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok' };

export const FAILURE_CODE_LABEL: Record<string, string> = {
  CAPTION_FETCH_FAILED: '캡션을 못 가져옴',
  LLM_FAILED: 'Claude 분석 실패',
  SERVICE_UNAVAILABLE: 'Instagram 수집 API 잔액·호출 초과',
};

/** 전체 합계 (플랫폼 합) */
export function totalFailure(platforms: readonly PlatformFailure[]): PlatformFailure {
  return platforms.reduce(
    (a, p) => ({ platform: 'all', requests: a.requests + p.requests, failed: a.failed + p.failed, ok: a.ok + p.ok, zeroPlaces: a.zeroPlaces + p.zeroPlaces }),
    { platform: 'all', requests: 0, failed: 0, ok: 0, zeroPlaces: 0 },
  );
}

// ---------------------------------------------------------------- 서버 기록 대상 (앱 → reminder_events)

/** 코스 도착 알림 data.url (lifecuration://course/<id>?review=<stopId>) → 칸 id. 아니면 null */
export function courseArrivalStopOf(data: unknown): string | null {
  const url = obj(data).url;
  if (typeof url !== 'string') return null;
  const m = /^lifecuration:\/\/course\/[0-9a-f-]{36}\?review=([0-9a-f-]{36})$/i.exec(url);
  return m ? m[1] : null;
}
