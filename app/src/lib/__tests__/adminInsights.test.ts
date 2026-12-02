// 관리자 지표·한도·실패 탭의 순수 함수 (admin_core_metrics / admin_failure_insights / admin_list_settings 응답 해석)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FAILURE_CODE_LABEL,
  barRatios,
  courseArrivalStopOf,
  courseFunnel,
  formatPercent,
  rate,
  shortDate,
  toCoreMetrics,
  toFailureInsights,
  totalFailure,
} from '../adminInsights.ts';
import {
  SETTING_META,
  SETTING_ORDER,
  SETTING_SPECS,
  estimateHikerFreeLeft,
  historyChangeText,
  limitWarnings,
  parseSettingInput,
  settingErrorMessage,
  toAdminSettings,
  toHikerBalance,
  toSettingHistory,
  warningText,
} from '../adminSettings.ts';

// Docker postgres:16 검증 때 실제로 받은 응답 모양 (숫자만 바꿈)
const METRICS = {
  wau: [
    { users: 0, week_start: '2026-10-12' },
    { users: 2, week_start: '2026-11-30' },
  ],
  visit: { places: 3, visited: 2, recent_places: 1, matured_places: 2, recent_visited: 1, matured_visited_30d: 1 },
  course: { created: 2, reviewed: 1, activated: 1, arrival_opened: 1 },
  wau_now: 2,
  reminders: [
    { shown: 4, channel: 'notification', matured: 2, matured_visited: 1, in_progress: 2 },
    { shown: 1, channel: 'result', matured: 0, matured_visited: 0, in_progress: 1 },
    { shown: 9, channel: 'bogus', matured: 0, matured_visited: 0, in_progress: 9 },
  ],
  visit_days: { buckets: [{ count: 0, label: '당일' }, { count: 2, label: '4~7일' }], median_days: 4.5 },
};

test('toCoreMetrics: 응답 → 화면 값, 모르는 채널은 버린다', () => {
  const m = toCoreMetrics(METRICS)!;
  assert.deepEqual(m.visit, { places: 3, visited: 2, recentPlaces: 1, recentVisited: 1, maturedPlaces: 2, maturedVisited30d: 1 });
  assert.equal(m.visitDays.medianDays, 4.5);
  assert.deepEqual(m.visitDays.buckets[1], { label: '4~7일', count: 2 });
  assert.deepEqual(m.wau.at(-1), { weekStart: '2026-11-30', users: 2 });
  assert.equal(m.wauNow, 2);
  assert.deepEqual(m.reminders, [
    { channel: 'notification', shown: 4, matured: 2, maturedVisited: 1, inProgress: 2 },
    { channel: 'result', shown: 1, matured: 0, maturedVisited: 0, inProgress: 1 },
  ]);
  assert.deepEqual(m.course, { created: 2, activated: 1, arrivalOpened: 1, reviewed: 1 });
});

test('toCoreMetrics: 빈 서버(방문 없음)도 0으로, 모양이 다르면 null', () => {
  const m = toCoreMetrics({ visit: { places: 0 }, visit_days: { buckets: [], median_days: null }, wau: null, course: null, reminders: [] })!;
  assert.equal(m.visit.visited, 0);
  assert.equal(m.visitDays.medianDays, null);
  assert.deepEqual(m.wau, []);
  assert.deepEqual(m.course, { created: 0, activated: 0, arrivalOpened: 0, reviewed: 0 });
  assert.equal(toCoreMetrics(null), null);
  assert.equal(toCoreMetrics([]), null);
});

test('rate·formatPercent: 분모 0은 —, 10% 미만은 소수 한 자리', () => {
  assert.equal(rate(1, 0), null);
  assert.equal(formatPercent(null), '—');
  assert.equal(formatPercent(rate(2, 3)), '67%');
  assert.equal(formatPercent(rate(1, 40)), '2.5%');
  assert.equal(formatPercent(0), '0%');
  assert.equal(formatPercent(1), '100%');
});

