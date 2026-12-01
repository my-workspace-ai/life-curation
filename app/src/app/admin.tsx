import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Message } from '@/components/Message';
import { useSession } from '@/lib/auth';
import { USAGE_DAYS, USERS_PAGE, loadAdminDashboard, useIsSuperAdmin, type AdminDashboard } from '@/lib/admin';
import {
  COST_RATES,
  PLAN_PRICES_KRW,
  estimateMonthlyCost,
  formatInt,
  formatKrw,
  formatRatio,
  formatTokens,
  parsePercentInput,
  simulateRevenue,
} from '@/lib/adminCost';
import { formatMonthDay, summarizeUsage, type AdminUser, type DailyUsage } from '@/lib/adminData';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

type Tab = 'users' | 'usage' | 'money';
const TABS: { id: Tab; label: string }[] = [
  { id: 'users', label: '회원' },
  { id: 'usage', label: '사용' },
  { id: 'money', label: '비용·수입' },
];

/**
 * 관리자 화면 (최고 관리자만): 회원 목록 / 사용 현황 / 비용 추정·수입 시뮬레이션.
 * 데이터는 security definer RPC(admin_*)로만 읽고, DB가 매 호출마다 역할을 검사한다 (lib/admin.ts).
 */
export default function AdminPage() {
  const session = useSession();
  const isAdmin = useIsSuperAdmin(session);
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  if (session === undefined || isAdmin === undefined) {
    return (
      <View style={[styles.flex, styles.centerFill]}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="권한 확인 중" />
      </View>
    );
  }
  if (!isAdmin) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Message title="최고 관리자만 볼 수 있어요" body="관리자 계정으로 로그인했는지 확인하세요." />
      </View>
    );
  }
  return <Dashboard />;
}

