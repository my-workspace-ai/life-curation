/**
 * 관리자 화면 새 탭(지표, 한도, 실패)이 공통으로 사용하는 컴포넌트. 모양은 app/src/app/admin.tsx 의 Kpi·Row·Card 와 같다.
 * admin.tsx 를 고치는 다른 작업과 충돌하지 않도록 새 탭은 이 파일만 사용한다.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { Message } from '@/components/Message';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

export function Kpi({ value, label }: { value: string; label: string }) {
  const styles = useThemedStyles(makeAdminStyles);
  return (
    <View style={styles.kpi} accessible accessibilityLabel={`${label} ${value}`}>
      <Text style={styles.kpiValue}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}

export function Row({ title, sub, value, strong }: { title: string; sub?: string | null; value: string; strong?: boolean }) {
  const styles = useThemedStyles(makeAdminStyles);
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

export function Section({ title, tag, children }: { title?: string; tag?: string; children: ReactNode }) {
  const styles = useThemedStyles(makeAdminStyles);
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

export function Note({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeAdminStyles);
  return <Text style={styles.note}>{children}</Text>;
}

/** 가로 막대 (값 비율 0~1). 라벨·값은 막대 위 한 줄 */
export function HBar({ label, value, ratio }: { label: string; value: string; ratio: number }) {
  const styles = useThemedStyles(makeAdminStyles);
  const width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%` as const;
  return (
    <View style={styles.hbar} accessible accessibilityLabel={`${label} ${value}`}>
      <View style={styles.hbarHead}>
        <Text style={styles.rowTitle}>{label}</Text>
        <Text style={styles.rowValue}>{value}</Text>
      </View>
      <View style={styles.hbarTrack}>
        <View style={[styles.hbarFill, { width }]} />
      </View>
    </View>
  );
}

export function Loading() {
  const styles = useThemedStyles(makeAdminStyles);
  const { colors } = useTheme();
  return (
    <View style={styles.centerBlock}>
      <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />
    </View>
  );
}

type Loaded<T> = { ok: true; data: T } | { ok: false; message: string };

/** 탭 데이터 불러오기: 처음 그릴 때와 refreshKey 가 바뀔 때. reload 는 저장 뒤 다시 읽을 때 */
export function useAdminLoad<T>(load: () => Promise<Loaded<T>>, refreshKey: number) {
  const [state, setState] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  const reload = useCallback(async () => {
    const r = await load();
    setState((prev) => (r.ok ? { data: r.data, error: null } : { data: prev.data, error: r.message }));
  }, [load]);
  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);
  return { ...state, reload };
}

/** 오류·로딩 공통 처리. 데이터가 있으면 children */
export function LoadGate<T>({ data, error, title, children }: { data: T | null; error: string | null; title: string; children: (d: T) => ReactNode }) {
  if (data === null && error) return <Message tone="error" title={title} body={error} />;
  if (data === null) return <Loading />;
  return <>{children(data)}</>;
}

export const makeAdminStyles = (c: Colors) =>
  StyleSheet.create({
    centerBlock: { alignItems: 'center', paddingVertical: spacing.xxl },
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
    rowTitle: { fontSize: fontSize.body, color: c.textPrimary, flexShrink: 1 },
    rowSub: { fontSize: fontSize.caption, color: c.textTertiary },
    rowValue: { fontSize: fontSize.body, color: c.textSecondary },
    strong: { fontWeight: fontWeight.bold, color: c.textPrimary },
    note: { fontSize: fontSize.caption, color: c.textTertiary, paddingVertical: spacing.sm, lineHeight: 18 },
    hbar: { gap: spacing.xs, paddingVertical: spacing.sm },
    hbarHead: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
    hbarTrack: { height: 8, borderRadius: radius.pill, backgroundColor: c.surfaceMuted, overflow: 'hidden' },
    hbarFill: { height: '100%', borderRadius: radius.pill, backgroundColor: c.accent },
    bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 96, paddingVertical: spacing.sm },
    barCol: { flex: 1, height: '100%', justifyContent: 'flex-end', alignItems: 'stretch' },
    bar: { backgroundColor: c.accent, borderTopLeftRadius: 2, borderTopRightRadius: 2, minHeight: 1 },
    barLabels: { flexDirection: 'row', gap: 4 },
    barLabel: { flex: 1, fontSize: fontSize.caption, color: c.textTertiary, textAlign: 'center' },
    warn: {
      backgroundColor: c.dangerMuted,
      borderRadius: radius.md,
      padding: spacing.md,
      gap: spacing.xs,
    },
    warnTitle: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
    warnBody: { fontSize: fontSize.caption, color: c.textPrimary, lineHeight: 18 },
    input: {
      minWidth: 72,
      paddingVertical: spacing.xs,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: c.surfaceMuted,
      color: c.textPrimary,
      fontSize: fontSize.body,
      textAlign: 'right',
    },
    inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 1 },
    linkText: { fontSize: fontSize.caption, color: c.accentOnMuted, fontWeight: fontWeight.medium },
    errorText: { fontSize: fontSize.caption, color: c.danger },
    pressed: { opacity: 0.6 },
    excerpt: { fontSize: fontSize.caption, color: c.textSecondary, lineHeight: 18 },
  });
