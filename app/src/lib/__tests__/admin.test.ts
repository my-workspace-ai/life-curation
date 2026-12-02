import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  COST_RATES,
  billableHikerCalls,
  estimateMonthlyCost,
  formatInt,
  formatKrw,
  formatRatio,
  formatTokens,
  parsePercentInput,
  simulateRevenue,
} from '../adminCost.ts';
import {
  adminErrorMessage,
  formatMonthDay,
  nextRole,
  num,
  roleChangeErrorMessage,
  summarizeUsage,
  toAdminUsers,
  toDailyUsage,
  toMonthUsage,
  toOverview,
  toRole,
} from '../adminData.ts';

const month = {
  monthStart: '2026-12-01',
  requests: 300,
  claudeInputTokens: 2_000_000,
  claudeOutputTokens: 400_000,
  hikerapiCalls: 0,
  hikerapiCallsAllTime: 0,
  youtubeUnitsMaxDay: 500,
};

test('Claude 비용 = 입력 $0.10 + 출력 $0.50 (100만 토큰당) × 환율', () => {
  const c = estimateMonthlyCost(month);
  // 2M × 0.10 + 0.4M × 0.50 = $0.40 → ₩560
  assert.equal(Math.round(c.claudeKrw), 560);
  assert.equal(c.hikerapiKrw, 0);
  assert.equal(c.totalIncomplete, false);
  assert.equal(c.youtubeQuotaRatio, 0.05);
  assert.equal(Math.round(c.totalKrw), 560);
});

test('HikerAPI: 무료 100회는 누적 기준, 단가 미정이면 합계에서 빠지고 표시', () => {
  assert.equal(billableHikerCalls(30, 30, 100), 0);
  assert.equal(billableHikerCalls(50, 120, 100), 20); // 이전 달까지 70회 → 이번 달 30회 무료, 20회 유료
  assert.equal(billableHikerCalls(40, 200, 100), 40); // 이미 무료분 소진
  const c = estimateMonthlyCost({ ...month, hikerapiCalls: 50, hikerapiCallsAllTime: 120 });
  assert.equal(c.hikerapiBillableCalls, 20);
  assert.equal(c.hikerapiKrw, null);
  assert.equal(c.totalIncomplete, true);
  const priced = estimateMonthlyCost({ ...month, hikerapiCalls: 50, hikerapiCallsAllTime: 120 }, { ...COST_RATES, hikerapiUsdPerCall: 0.001 });
  assert.equal(Math.round(priced.hikerapiKrw!), 28); // 20 × $0.001 × 1400
  assert.equal(priced.totalIncomplete, false);
});

test('월 상한(₩30,000) 대비 비율', () => {
  const c = estimateMonthlyCost({ ...month, claudeInputTokens: 0, claudeOutputTokens: 42_857_143 });
  assert.ok(Math.abs(c.budgetRatio - 1) < 0.001);
});

test('수입 시뮬레이션: 기대값, 전환율은 0~100%로 자름', () => {
  const r = simulateRevenue({ baseUsers: 100, starterRatePct: 5, premiumRatePct: 1 });
  assert.equal(r.starterSubscribers, 5);
  assert.equal(r.premiumSubscribers, 1);
  assert.equal(r.revenueKrw, 5 * 2900 + 6900);
  assert.equal(simulateRevenue({ baseUsers: 10, starterRatePct: 500, premiumRatePct: -3 }).revenueKrw, 10 * 2900);
  assert.equal(simulateRevenue({ baseUsers: Number.NaN, starterRatePct: 5, premiumRatePct: 1 }).revenueKrw, 0);
});

test('입력·표시 형식', () => {
  assert.equal(parsePercentInput('5%'), 5);
  assert.equal(parsePercentInput('2.5'), 2.5);
  assert.equal(parsePercentInput('abc'), 0);
  assert.equal(parsePercentInput('120'), 100);
  assert.equal(formatInt(1234567.4), '1,234,567');
  assert.equal(formatKrw(1926), '₩1,926');
  assert.equal(formatKrw(-1500), '-₩1,500');
  assert.equal(formatKrw(null), '₩—');
  assert.equal(formatRatio(0.374), '37%');
  assert.equal(formatRatio(0.004), '0.4%');
  assert.equal(formatRatio(0), '0%');
  assert.equal(formatTokens(1_234_567), '1.23M');
  assert.equal(formatTokens(4100), '4.1K');
  assert.equal(formatMonthDay('2026-12-01'), '12/01');
  assert.equal(formatMonthDay('2026-11-30T02:00:00+00:00'), '11/30');
  assert.equal(formatMonthDay(null), null);
});

