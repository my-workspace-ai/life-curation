import { useCallback, useState } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Message } from '@/components/Message';
import { PressableScale } from '@/components/PressableScale';
import { authDeps } from '@/lib/auth';
import { describePollsFailure, pollsClient, pollStatus, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

const leaveScreen = () => undefined;

/** 보낸 투표 목록 (/poll). 만든 지 14일이 지난 투표는 보여 주지 않고 순차 삭제한다 */
export default function PollListScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [polls, setPolls] = useState<OwnerPoll[] | null>(null);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const r = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
    if (r.ok) {
      setPolls(r.polls);
      setError(null);
    } else setError(describePollsFailure(r));
  }, []);
  useForegroundFocus(load, leaveScreen);

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.padded}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={() => {
        setRefreshing(true);
        void load().finally(() => setRefreshing(false));
      }} />}
    >
      {error ? (
        <Message tone="error" title={error.title} body={error.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}
      {polls === null && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="보낸 투표 불러오는 중" /> : null}
      {polls?.length === 0 ? (
        <Message title="보낸 투표가 없어요" body="홈에서 가고 싶은 곳을 적고 추천을 받으면 친구에게 투표로 보낼 수 있어요.">
          <Button label="추천 받기" onPress={() => router.push('/poll/new')} />
        </Message>
      ) : null}
      {polls?.map((p) => (
        <PressableScale key={p.id} feedback="card" accessibilityRole="button" accessibilityLabel={`${p.title}, ${pollStatus(p)}`} onPress={() => router.push(`/poll/${p.id}`)} style={styles.card}>
          <Text style={styles.title} lineBreakStrategyIOS="hangul-word">{p.title}</Text>
          <Text style={styles.status}>{pollStatus(p)}</Text>
        </PressableScale>
      ))}
    </ScrollView>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.md },
    card: { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.lg, gap: spacing.xs },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    status: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
