import { useCallback, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

import { Button } from '@/components/Button';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { PollPlaceCard, TextLink } from '@/components/PollPlaceCard';
import { PollPlan } from '@/components/PollPlan';
import { authDeps, useSession } from '@/lib/auth';
import { alertFailure, haptic } from '@/lib/haptics';
import { describePollsFailure, leaders, pollNextStep, pollsClient, pollSeen, pollStatus, pollTitle, linkPeriod, withPollsAuth, type OwnerPoll, type PollOption, type PollsFailure } from '@/lib/polls';
import { refreshPlanReminders } from '@/lib/planReminderSync';
import { shareCancel, sharePoll } from '@/lib/pollShare';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 투표 결과 (/poll/[id]): 득표, 링크 다시 보내기, 정하고 마감, 삭제.
 * 정한 뒤에는 그 곳을 맨 위에 두고 지금 할 일 하나를 보여 준다 (components/PollPlan).
 */
export default function PollScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  if (session) return <Poll key={`${session.user.id}:${id}`} id={id} userId={session.user.id} />;
  return (
    <View style={[styles.flex, styles.padded]}>
      {session === undefined ? <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" /> : <LoginPrompt path={`/poll/${id}`} body={LOGIN_BODY} />}
    </View>
  );
}

const LOGIN_BODY = '카카오로 로그인하면 이 투표를 이어서 볼 수 있어요.';

function Poll({ id, userId }: { id: string; userId: string }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [poll, setPoll] = useState<OwnerPoll | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<PollsFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [drafting, setDrafting] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  /** 초안을 열면 위의 카드가 접히므로 처음부터 보이게 한다 */
  const openDraft = useCallback((open: boolean) => {
    setDrafting((before) => {
      if (open && !before) requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: false }));
      return open;
    });
  }, []);
  /** 처리하는 동안 화면을 떠났으면 이동하거나 알리지 않는다 */
  const visible = useRef(true);
  /** 늦게 도착한 목록이 방금 마감한 결과를 덮어쓰지 않게 하는 요청 번호 */
  const turn = useRef(0);

  const load = useCallback(async () => {
    visible.current = true;
    const mine = ++turn.current;
    const r = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
    if (mine !== turn.current) return;
    if (!r.ok) {
      setError(r);
      return;
    }
    setError(null);
    const found = r.polls.find((p) => p.id === id) ?? null;
    setPoll(found);
    setGone(found === null);
  }, [id]);
  /** 코스를 붙인 결과. 앞서 읽던 목록이 덮어쓰지 않게 한다 */
  const takePoll = useCallback((p: OwnerPoll) => {
    turn.current += 1;
    setPoll(p);
  }, []);
  const reload = useCallback(() => void load(), [load]);
  const leaveScreen = useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []);
  useForegroundFocus(load, leaveScreen);

  const decided = poll?.options.find((o) => o.position === poll.decided) ?? null;

  const showFailure = (f: PollsFailure) => {
    if (!visible.current) return;
    if (f.error.code === 'AUTH_REQUIRED') return setError(f);
    const d = describePollsFailure(f);
    alertFailure(d.title, d.message);
    void load();
  };

  /** 정해 두었던 곳을 바꿨는지 */
  const [changed, setChanged] = useState(false);
  const apply = async (run: (token: string | null) => Promise<{ ok: true; poll: OwnerPoll } | PollsFailure>) => {
    setBusy(true);
    const r = await withPollsAuth(run, authDeps);
    turn.current += 1;
    setBusy(false);
    if (!r.ok) return showFailure(r);
    haptic('success');
    setError(null);
    if (poll && poll.decided !== null && r.poll.decided !== null && r.poll.decided !== poll.decided) setChanged(true);
    setPoll(r.poll);
    refreshPlanReminders();
  };
  const close = (position: number | null) => apply((t) => pollsClient.close(id, position, t));

  const confirmReset = () => {
    Alert.alert('투표를 초기화할까요?', '지금까지 받은 표를 모두 지워요. 친구들은 같은 링크에서 다시 투표할 수 있어요.', [
      { text: '취소', style: 'cancel' },
      { text: '초기화', style: 'destructive', onPress: () => void apply((t) => pollsClient.reset(id, t)) },
    ]);
  };

  const confirmReopen = () => {
    Alert.alert('링크를 다시 열까요?', '공개하면 안 되는 주소나 이름이 없는지 확인해 주세요. 다시 열기는 한 번만 할 수 있어요.', [
      { text: '취소', style: 'cancel' },
      { text: '다시 열기', onPress: () => void apply((t) => pollsClient.reopen(id, t)) },
    ]);
  };

  const confirmClose = (o: PollOption | null) => {
    const already = poll?.closed === true;
    // 마감한 뒤에 정한 곳을 바꾸는 것은 다시 바꿀 수 있어 묻지 않는다. 친구가 보는 코스가 빠질 때만 묻는다
    if (o && already && !poll?.courseId) {
      void close(o.position);
      return;
    }
    Alert.alert(
      o ? `'${o.place_name}', 여기로 정할까요?` : '투표를 마감할까요?',
      already ? '투표 링크에 보이던 코스는 빠져요.' : '마감하면 더 투표할 수 없고, 투표 링크에서 결과를 볼 수 있어요.',
      [{ text: '취소', style: 'cancel' }, { text: o ? '정하기' : '마감하기', onPress: () => void close(o?.position ?? null) }],
    );
  };

  const remove = () => {
    if (!poll) return;
    const seen = pollSeen(poll);
    const run = async (tell: boolean) => {
      setBusy(true);
      const r = await withPollsAuth((t) => pollsClient.remove(id, t), authDeps);
      setBusy(false);
      if (!r.ok && r.error.code !== 'NOT_FOUND') return showFailure(r);
      refreshPlanReminders();
      if (!visible.current) return;
      if (tell) await shareCancel(poll);
      if (!visible.current) return;
      if (router.canGoBack()) router.back();
      else router.replace('/poll');
    };
    Alert.alert('투표를 삭제할까요?', `투표 링크가 바로 닫히고 결과도 지워져요.${seen ? ' 친구가 보던 약속도 닫혀요.' : ''} 되돌릴 수 없어요.`, [
      { text: '취소', style: 'cancel' },
      ...(seen ? [{ text: '삭제하고 친구에게 알리기', style: 'destructive' as const, onPress: () => void run(true) }] : []),
      { text: '삭제', style: 'destructive', onPress: () => void run(false) },
    ]);
  };

  const needLogin = error?.error.code === 'AUTH_REQUIRED';
  const d = error && !needLogin ? describePollsFailure(error) : null;
  const top = poll ? new Set(leaders(poll.options).map((o) => o.position)) : new Set<number>();
  const others = poll?.options.filter((o) => o.position !== decided?.position) ?? [];
  const nextStep = poll && !decided ? pollNextStep(poll) : null;
  const card = (o: PollOption) => (
    <PollPlaceCard
      key={o.position}
      place={o}
      highlighted={poll?.decided === o.position}
      badge={poll?.decided === o.position ? '여기로 정했어요' : undefined}
      line={`${o.votes}표${top.has(o.position) ? ' · 가장 많이 골랐어요' : ''}`}
    >
      {poll?.decided !== o.position ? <TextLink label="여기로 정하기" a11y={`${o.place_name}, 여기로 정하기`} disabled={busy} onPress={() => confirmClose(o)} /> : null}
    </PollPlaceCard>
  );

  return (
    <ScrollView
      ref={scroll}
      style={styles.flex}
      contentContainerStyle={styles.padded}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={() => {
        setRefreshing(true);
        void load().finally(() => setRefreshing(false));
      }} />}
    >
      {needLogin ? <LoginPrompt path={`/poll/${id}`} body={LOGIN_BODY} onSignedIn={() => void load()} /> : null}
      {d ? (
        <Message tone="error" title={d.title} body={d.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}
      {gone ? <Message title="볼 수 없는 투표예요" body={`기간이 지났거나 삭제한 투표예요. ${linkPeriod()} 코스로 저장한 약속은 코스 탭에 남아 있어요.`}><Button label="투표와 약속 보기" variant="secondary" onPress={() => router.replace('/poll')} /></Message> : null}
      {!poll && !gone && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="투표 불러오는 중" /> : null}
      {poll ? (
        <>
          <View style={styles.head}>
            <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{pollTitle(poll)}</Text>
            <Text style={styles.status} accessibilityLiveRegion="polite">{pollStatus(poll)}</Text>
            {nextStep ? <Text style={styles.status} lineBreakStrategyIOS="hangul-word">{nextStep}</Text> : null}
          </View>
          {poll.hidden ? (
            <Message title="링크를 닫았어요" body="개인 정보가 보인다는 신고나 여러 건의 신고를 받았어요. 친구들은 이 투표를 볼 수 없어요.">
              {poll.canReopen ? <Button label="다시 열기" variant="secondary" onPress={confirmReopen} disabled={busy} /> : null}
            </Message>
          ) : null}
          {poll.removed > 0 ? <Text style={styles.status}>저장한 장소를 지우거나 고쳐서 후보 {poll.removed}곳이 투표에서 빠졌어요.</Text> : null}
          {!poll.closed && !poll.hidden ? <Button label="링크 보내기" onPress={() => void sharePoll(poll)} disabled={busy || poll.shareUrl === null} accessibilityHint="카카오톡 같은 앱으로 투표 링크를 공유해요" /> : null}
          {decided ? (
            <>
              {drafting ? null : card(decided)}
              <PollPlan key={`${userId}:${decided.position}`} poll={poll} decided={decided} userId={userId} changed={changed} onPoll={takePoll} onReload={reload} onOpenDraft={openDraft} />
              {others.length > 0 && !drafting ? <Text style={styles.nextTitle} accessibilityRole="header">다른 후보</Text> : null}
            </>
          ) : null}
          {drafting ? null : others.map(card)}
          {!poll.closed ? <Button label="정하지 않고 마감하기" variant="secondary" onPress={() => confirmClose(null)} disabled={busy} /> : null}
          {!poll.closed && poll.voters > 0 ? <Button label="투표 초기화" variant="secondary" onPress={confirmReset} disabled={busy} accessibilityHint="받은 표를 모두 지우고 다시 투표를 받아요" /> : null}
          {drafting ? null : <Button label="투표 삭제" variant="secondary" onPress={remove} disabled={busy} />}
        </>
      ) : null}
    </ScrollView>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    head: { gap: spacing.xs },
    title: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    nextTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    status: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