test('RPC 행 파싱: bigint 문자열 허용, 형식이 어긋난 행은 버림', () => {
  assert.equal(num('12'), 12);
  assert.equal(num(null), 0);
  const users = toAdminUsers([
    { user_id: 'u1', nickname: '관리자', email_masked: 'ki***@kakao.com', role: 'super_admin', created_at: '2026-11-28T00:00:00Z', last_sign_in_at: null, post_count: '3', place_count: 5, analyses_30d: 2 },
    { nickname: 'ID 없음' },
    'x',
  ]);
  assert.equal(users.length, 1);
  assert.equal(users[0].isSuperAdmin, true);
  assert.equal(users[0].postCount, 3);
  assert.equal(users[0].lastSignInAt, null);
  assert.equal(toOverview([])?.totalUsers, undefined);
  assert.equal(toOverview([{ total_users: 3, global_quota_used_today: null }])?.globalQuotaUsedToday, 0);
  assert.equal(toMonthUsage([{ hikerapi_calls_all_time: '120' }])?.hikerapiCallsAllTime, 120);
  assert.equal(toMonthUsage(null), null);
});

test('사용량 합계: 캐시 비율·플랫폼 비율', () => {
  const days = toDailyUsage([
    { day: '2026-11-30', requests: 4, cached: 1, failed: 1, rate_limited: 1, youtube: 2, instagram: 1, tiktok: 1 },
    { day: '2026-12-01', requests: 6, cached: 3, youtube: 6 },
  ]);
  const s = summarizeUsage(days);
  assert.equal(s.requests, 10);
  assert.equal(s.cachedRatio, 0.4);
  assert.equal(s.failed, 1);
  assert.equal(s.rateLimited, 1);
  assert.equal(s.platformShare.youtube, 0.8);
  assert.equal(summarizeUsage([]).cachedRatio, 0);
});

test('오류 문구: 권한 없음·미배포 구분', () => {
  assert.match(adminErrorMessage({ code: '42501', message: 'forbidden' }), /최고 관리자/);
  assert.match(adminErrorMessage({ code: 'PGRST202', message: 'x' }), /배포/);
  assert.equal(adminErrorMessage({ message: 'boom' }), 'boom');
});

test('역할: 알 수 없는 값은 일반, VIP·최고 관리자 구분', () => {
  assert.equal(toRole('vip'), 'vip');
  assert.equal(toRole('super_admin'), 'super_admin');
  assert.equal(toRole('owner'), 'user');
  assert.equal(toRole(null), 'user');
  const [vip] = toAdminUsers([{ user_id: 'u2', role: 'vip' }]);
  assert.equal(vip.role, 'vip');
  assert.equal(vip.isSuperAdmin, false);
});

test('앱에서 바꿀 수 있는 역할: 일반 ↔ VIP만, 본인·최고 관리자는 없음', () => {
  const [user, vip, admin] = toAdminUsers([
    { user_id: 'a', role: 'user' },
    { user_id: 'b', role: 'vip' },
    { user_id: 'c', role: 'super_admin' },
  ]);
  assert.equal(nextRole(user, 'me'), 'vip');
  assert.equal(nextRole(vip, 'me'), 'user');
  assert.equal(nextRole(admin, 'me'), null);
  assert.equal(nextRole(user, 'a'), null);
});

test('역할 변경 오류 문구', () => {
  assert.match(roleChangeErrorMessage({ code: 'P0002' }), /찾지 못했어요/);
  assert.match(roleChangeErrorMessage({ code: '22023' }), /일반·VIP/);
  assert.match(roleChangeErrorMessage({ code: '42501' }), /SQL Editor/);
  assert.equal(roleChangeErrorMessage({ message: 'boom' }), 'boom');
});

// ---- 공개 코스 신고 (admin_list_course_reports)
import { formatReportReasons, toCourseReports } from '../adminData.ts';

test('toCourseReports: 행 → 신고 목록 (bigint 문자열·누락 값 처리)', () => {
  const rows = toCourseReports([
    {
      course_id: 'c1', title: '성수 코스', region: '서울 성동구', nickname: '조용한 여행자 #0001', is_public: true,
      hidden_at: '2026-12-02T01:00:00Z', moderated_at: null, report_count: '3', open_report_count: 3,
      reasons: ['spam', 'privacy'], last_reported_at: '2026-12-02T01:00:00Z',
    },
    { course_id: 'c2', title: null, report_count: 1, reasons: null },
    { title: 'id 없음' },
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    courseId: 'c1', title: '성수 코스', region: '서울 성동구', nickname: '조용한 여행자 #0001', isPublic: true,
    hiddenAt: '2026-12-02T01:00:00Z', reportCount: 3, openReportCount: 3, reasons: ['spam', 'privacy'], lastReportedAt: '2026-12-02T01:00:00Z',
  });
  assert.equal(rows[1].title, '(제목 없음)');
  assert.equal(rows[1].nickname, '익명');
  assert.deepEqual(rows[1].reasons, []);
  assert.deepEqual(toCourseReports(null), []);
});

test('formatReportReasons: 사유 코드 → 한국어', () => {
  assert.equal(formatReportReasons(['spam', 'inappropriate', 'privacy', 'other']), '광고·도배, 부적절한 내용, 개인정보 노출, 기타');
  assert.equal(formatReportReasons(['unknown']), 'unknown');
});