test('courseFunnel: 처음 대비·앞 단계 대비 전환율', () => {
  const f = courseFunnel({ created: 10, activated: 4, arrivalOpened: 2, reviewed: 3 });
  assert.deepEqual(f.map((s) => s.count), [10, 4, 2, 3]);
  assert.equal(f[0].ofFirst, null);
  assert.equal(f[1].ofFirst, 0.4);
  assert.equal(f[2].ofPrev, 0.5);
  // 후기는 도착 알림 없이도 쓸 수 있어 앞 단계보다 많을 수 있다
  assert.equal(f[3].ofPrev, 1.5);
  assert.equal(courseFunnel({ created: 0, activated: 0, arrivalOpened: 0, reviewed: 0 })[1].ofFirst, null);
});

test('barRatios·shortDate', () => {
  assert.deepEqual(barRatios([0, 2, 4]), [0, 0.5, 1]);
  assert.deepEqual(barRatios([0, 0]), [0, 0]);
  assert.deepEqual(barRatios([]), []);
  assert.equal(shortDate('2026-11-30'), '11/30');
  assert.equal(shortDate('x'), 'x');
});

test('toFailureInsights + totalFailure: 플랫폼 합계, 목록 필드', () => {
  const f = toFailureInsights({
    days: 30,
    codes: [{ code: 'CAPTION_FETCH_FAILED', count: 1, platform: 'instagram' }, { code: null, count: 1, platform: 'x' }],
    saved: { posts: 4, ai_places: 3, empty_posts: 1, ai_no_coords: 1, ai_no_address_no_coords: 1 },
    platforms: [
      { ok: 1, failed: 1, platform: 'instagram', requests: 2, zero_places: 1 },
      { ok: 1, failed: 0, platform: 'youtube', requests: 1, zero_places: 0 },
    ],
    unlocated: [{ address: null, category: null, platform: 'youtube', created_at: '2026-10-23', place_name: '카페B', source_url: 'https://youtu.be/a', caption_excerpt: '성수 카페 투어' }, { place_name: '' }],
    empty_posts: [{ platform: 'instagram', created_at: '2026-11-30', source_url: null, caption_excerpt: '장소 없는 브이로그' }],
  })!;
  assert.equal(f.codes.length, 1);
  assert.deepEqual(f.saved, { posts: 4, emptyPosts: 1, aiPlaces: 3, aiNoCoords: 1, aiNoAddressNoCoords: 1 });
  assert.deepEqual(totalFailure(f.platforms), { platform: 'all', requests: 3, failed: 1, ok: 2, zeroPlaces: 1 });
  assert.equal(f.unlocated.length, 1, '이름 없는 행은 버린다');
  assert.equal(f.unlocated[0].sourceUrl, 'https://youtu.be/a');
  assert.equal(f.emptyPosts[0].captionExcerpt, '장소 없는 브이로그');
  assert.equal(toFailureInsights({}), null);
});

test('courseArrivalStopOf: 코스 도착 알림 data.url 에서 칸 id만', () => {
  const c = 'aaaaaaaa-2222-4333-8444-555555555555';
  const s = 'bbbbbbbb-2222-4333-8444-555555555555';
  assert.equal(courseArrivalStopOf({ url: `lifecuration://course/${c}?review=${s}` }), s);
  assert.equal(courseArrivalStopOf({ url: `lifecuration://course/${c}` }), null);
  assert.equal(courseArrivalStopOf({ url: `lifecuration://post/${c}?review=${s}` }), null);
  assert.equal(courseArrivalStopOf({ url: `lifecuration://course/${c}?review=${s}&x=1` }), null);
  assert.equal(courseArrivalStopOf(null), null);
});

// ---------------------------------------------------------------- 한도 설정

const SETTINGS_ROWS = [
  { key: 'analyze.global_per_day', value: 300, default_value: 150, min_value: 1, max_value: 500, updated_at: '2026-12-02T03:28:00Z', used_now: 250, used_scope: 'global' },
  { key: 'analyze.ip_per_day', value: null, default_value: 30, min_value: 1, max_value: 1000, updated_at: null, used_now: 29, used_scope: 'max_subject' },
  { key: 'taste.global_per_day', value: null, default_value: 100, min_value: 1, max_value: 2000, updated_at: null, used_now: 79, used_scope: 'global' },
  { key: 'mystery.key', value: 1 },
];

