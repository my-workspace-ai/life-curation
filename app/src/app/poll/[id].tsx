import { useCallback, useRef, useState } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { AlertOffer } from '@/components/friends/AlertOffer';
import { LinkRow, TextLink as ActionLink } from '@/components/friends/FriendUi';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { PollPlaceCard, TextLink } from '@/components/PollPlaceCard';
import { PollPlan } from '@/components/PollPlan';
import { useSendPlan } from '@/components/SendPlan';
import { authDeps, useSession } from '@/lib/auth';
import { alertFailure, haptic } from '@/lib/haptics';
import { clearPlanDates } from '@/lib/cancelPlan';
import { canCancel, cancelledOption, describePollsFailure, isCancelled, leaders, pollActions, pollNextStep, pollsClient, pollSeen, pollStatus, linkPeriod, planName, upcomingDate, withPollsAuth, type OwnerPoll, type PollOption, type PollsFailure } from '@/lib/polls';
import { refreshPlanReminders } from '@/lib/planReminderSync';
import { shareCancel, sharePoll } from '@/lib/pollShare';
import { uuidParam } from '@/lib/directPlan';
import { whenLabel } from '@/lib/planTime';
import { againIfLost, describePlanFailure } from '@/lib/receivedPlans';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 투표 결과 (/poll/[id]): 득표, 친구나 링크로 보내기, 정하고 마감, 삭제.
 * 주 버튼은 하나만 보여 준다. 투표한 사람이 없으면 보내기, 1위가 한 곳이면 그 카드의 "여기로 정하기"다.
 * 정한 뒤에는 그 곳을 맨 위에 두고 지금 할 일 하나를 보여 준다 (components/PollPlan).
 */
