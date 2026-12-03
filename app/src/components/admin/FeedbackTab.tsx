/**
 * 관리자 "의견" 탭: 안 읽은 수, 최신순 목록, 처리함 표시.
 * 응답에 카카오 이름·이메일이 없고 익명 닉네임으로 회원을 구분한다 (docs/product/admin.md).
 */
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { PressableScale } from '@/components/PressableScale';
import { Kpi, LoadGate, Note, Section, makeAdminStyles } from '@/components/admin/AdminParts';
import { formatInt } from '@/lib/adminCost';
import { feedbackMeta, mergeFeedback, toggleFeedback, type FeedbackItem, type FeedbackList } from '@/lib/feedback';
import { FEEDBACK_PAGE, loadFeedback, setFeedbackDone } from '@/lib/feedbackApi';
import { alertFailure } from '@/lib/haptics';
import { fontSize, lineHeight, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

export function FeedbackTab({ refreshKey }: { refreshKey: number }) {
  const styles = useThemedStyles(makeAdminStyles);
  const [list, setList] = useState<FeedbackList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    void loadFeedback(null).then((r) => {
      if (!alive) return;
      if (!r.ok) return setError(r.message);
      setList(r.data);
      setMore(r.data.items.length === FEEDBACK_PAGE);
      setError(null);
    });
    return () => {
      alive = false;
    };
  }, [refreshKey]);

  const onMore = async () => {
    const last = list?.items.at(-1);
    if (!last || loadingMore) return;
    setLoadingMore(true);
    const r = await loadFeedback(last.id);
    setLoadingMore(false);
    if (!r.ok) return alertFailure('의견을 더 불러오지 못했어요', r.message);
    setList((prev) => (prev ? mergeFeedback(prev, r.data) : prev));
    setMore(r.data.items.length === FEEDBACK_PAGE);
  };

  const onToggle = useCallback(async (item: FeedbackItem) => {
    setBusyId(item.id);
    const r = await setFeedbackDone(item.id, !item.done);
    setBusyId(null);
    if (!r.ok) return alertFailure('처리하지 못했어요', r.message);
    if (!r.data) return alertFailure('지워진 의견이에요', '화면을 당겨 새로 고침해 주세요.');
    setList((prev) => (prev ? toggleFeedback(prev, item.id, !item.done) : prev));
  }, []);

  return (
    <LoadGate data={list} error={error} title="의견을 불러오지 못했어요">
      {(l) => (
        <>
          <View style={styles.kpis}>
            <Kpi value={formatInt(l.openCount)} label="안 읽은 의견" />
          </View>
          <Section>
            {l.items.length === 0 ? (
              <Note>받은 의견이 없어요.</Note>
            ) : (
              l.items.map((i) => <FeedbackRow key={i.id} item={i} busy={busyId === i.id} locked={busyId !== null} onToggle={onToggle} />)
            )}
          </Section>
          {more ? <Button label={loadingMore ? '불러오는 중…' : '더 보기'} variant="secondary" disabled={loadingMore} onPress={onMore} /> : null}
          <Note>이름과 이메일은 보이지 않아요. 의견은 180일 뒤에 지워요.</Note>
        </>
      )}
    </LoadGate>
  );
}

function FeedbackRow({ item, busy, locked, onToggle }: { item: FeedbackItem; busy: boolean; locked: boolean; onToggle: (i: FeedbackItem) => void }) {
  const admin = useThemedStyles(makeAdminStyles);
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const meta = feedbackMeta(item);
  return (
    <View style={admin.row}>
      <View style={admin.rowMain}>
        <Text selectable style={[styles.body, item.done && styles.bodyDone]}>
          {item.body}
        </Text>
        <Text style={admin.rowSub}>{`${formatTime(item.createdAt)} · ${item.nickname}`}</Text>
        {meta ? <Text style={admin.rowSub}>{meta}</Text> : null}
      </View>
      <PressableScale
        feedback="chip"
        accessibilityRole="checkbox"
        accessibilityLabel={`처리함, ${item.body.slice(0, 20)}`}
        accessibilityState={{ checked: item.done, busy, disabled: locked }}
        disabled={locked}
        onPress={() => onToggle(item)}
        style={styles.toggle}
      >
        {busy ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="처리 중" />
        ) : (
          <Text style={item.done ? admin.tag : styles.open}>{item.done ? '처리함' : '처리하기'}</Text>
        )}
      </PressableScale>
    </View>
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textPrimary },
    bodyDone: { color: c.textTertiary },
    toggle: { minHeight: size.minTouch, minWidth: size.minTouch, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xs },
    open: { fontSize: fontSize.caption, color: c.accentText },
  });
