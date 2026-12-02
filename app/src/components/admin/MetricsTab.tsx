/**
 * 관리자 "지표" 탭: 저장한 곳이 실제 방문으로 이어지는지 보여 준다 (북극성 지표).
 * 데이터: admin_core_metrics() (최고 관리자 본인 데이터 제외). 정의: docs/product/admin.md 2절.
 */
import { Text, View } from 'react-native';

import { HBar, Kpi, LoadGate, Note, Row, Section, makeAdminStyles, useAdminLoad } from '@/components/admin/AdminParts';
import { formatInt } from '@/lib/adminCost';
import { REMINDER_CHANNEL_LABEL, barRatios, courseFunnel, formatPercent, rate, shortDate, type CoreMetrics } from '@/lib/adminInsights';
import { loadCoreMetrics } from '@/lib/adminInsightsApi';
import { useThemedStyles } from '@/theme/useTheme';

export function MetricsTab({ refreshKey }: { refreshKey: number }) {
  const { data, error } = useAdminLoad(loadCoreMetrics, refreshKey);
  return (
    <LoadGate data={data} error={error} title="지표를 불러오지 못했어요">
      {(m) => (m ? <Metrics m={m} /> : <Note>지표 응답이 비어 있어요.</Note>)}
    </LoadGate>
  );
}

function Metrics({ m }: { m: CoreMetrics }) {
  const styles = useThemedStyles(makeAdminStyles);
  const v = m.visit;
  const dayRatios = barRatios(m.visitDays.buckets.map((b) => b.count));
  const wauRatios = barRatios(m.wau.map((w) => w.users));
  const funnel = courseFunnel(m.course);

  return (
    <>
      <View style={styles.kpis}>
        <Kpi value={formatPercent(rate(v.visited, v.places))} label="저장 → 가 봤어요" />
        <Kpi value={formatPercent(rate(v.maturedVisited30d, v.maturedPlaces))} label="저장 후 30일 안 방문" />
        <Kpi value={formatInt(m.wauNow)} label="최근 7일 활성 회원" />
      </View>

      <Section title="저장 → 가 봤어요">
        <Row title="전체" sub={`저장 ${formatInt(v.places)}곳 중 가 봤어요 ${formatInt(v.visited)}곳`} value={formatPercent(rate(v.visited, v.places))} strong />
        <Row
          title="최근 30일 저장분"
          sub={`${formatInt(v.recentPlaces)}곳 중 ${formatInt(v.recentVisited)}곳 · 아직 진행 중이라 낮게 나와요`}
          value={formatPercent(rate(v.recentVisited, v.recentPlaces))}
        />
        <Row
          title="30~90일 전 저장분의 30일 안 방문"
          sub={`${formatInt(v.maturedPlaces)}곳 중 ${formatInt(v.maturedVisited30d)}곳 · 비교 기준으로 쓰는 값`}
          value={formatPercent(rate(v.maturedVisited30d, v.maturedPlaces))}
        />
      </Section>

      <Section title="저장 후 방문까지 걸린 일수" tag={m.visitDays.medianDays === null ? undefined : `중앙값 ${Math.round(m.visitDays.medianDays)}일`}>
        {m.visitDays.buckets.map((b, i) => (
          <HBar key={b.label} label={b.label} value={`${formatInt(b.count)}곳`} ratio={dayRatios[i]} />
        ))}
      </Section>

      <Section title="주간 활성 회원" tag="KST 월요일 시작">
        <View style={styles.bars} accessible accessibilityLabel={`주간 활성 회원 ${m.wau.map((w) => `${shortDate(w.weekStart)} ${w.users}명`).join(', ')}`}>
          {m.wau.map((w, i) => (
            <View key={w.weekStart} style={styles.barCol}>
              <View style={[styles.bar, { height: `${Math.round(wauRatios[i] * 100)}%` }]} />
            </View>
          ))}
        </View>
        <View style={styles.barLabels}>
          {m.wau.map((w) => (
            <Text key={w.weekStart} style={styles.barLabel}>
              {w.users}
            </Text>
          ))}
        </View>
        <View style={styles.barLabels}>
          {m.wau.map((w) => (
            <Text key={w.weekStart} style={styles.barLabel}>
              {shortDate(w.weekStart)}
            </Text>
          ))}
        </View>
        <Note>활동 = 분석 요청, 장소 저장, 가 봤어요, 리마인드 노출, 코스 만들기, 후기 쓰기</Note>
      </Section>

      <Section title="리마인드 노출 → 방문" tag="최근 90일 · 14일 안">
        {m.reminders.length === 0 ? (
          <Note>아직 서버에 남은 리마인드 노출이 없어요. 이 기능이 들어간 앱 버전부터 쌓여요.</Note>
        ) : (
          m.reminders.map((r) => (
            <Row
              key={r.channel}
              title={REMINDER_CHANNEL_LABEL[r.channel]}
              sub={`14일이 지난 노출 ${formatInt(r.matured)}곳 중 14일 안 가 봤어요 ${formatInt(r.maturedVisited)}곳 · 아직 진행 중 ${formatInt(r.inProgress)}곳`}
              value={formatPercent(rate(r.maturedVisited, r.matured))}
            />
          ))
        )}
      </Section>

      <Section title="코스 퍼널" tag="최근 90일에 만든 코스">
        {funnel.map((s, i) => (
          <Row
            key={s.label}
            title={s.label}
            sub={i === 0 ? null : `처음 대비 ${formatPercent(s.ofFirst)} · 앞 단계 대비 ${formatPercent(s.ofPrev)}`}
            value={`${formatInt(s.count)}개`}
            strong={i === 0}
          />
        ))}
        <Note>도착 알림은 기기 안에서 보내져 서버가 발송을 알 수 없어요. 알림을 눌러 연 경우만 세요.</Note>
      </Section>
      <Note>장소를 지우면 기록도 함께 사라져서 전환율이 실제보다 높게 나올 수 있어요.</Note>
      <Note>최고 관리자 본인의 데이터는 빼고 계산해요.</Note>
    </>
  );
}