export default function PollScreen() {
  const { id, with: withFriend, date } = useLocalSearchParams<{ id: string; with?: string; date?: string }>();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  if (session) return <Poll key={`${session.user.id}:${id}`} id={id} userId={session.user.id} from={uuidParam(withFriend)} pickingDate={date === '1'} />;
  return (
    <View style={[styles.flex, styles.padded]}>
      {session === undefined ? <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" /> : <LoginPrompt path={`/poll/${id}${date === '1' ? '?date=1' : ''}`} body={LOGIN_BODY} />}
    </View>
  );
}

const LOGIN_BODY = '카카오로 로그인하면 이 투표를 이어서 볼 수 있어요.';

function Poll({ id, userId, from, pickingDate }: { /** 날짜를 다시 잡으러 왔다 */ pickingDate: boolean; id: string; userId: string; /** 이 친구의 화면에서 시작했다 (연결 id) */ from: string | null }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [poll, setPoll] = useState<OwnerPoll | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<PollsFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [drafting, setDrafting] = useState(false);
  /** 보낸 코스의 장소 순서 */
  const [places, setPlaces] = useState<readonly string[]>([]);
  const scroll = useRef<ScrollViewInstance>(null);
  /** 날짜 고르기가 보이게 옮긴다. 사용자가 움직이거나 초안을 열면 멈춘다 */
  const reveal = useRef(pickingDate);
  /** 초안을 열면 위의 카드가 접히므로 처음부터 보이게 한다 */
  const openDraft = useCallback((open: boolean) => {
    if (open) reveal.current = false;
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
  const cancelled = poll !== null && isCancelled(poll);
  const was = poll ? cancelledOption(poll) : null;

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
    // 정한 곳이 바뀌면 앞 약속의 코스 날짜를 비워 예전 날짜에 알림이 오지 않게 한다
    if (poll && poll.decided !== null && r.poll.decided !== poll.decided && !(await clearPlanDates(poll)) && visible.current) {
      alertFailure('코스의 날짜는 비우지 못했어요', '정한 곳은 바꿨어요. 앞 코스의 알림을 받지 않으려면 코스에서 날짜를 비워 주세요.');
    }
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
      already ? '투표 링크에 보이던 코스는 빠져요.' : o && poll?.votePairIds?.length ? '투표를 마감하고, 앱으로 투표를 받은 친구에게도 약속으로 바로 보여요. 이어서 날짜를 고르면 그 친구에게도 바로 보여요.' : '마감하면 더 투표할 수 없고, 투표 링크에서 결과를 볼 수 있어요.',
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
    Alert.alert(poll.direct || cancelled ? '약속을 삭제할까요?' : '투표를 삭제할까요?', `${poll.direct || cancelled ? '약속' : '투표'} 링크가 바로 닫히고 ${poll.direct || cancelled ? '내 목록에서도' : '결과도'} 지워져요.${seen ? ' 친구가 보던 약속도 닫혀요.' : ''} 되돌릴 수 없어요.`, [
      { text: '취소', style: 'cancel' },
      ...(seen ? [{ text: '삭제하고 친구에게 알리기', style: 'destructive' as const, onPress: () => void run(true) }] : []),
      { text: '삭제', style: 'destructive', onPress: () => void run(false) },
    ]);
  };

  /** 약속을 취소한다. 받은 친구에게는 취소된 약속으로 보인다 */
  const cancel = () => {
    if (!poll) return;
    const run = async () => {
      setBusy(true);
      const before = poll;
      const r = await againIfLost(() => withPollsAuth((t) => pollsClient.cancel(id, t), authDeps));
      turn.current += 1;
      setBusy(false);
      if (!r.ok) {
        if (!visible.current) return;
        if (r.error.code === 'AUTH_REQUIRED') return setError(r);
        const d = describePlanFailure(r, { title: '취소했는지 확인하지 못했어요', message: '잠시 뒤 다시 눌러 주세요.' });
        alertFailure(d.title, d.message);
        return void load();
      }
      haptic('destructive');
      setError(null);
      setPoll(r.poll);
      scroll.current?.scrollTo({ y: 0, animated: false });
      // 내 코스는 남기고 날짜만 비워 약속 알림이 오지 않게 한다
      if (!(await clearPlanDates(before)) && visible.current) alertFailure('코스의 날짜는 비우지 못했어요', '약속은 취소했어요. 내 코스의 알림을 받지 않으려면 코스에서 날짜를 비워 주세요.');
      refreshPlanReminders();
    };
    Alert.alert('약속을 취소할까요?', '받은 친구에게 취소된 약속으로 보이고 약속 알림도 사라져요. 내 코스는 날짜만 비우고 남겨 둬요. 되돌릴 수 없어요.', [
      { text: '돌아가기', style: 'cancel' },
      { text: '약속 취소', style: 'destructive', onPress: () => void run() },
    ]);
  };

  const actions = poll ? pollActions(poll) : null;
  const sender = useSendPlan({ poll: poll && poll.decided === null && !poll.closed ? poll : null, onPoll: takePoll, here: () => visible.current, from });
  const sending = useRef(false);
  /** 투표를 친구의 앱이나 링크로 보낸다. 서버가 투표를 보낼 수 없으면 공유 창을 연다 */
  const sendVote = async (linkOnly: boolean) => {
    if (!poll || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const to = linkOnly ? { pairIds: [], link: true } : await sender.choose();
      if (to === null || !visible.current) return;
      let link = to.link;
      if (to.pairIds.length > 0) {
        let refused = false;
        const done = await sender.deliver(poll, to.pairIds, () => { refused = true; });
        if (done === null && !refused) return;
        link = link || refused;
      }
      if (link && visible.current) await sharePoll(poll);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const needLogin = error?.error.code === 'AUTH_REQUIRED';
  const d = error && !needLogin ? describePollsFailure(error) : null;
  const top = poll ? new Set(leaders(poll.options).map((o) => o.position)) : new Set<number>();
  const firstCard = decided ? null : poll?.options.find((o) => o.position === actions?.top) ?? null;
  const others = cancelled ? [] : poll?.options.filter((o) => o.position !== decided?.position && o !== firstCard) ?? [];
  const nextStep = poll && !decided ? pollNextStep(poll) : null;
  const card = (o: PollOption) => (
    <PollPlaceCard
      key={o.position}
      place={o}
      highlighted={poll?.decided === o.position}
      badge={poll?.decided === o.position ? '여기로 정했어요' : undefined}
      line={poll?.direct ? undefined : `${o.votes}표${top.has(o.position) ? ' · 가장 많이 골랐어요' : ''}`}
      footer={actions && (actions.decide === o.position || actions.tied.includes(o.position)) ? (
        <Button label="여기로 정하기" variant={actions.decide === o.position ? 'primary' : 'secondary'} accessibilityLabel={`${o.place_name}, 여기로 정하기`} onPress={() => confirmClose(o)} disabled={busy} />
      ) : null}
    >
      {poll?.decided !== o.position && actions?.decide !== o.position && !actions?.tied.includes(o.position) ? <TextLink label="여기로 정하기" a11y={`${o.place_name}, 여기로 정하기`} disabled={busy} onPress={() => confirmClose(o)} /> : null}
    </PollPlaceCard>
  );

  return (
    <ScrollView
      ref={scroll}
      style={styles.flex}
      contentContainerStyle={styles.padded}
      onScrollBeginDrag={() => { reveal.current = false; }}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={() => {
        setRefreshing(true);
        void load().finally(() => setRefreshing(false));
      }} />}
    >
      {poll?.direct || cancelled ? <Stack.Screen options={{ title: '약속' }} /> : null}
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
            <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{decided && places.length > 1 ? `${places[0]} 외 ${places.length - 1}곳` : planName(poll)}</Text>
            {decided && !poll.hidden ? (
              <Text style={styles.status} accessibilityLiveRegion="polite">{whenLabel(poll.planDate, poll.planTime) ?? '날짜는 아직 정하지 않았어요'}</Text>
            ) : <Text style={styles.status} accessibilityLiveRegion="polite">{pollStatus(poll)}</Text>}
            {nextStep ? <Text style={styles.status} lineBreakStrategyIOS="hangul-word">{nextStep}</Text> : null}
          </View>
          {poll.hidden ? (
            <Message title="링크를 닫았어요" body="개인 정보가 보인다는 신고나 여러 건의 신고를 받았어요. 친구들은 이 투표를 볼 수 없어요.">
              {poll.canReopen ? <Button label="다시 열기" variant="secondary" onPress={confirmReopen} disabled={busy} /> : null}
            </Message>
          ) : null}
          {poll.removed > 0 ? <Text style={styles.status}>저장한 장소를 지우거나 고쳐서 후보 {poll.removed}곳이 투표에서 빠졌어요.</Text> : null}
          {firstCard ? card(firstCard) : null}
          {actions?.send ? (
            sender.looking ? null : sender.toApp ? (
              <View>
                {sender.left ? <Button label="친구에게 보내기" variant={sender.hasSent ? 'secondary' : actions.send} onPress={() => void sendVote(false)} disabled={busy} accessibilityHint="앱 친구를 골라 투표를 보내요" /> : null}
                <LinkRow><ActionLink label="링크 보내기" accessibilityLabel="카카오톡 같은 앱으로 투표 링크 보내기" disabled={busy || poll.shareUrl === null} onPress={() => void sendVote(true)} /></LinkRow>
              </View>
            ) : (
              <Button label="링크 보내기" variant={actions.send} onPress={() => void sendVote(true)} disabled={busy || poll.shareUrl === null} accessibilityHint="카카오톡 같은 앱으로 투표 링크를 공유해요" />
            )
          ) : null}
          {cancelled ? (
            <Message title={[whenLabel(poll.planDate, poll.planTime), was?.place_name].filter(Boolean).join(' · ') || '취소한 약속이에요'} body="앱으로 받은 친구에게는 취소된 약속으로 보여요. 링크로만 받은 친구에게는 따로 알려 주세요.">
              <Button label="취소했다고 알리기" variant="secondary" accessibilityHint="카카오톡 같은 앱으로 취소했다는 글을 보내요" onPress={() => void shareCancel(poll)} disabled={busy} />
            </Message>
          ) : null}
          {decided || cancelled ? null : sender.status(() => void sendVote(false))}
          {decided ? (
            <>
              {drafting ? null : places.length > 1 ? (
                <Card style={styles.course}>
                  <Text style={styles.nextTitle} accessibilityRole="header">같이 갈 코스</Text>
                  {places.map((name, i) => <Text key={`${i}:${name}`} style={styles.stop} lineBreakStrategyIOS="hangul-word">{`${i + 1}. ${name}`}</Text>)}
                </Card>
              ) : card(decided)}
              <View onLayout={(e) => {
                const y = Math.max(0, e.nativeEvent.layout.y - spacing.md);
                if (reveal.current) requestAnimationFrame(() => scroll.current?.scrollTo({ y, animated: false }));
              }}>
                <PollPlan key={`${userId}:${decided.position}`} poll={poll} decided={decided} userId={userId} from={from} changed={changed} pickingDate={pickingDate} onPoll={takePoll} onReload={reload} onOpenDraft={openDraft} onCourse={setPlaces} />
              </View>
              {poll.hidden || drafting || !upcomingDate(poll.planDate ?? null) ? null : <AlertOffer key={userId} userId={userId} place="plan" plan />}
              {others.length > 0 && !drafting ? <Text style={styles.nextTitle} accessibilityRole="header">다른 후보</Text> : null}
            </>
          ) : null}
          {drafting ? null : others.map(card)}
          {drafting ? (canCancel(poll) ? <LinkRow><ActionLink label="약속 취소" danger onPress={cancel} disabled={busy} /></LinkRow> : null) : (
            <LinkRow>
              {!poll.closed ? <ActionLink label="정하지 않고 마감하기" onPress={() => confirmClose(null)} disabled={busy} /> : null}
              {!poll.closed && poll.voters > 0 ? <ActionLink label="투표 초기화" accessibilityLabel="투표 초기화, 받은 표를 모두 지워요" onPress={confirmReset} disabled={busy} /> : null}
              {canCancel(poll) ? <ActionLink label="약속 취소" danger onPress={cancel} disabled={busy} /> : <ActionLink label={poll.direct || cancelled ? '약속 삭제' : '투표 삭제'} danger onPress={remove} disabled={busy} />}
            </LinkRow>
          )}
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
    course: { gap: spacing.sm, padding: spacing.lg },
    stop: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textPrimary },
    status: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
