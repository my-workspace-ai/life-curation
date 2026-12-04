import { useCallback, useState } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { FriendRow, FriendSection } from '@/components/friends/FriendUi';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { PressableScale } from '@/components/PressableScale';
import { authDeps, useSession } from '@/lib/auth';
import type { FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { withNames } from '@/lib/homeNext';
import { whenLabel } from '@/lib/planTime';
import { describePollsFailure, linkPeriod, planName, pollsClient, pollStatus, withPollsAuth, type OwnerPoll, type PollsFailure } from '@/lib/polls';
import { peekInbox } from '@/lib/receivedApi';
import { reachedIds, receivedLine, type Inbox } from '@/lib/receivedPlans';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

const leaveScreen = () => undefined;

/** 보낸 투표와 받은 약속 (/poll). 열 수 없게 된 투표는 서버가 보여 주지 않는다. 받은 약속은 쓸 수 있는 서버에서만 보인다 */
export default function PollListScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  if (session) return <PollList key={session.user.id} />;
  return (
    <View style={[styles.flex, styles.padded]}>
      {session === undefined ? <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" /> : <LoginPrompt path="/poll" body={LOGIN_BODY} />}
    </View>
  );
}

const LOGIN_BODY = '카카오로 로그인하면 보낸 투표와 받은 약속을 볼 수 있어요.';

function PollList() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [polls, setPolls] = useState<OwnerPoll[] | null>(null);
  const [friends, setFriends] = useState<FriendState['friends']>([]);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState<PollsFailure | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    void peekInbox().then(setInbox).catch(() => undefined);
    void friendsApi.state().then((s) => { if (s.ok) setFriends(s.value.friends); }).catch(() => undefined);
    const r = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
    if (r.ok) {
      setPolls(r.polls);
      setError(null);
    } else setError(r);
  }, []);
  useForegroundFocus(load, leaveScreen);
  const needLogin = error?.error.code === 'AUTH_REQUIRED';
  const d = error && !needLogin ? describePollsFailure(error) : null;

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.padded}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={() => {
        setRefreshing(true);
        void load().finally(() => setRefreshing(false));
      }} />}
    >
      {needLogin ? <LoginPrompt path="/poll" body={LOGIN_BODY} onSignedIn={() => void load()} /> : null}
      {d ? (
        <Message tone="error" title={d.title} body={d.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}
      {inbox ? (
        <FriendSection title="받은 약속">
          <FriendRow label="받은 약속" value={receivedLine(inbox)} hint="친구가 보낸 약속과 담은 약속을 봐요" onPress={() => router.push('/poll/received')} />
        </FriendSection>
      ) : null}
      {polls === null && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="보낸 투표 불러오는 중" /> : null}
      {polls?.length === 0 ? (
        <Message title="보낸 투표가 없어요" body="홈에서 가고 싶은 곳을 적고 추천을 받으면 친구에게 투표로 보낼 수 있어요.">
          <Button label="추천 받기" onPress={() => router.push('/poll/new')} />
        </Message>
      ) : null}
      {polls?.map((p) => {
        const line = planRow(p, friends);
        return (
        <PressableScale key={p.id} feedback="card" accessibilityRole="button" accessibilityLabel={`${planName(p)}, ${line}`} onPress={() => router.push(`/poll/${p.id}`)} style={styles.card}>
          <Text style={styles.title} lineBreakStrategyIOS="hangul-word">{planName(p)}</Text>
          <Text style={styles.status}>{line}</Text>
        </PressableScale>
        );
      })}
      {polls && polls.length > 0 ? <Text style={styles.status} lineBreakStrategyIOS="hangul-word">{linkPeriod(polls[0])}</Text> : null}
    </ScrollView>
  );
}

/** 목록 한 줄: 정했으면 날짜, 아니면 투표 상태에 보낸 친구를 추가한다 */
function planRow(p: OwnerPoll, friends: FriendState['friends']): string {
  const decided = p.decided !== null && !p.hidden;
  const names = withNames(reachedIds(p).map((id) => friends.find((f) => f.id === id)?.nickname));
  return [decided ? whenLabel(p.planDate, p.planTime) ?? '날짜 미정' : pollStatus(p), decided ? names : null].filter(Boolean).join(' · ');
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.md },
    card: { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.lg, gap: spacing.xs },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    status: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
