/**
 * 관리자 "실패" 탭: 플랫폼별 분석 실패율과 실패 코드, 장소 0개 결과, 저장분 중 좌표 없는 장소와 장소 0개 게시물.
 * 데이터: admin_failure_insights(). 응답에 회원 식별자가 없고, 좌표 없는 장소는 AI가 추출한 장소만 들어 있다 (직접 넣은 장소 제외).
 */
import { Linking, Text, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { Kpi, LoadGate, Note, Row, Section, makeAdminStyles, useAdminLoad } from '@/components/admin/AdminParts';
import { formatInt } from '@/lib/adminCost';
import { formatMonthDay } from '@/lib/adminData';
import { FAILURE_CODE_LABEL, PLATFORM_LABEL, formatPercent, rate, totalFailure, type FailureInsights } from '@/lib/adminInsights';
import { loadFailureInsights } from '@/lib/adminInsightsApi';
import { useThemedStyles } from '@/theme/useTheme';

export function FailuresTab({ refreshKey }: { refreshKey: number }) {
  const { data, error } = useAdminLoad(loadFailureInsights, refreshKey);
  return (
    <LoadGate data={data} error={error} title="분석 실패 현황을 불러오지 못했어요">
      {(f) => (f ? <Failures f={f} /> : <Note>응답이 비어 있어요.</Note>)}
    </LoadGate>
  );
}

function Failures({ f }: { f: FailureInsights }) {
  const styles = useThemedStyles(makeAdminStyles);
  const total = totalFailure(f.platforms);
  const s = f.saved;
  return (
    <>
      <View style={styles.kpis}>
        <Kpi value={formatPercent(rate(total.failed, total.requests))} label={`분석 실패율 (${f.days}일)`} />
        <Kpi value={formatPercent(rate(total.zeroPlaces, total.ok))} label="성공 중 장소 0개" />
        <Kpi value={formatPercent(rate(s.aiNoCoords, s.aiPlaces))} label="저장 장소 좌표 없음" />
      </View>

      <Section title="플랫폼별" tag={`최근 ${f.days}일 · 새로 분석한 요청`}>
        {f.platforms.length === 0 ? (
          <Note>이 기간에 새로 분석한 요청이 없어요.</Note>
        ) : (
          f.platforms.map((p) => (
            <Row
              key={p.platform}
              title={PLATFORM_LABEL[p.platform] ?? p.platform}
              sub={`요청 ${formatInt(p.requests)} · 실패 ${formatInt(p.failed)} · 장소 0개 ${formatInt(p.zeroPlaces)} (${formatPercent(rate(p.zeroPlaces, p.ok))})`}
              value={formatPercent(rate(p.failed, p.requests))}
            />
          ))
        )}
        <Note>캐시·저장분 응답, 호출 제한(429), 로그인 토큰 오류는 분석 실패가 아니라서 빼요.</Note>
      </Section>

      {f.codes.length > 0 ? (
        <Section title="실패 코드">
          {f.codes.map((c) => (
            <Row
              key={`${c.platform}-${c.code}`}
              title={`${PLATFORM_LABEL[c.platform] ?? c.platform} · ${FAILURE_CODE_LABEL[c.code] ?? c.code}`}
              sub={c.code}
              value={`${formatInt(c.count)}건`}
            />
          ))}
        </Section>
      ) : null}

      <Section title="저장된 데이터" tag="로그인 회원 저장분">
        <Row title="장소 0개로 저장된 게시물" sub={`게시물 ${formatInt(s.posts)}개 중`} value={`${formatInt(s.emptyPosts)}개 (${formatPercent(rate(s.emptyPosts, s.posts))})`} />
        <Row title="좌표 없는 장소 (AI 추출)" sub={`AI가 뽑은 장소 ${formatInt(s.aiPlaces)}곳 중`} value={`${formatInt(s.aiNoCoords)}곳 (${formatPercent(rate(s.aiNoCoords, s.aiPlaces))})`} />
        <Row title="주소도 좌표도 없는 장소" value={`${formatInt(s.aiNoAddressNoCoords)}곳`} />
      </Section>

      <ItemList
        title="좌표 없는 장소"
        empty="좌표 없는 장소가 없어요."
        items={f.unlocated.map((u) => ({
          title: u.placeName,
          meta: [u.platform ? PLATFORM_LABEL[u.platform] ?? u.platform : null, u.category, u.address ?? '주소 없음', formatMonthDay(u.createdAt)],
          excerpt: u.captionExcerpt,
          url: u.sourceUrl,
        }))}
      />
      <ItemList
        title="장소 0개 게시물"
        empty="장소 없이 저장된 게시물이 없어요."
        items={f.emptyPosts.map((p) => ({
          title: p.platform ? PLATFORM_LABEL[p.platform] ?? p.platform : '게시물',
          meta: [formatMonthDay(p.createdAt)],
          excerpt: p.captionExcerpt,
          url: p.sourceUrl,
        }))}
      />
      <Note>
        목록은 회원 계정에 이미 저장된 게시물·장소에서 최근 것만 보여 줘요. 누가 저장했는지는 보이지 않고, 캡션은 앞 200자만 보여요.
        분석 품질을 고치는 데만 써요.
      </Note>
    </>
  );
}

type Item = { title: string; meta: (string | null)[]; excerpt: string | null; url: string | null };

function ItemList({ title, empty, items }: { title: string; empty: string; items: Item[] }) {
  const styles = useThemedStyles(makeAdminStyles);
  return (
    <Section title={title} tag={`최근 ${items.length}건`}>
      {items.length === 0 ? (
        <Note>{empty}</Note>
      ) : (
        items.map((it, i) => (
          <View key={`${it.url ?? ''}-${i}`} style={styles.row}>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle}>{it.title}</Text>
              <Text style={styles.rowSub}>{it.meta.filter(Boolean).join(' · ')}</Text>
              {it.excerpt ? (
                <Text style={styles.excerpt} numberOfLines={3}>
                  {it.excerpt}
                </Text>
              ) : null}
              {it.url ? (
                <PressableScale feedback="link"
                  accessibilityRole="link"
                  onPress={() => Linking.openURL(it.url!).catch((e) => console.log(`[admin] open failed: ${String(e)}`))}
                  hitSlop={8}
                >
                  <Text style={styles.linkText}>원본 열기</Text>
                </PressableScale>
              ) : null}
            </View>
          </View>
        ))
      )}
    </Section>
  );
}