test('toAdminSettings: 화면 순서, effective = value ?? 기본값, 모르는 키 제외', () => {
  const s = toAdminSettings(SETTINGS_ROWS);
  assert.deepEqual(s.map((x) => x.key), ['analyze.global_per_day', 'analyze.ip_per_day', 'taste.global_per_day']);
  assert.equal(s[0].effective, 300);
  assert.equal(s[1].effective, 30);
  assert.equal(s[1].value, null);
  assert.equal(s[1].usedScope, 'max_subject');
  assert.deepEqual(toAdminSettings(null), []);
});

test('limitWarnings: 전체 한도만, 80% 이상일 때 (IP 한 명 97%는 경고하지 않는다)', () => {
  const w = limitWarnings(toAdminSettings(SETTINGS_ROWS));
  assert.deepEqual(w.map((x) => x.key), ['analyze.global_per_day']);
  assert.equal(warningText(w[0]), '서비스 전체 하루 분석 250/300회 (83%)');
  const at80 = toAdminSettings([{ ...SETTINGS_ROWS[2], used_now: 80 }]);
  assert.equal(limitWarnings(at80).length, 1, '정확히 80%도 경고');
  const anon = { ...SETTINGS_ROWS[2], key: 'analyze.anon_global_per_day', default_value: 30, max_value: 500, used_now: 24 };
  assert.equal(warningText(limitWarnings(toAdminSettings([anon]))[0]), '비로그인 전체 하루 분석 24/30회 (80%)');
});

test('parseSettingInput: 정수·범위만, 쉼표 허용', () => {
  assert.deepEqual(parseSettingInput('analyze.global_per_day', ' 500 '), { ok: true, value: 500 });
  assert.equal(parseSettingInput('analyze.global_per_day', '0').ok, false);
  assert.equal(parseSettingInput('analyze.global_per_day', '501').ok, false);
  assert.equal(parseSettingInput('analyze.global_per_day', '-5').ok, false);
  assert.equal(parseSettingInput('analyze.global_per_day', '1.5').ok, false);
  const r = parseSettingInput('taste.user_per_day', '101');
  assert.deepEqual(r, { ok: false, message: '1~100 사이로 입력해 주세요.' });
});

test('SETTING_META는 모든 키를 덮는다', () => {
  assert.deepEqual([...SETTING_ORDER].sort(), Object.keys(SETTING_SPECS).sort());
  for (const k of SETTING_ORDER) assert.ok(SETTING_META[k].label.length > 0);
});

test('변경 이력·오류 문구', () => {
  const h = toSettingHistory([
    { key: 'taste.user_per_day', old_value: 20, new_value: null, changed_at: '2026-12-02T03:28:00Z', changed_by_name: '관리자' },
    { key: 'nope', old_value: 1, new_value: 2 },
  ]);
  assert.equal(h.length, 1);
  assert.equal(historyChangeText(h[0]), '20 → 기본값');
  assert.equal(historyChangeText({ ...h[0], oldValue: null, newValue: 300 }), '기본값 → 300');
  assert.match(settingErrorMessage({ code: '22023', message: 'OUT_OF_RANGE' }), /범위/);
  assert.match(settingErrorMessage({ code: '42501' }), /최고 관리자/);
  assert.match(settingErrorMessage({ code: 'PGRST202' }), /마이그레이션/);
});

test('HikerAPI: 잔액 응답 해석, 실패 시 추정치', () => {
  assert.deepEqual(toHikerBalance({ ok: true, hikerapi: { requests: 87, amount: 0.5, currency: 'USD' } }), { requests: 87, amount: 0.5, currency: 'USD' });
  assert.equal(toHikerBalance({ ok: false, error: { code: 'FORBIDDEN' } }), null);
  assert.equal(toHikerBalance({ ok: true, hikerapi: { requests: '87' } }), null);
  assert.deepEqual(estimateHikerFreeLeft(30, 100), { used: 30, left: 70 });
  assert.deepEqual(estimateHikerFreeLeft(130, 100), { used: 130, left: 0 });
});

test('실패 탭: 서버가 기록하는 실패 코드마다 이름표가 있다', () => {
  for (const code of ['CAPTION_FETCH_FAILED', 'LLM_FAILED', 'SERVICE_UNAVAILABLE']) assert.ok(FAILURE_CODE_LABEL[code], code);
});