function Dashboard() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [tab, setTab] = useState<Tab>('users');
  const [data, setData] = useState<AdminDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const r = await loadAdminDashboard();
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else {
      setError(r.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
    >
      <View style={styles.segment} accessibilityRole="tablist">
        {TABS.map((t) => {
          const on = t.id === tab;
          return (
            <Pressable
              key={t.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => setTab(t.id)}
              style={[styles.segmentItem, on && styles.segmentItemOn]}
            >
              <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{t.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {error ? <Message tone="error" title="관리자 데이터를 불러오지 못했어요" body={error} /> : null}

      {data === null ? (
        error ? null : (
          <View style={styles.centerBlock}>
            <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />
          </View>
        )
      ) : tab === 'users' ? (
        <UsersTab data={data} />
      ) : tab === 'usage' ? (
        <UsageTab data={data} />
      ) : (
        <MoneyTab data={data} />
      )}
    </ScrollView>
  );
}

// ---------------------------------------------------------------- 공통 조각

function Kpi({ value, label }: { value: string; label: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.kpi} accessible accessibilityLabel={`${label} ${value}`}>
      <Text style={styles.kpiValue}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}

function Row({ title, sub, value, strong }: { title: string; sub?: string; value: string; strong?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <Text style={[styles.rowTitle, strong && styles.strong]}>{title}</Text>
        {sub ? <Text style={styles.rowSub}>{sub}</Text> : null}
      </View>
      <Text style={[styles.rowValue, strong && styles.strong]}>{value}</Text>
    </View>
  );
}

function Card({ title, tag, children }: { title?: string; tag?: string; children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.card}>
      {title ? (
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>{title}</Text>
          {tag ? <Text style={styles.tag}>{tag}</Text> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

// ---------------------------------------------------------------- 회원

function UsersTab({ data }: { data: AdminDashboard }) {
  const styles = useThemedStyles(makeStyles);
  const o = data.overview;
  return (
    <>
      <View style={styles.kpis}>
        <Kpi value={formatInt(o?.totalUsers ?? 0)} label="전체 회원" />
        <Kpi value={formatInt(o?.activeUsers30d ?? 0)} label="30일 활성" />
        <Kpi value={`+${formatInt(o?.newUsers7d ?? 0)}`} label="7일 가입" />
      </View>
      <Card>
        {data.users.length === 0 ? <Text style={styles.note}>회원이 없어요.</Text> : data.users.map((u) => <UserRow key={u.userId} user={u} />)}
      </Card>
      <Text style={styles.note}>
        마지막 로그인 순 · 최대 {USERS_PAGE}명 · 저장 게시물 {formatInt(o?.totalPosts ?? 0)}개 · 장소 {formatInt(o?.totalPlaces ?? 0)}곳
      </Text>
    </>
  );
}

function UserRow({ user }: { user: AdminUser }) {
  const styles = useThemedStyles(makeStyles);
  const joined = formatMonthDay(user.createdAt);
  const seen = formatMonthDay(user.lastSignInAt);
  return (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <View style={styles.inline}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {user.nickname ?? '이름 없음'}
          </Text>
          {user.isSuperAdmin ? <Text style={styles.tag}>super_admin</Text> : null}
        </View>
        <Text style={styles.rowSub} numberOfLines={1}>
          {[user.emailMasked, joined ? `${joined} 가입` : null, seen ? `${seen} 로그인` : null].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <Text style={styles.rowValue}>
        저장 {formatInt(user.postCount)} · 분석 {formatInt(user.analyses30d)}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------- 사용

function UsageTab({ data }: { data: AdminDashboard }) {
  const styles = useThemedStyles(makeStyles);
  const s = useMemo(() => summarizeUsage(data.daily), [data.daily]);
  const today = data.daily.at(-1);
  const globalUsed = data.overview?.globalQuotaUsedToday ?? 0;
  return (
    <>
      <View style={styles.kpis}>
        <Kpi value={formatInt(today?.requests ?? 0)} label="오늘 요청" />
        <Kpi value={formatRatio(s.cachedRatio)} label={`캐시·저장분 (${USAGE_DAYS}일)`} />
        <Kpi value={`${formatInt(s.failed)} · ${formatInt(s.rateLimited)}`} label="실패 · 한도 초과" />
      </View>
      <Card title={`최근 ${USAGE_DAYS}일 요청`}>
        <Bars days={data.daily} />
        <Text style={styles.note}>진한 막대는 새 분석, 연한 막대는 캐시·저장분 응답이에요.</Text>
      </Card>
      <Card title="플랫폼 비율">
        <Row title="YouTube" value={formatRatio(s.platformShare.youtube)} />
        <Row title="Instagram" value={formatRatio(s.platformShare.instagram)} />
        <Row title="TikTok" value={formatRatio(s.platformShare.tiktok)} />
      </Card>
      <Text style={styles.note}>오늘 전체 하루 한도 사용: 캐시 미스 {formatInt(globalUsed)}회. 요청 기록은 관리자 기능 배포 이후부터 쌓여요.</Text>
    </>
  );
}

function Bars({ days }: { days: DailyUsage[] }) {
  const styles = useThemedStyles(makeStyles);
  const max = Math.max(1, ...days.map((d) => d.fresh + d.cached));
  return (
    <View
      style={styles.bars}
      accessible
      accessibilityLabel={days.map((d) => `${formatMonthDay(d.day)} ${d.requests}건`).join(', ')}
    >
      {days.map((d) => (
        <View key={d.day} style={styles.barCol}>
          <View style={styles.barStack}>
            <View style={[styles.barCached, { height: `${(d.cached / max) * 100}%` }]} />
            <View style={[styles.barFresh, { height: `${(d.fresh / max) * 100}%` }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------- 비용·수입

function MoneyTab({ data }: { data: AdminDashboard }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const m = data.month;
  const cost = m ? estimateMonthlyCost(m) : null;
  const baseUsers = data.overview?.activeUsers30d ?? 0;
  const [starter, setStarter] = useState('5');
  const [premium, setPremium] = useState('1');
  const revenue = simulateRevenue({ baseUsers, starterRatePct: parsePercentInput(starter), premiumRatePct: parsePercentInput(premium) });
  const profit = revenue.revenueKrw - (cost?.totalKrw ?? 0);

  return (
    <>
      <Card title="이번 달 비용 추정" tag="가안 단가">
        {m && cost ? (
          <>
            <Row
              title="Claude Haiku 5.5"
              sub={`입력 ${formatTokens(m.claudeInputTokens)} · 출력 ${formatTokens(m.claudeOutputTokens)} 토큰`}
              value={formatKrw(cost.claudeKrw)}
            />
            <Row
              title="HikerAPI (Instagram)"
              sub={`${formatInt(m.hikerapiCalls)}회 · 무료 ${COST_RATES.hikerapiFreeCalls}회 넘은 호출 ${formatInt(cost.hikerapiBillableCalls)}회`}
              value={formatKrw(cost.hikerapiKrw)}
            />
            <Row
              title="YouTube Data API"
              sub={`하루 최대 ${formatInt(m.youtubeUnitsMaxDay)} / ${formatInt(COST_RATES.youtubeDailyFreeUnits)} unit (${formatRatio(cost.youtubeQuotaRatio)})`}
              value={formatKrw(cost.youtubeKrw)}
            />
            <Row title="Supabase Free · Expo" value={formatKrw(0)} />
            <Row title="합계" value={formatKrw(cost.totalKrw) + (cost.totalIncomplete ? ' +α' : '')} strong />
            <Text style={styles.note}>
              환율 1 USD = ₩{formatInt(COST_RATES.usdKrw)} · 월 상한 {formatKrw(COST_RATES.monthlyBudgetKrw)} 대비 {formatRatio(cost.budgetRatio)}
              {cost.totalIncomplete ? ' · HikerAPI 단가가 정해지지 않아 합계에서 뺐어요.' : ''}
            </Text>
          </>
        ) : (
          <Text style={styles.note}>이번 달 기록이 없어요.</Text>
        )}
      </Card>

      <Card title="수입 시뮬레이션" tag="가안">
        <Row title="기준 회원" sub="30일 안에 분석한 로그인 회원" value={`${formatInt(baseUsers)}명`} />
        <RateInput label={`스타터 ${formatKrw(PLAN_PRICES_KRW.starter)} 전환율`} value={starter} onChange={setStarter} />
        <RateInput label={`프리미엄 ${formatKrw(PLAN_PRICES_KRW.premium)} 전환율`} value={premium} onChange={setPremium} />
        <Row
          title="추정 월 수입"
          sub={`구독자 기대값 스타터 ${revenue.starterSubscribers.toFixed(1)} · 프리미엄 ${revenue.premiumSubscribers.toFixed(1)}`}
          value={formatKrw(revenue.revenueKrw)}
        />
        <Row title="추정 월 비용" value={formatKrw(cost?.totalKrw ?? 0)} />
        <View style={styles.row}>
          <Text style={[styles.rowTitle, styles.strong]}>추정 손익</Text>
          <Text style={[styles.rowValue, styles.strong, { color: profit < 0 ? colors.danger : colors.textPrimary }]}>
            {formatKrw(profit)}
          </Text>
        </View>
        <Text style={styles.note}>가안 가격(ADR-021) 기준이에요. 결제는 아직 없고, 스토어 수수료는 정해지지 않아 빼지 않았어요. 전환율은 저장되지 않아요.</Text>
      </Card>
    </>
  );
}

function RateInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>{label}</Text>
      <View style={styles.inline}>
        <TextInput
          value={value}
          onChangeText={onChange}
          keyboardType="decimal-pad"
          accessibilityLabel={`${label} (퍼센트)`}
          style={styles.input}
          maxLength={5}
        />
        <Text style={styles.rowValue}>%</Text>
      </View>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl },
    centerFill: { alignItems: 'center', justifyContent: 'center' },
    centerBlock: { alignItems: 'center', paddingVertical: spacing.xxl },
    content: { padding: spacing.xl, gap: spacing.lg },
    segment: { flexDirection: 'row', gap: spacing.sm },
    segmentItem: { paddingVertical: spacing.sm, paddingHorizontal: spacing.lg, borderRadius: radius.pill, backgroundColor: c.surfaceMuted },
    segmentItemOn: { backgroundColor: c.accent },
    segmentText: { fontSize: fontSize.body, color: c.textSecondary, fontWeight: fontWeight.medium },
    segmentTextOn: { color: c.textOnAccent, fontWeight: fontWeight.semibold },
    kpis: { flexDirection: 'row', gap: spacing.sm },
    kpi: { flex: 1, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
    kpiValue: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    kpiLabel: { fontSize: fontSize.caption, color: c.textTertiary },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    cardHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
    cardTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    tag: {
      fontSize: fontSize.caption,
      color: c.accentOnMuted,
      backgroundColor: c.accentMuted,
      borderRadius: radius.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    rowMain: { flex: 1, gap: 2 },
    inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 1 },
    rowTitle: { fontSize: fontSize.body, color: c.textPrimary, flexShrink: 1 },
    rowSub: { fontSize: fontSize.caption, color: c.textTertiary },
    rowValue: { fontSize: fontSize.body, color: c.textSecondary },
    strong: { fontWeight: fontWeight.bold, color: c.textPrimary },
    note: { fontSize: fontSize.caption, color: c.textTertiary, paddingVertical: spacing.sm, lineHeight: 18 },
    bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 96, paddingVertical: spacing.sm },
    barCol: { flex: 1, height: '100%', justifyContent: 'flex-end' },
    barStack: { height: '100%', justifyContent: 'flex-end' },
    barFresh: { backgroundColor: c.accent, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
    barCached: { backgroundColor: c.accentMuted },
    input: {
      minWidth: 56,
      paddingVertical: spacing.xs,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: c.surfaceMuted,
      color: c.textPrimary,
      fontSize: fontSize.body,
      textAlign: 'right',
    },
  });
