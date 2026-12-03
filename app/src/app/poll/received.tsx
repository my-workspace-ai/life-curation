import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Field, FieldGroup, FriendRow, FriendSection, LinkRow, TextLink } from '@/components/friends/FriendUi';
import { FriendLogin } from '@/components/friends/FriendLogin';
import { KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { authDeps, useSession } from '@/lib/auth';
import { SLOT_LABEL } from '@/lib/course';
import { legLabel } from '@/lib/courseMap';
import { alertFailure, haptic } from '@/lib/haptics';
import { clearLoginReturn, putLoginReturn, wizardActive } from '@/lib/onboardingFlow';
import { markOnboardingDone } from '@/lib/onboardingStorage';
import { planSaved, refreshPlanReminders } from '@/lib/planReminderSync';
import { describePollsFailure, pollsClient, upcomingDate, withPollsAuth, type PollsFailure } from '@/lib/polls';
import { noInbox, readInbox } from '@/lib/receivedApi';
import { againIfLost, describePlanFailure, onlyNew, ownPollOf, parsePlanLink, planLine, planToken, planWhen, pollPage, receivedRoute, seesAllNew, shareRoute, waitingShares, type Inbox, type PublicPlan, type PublicStop } from '@/lib/receivedPlans';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 받은 약속 (/poll/received). token 이 있으면 그 약속 하나(주 버튼 "내 약속에 담기"), 없으면 목록이다.
 * 링크로 열어도 자동으로 담지 않는다. 내가 만든 약속의 링크면 그 투표로 보낸다 (docs/product/connected-flow.md 10절).
 */
export default function ReceivedScreen() {
  const params = useLocalSearchParams<{ token?: string | string[]; open?: string }>();
  const userId = useSession()?.user.id;
  const token = planToken(params.token);
  if (params.token !== undefined && token === null) return <BadLink />;
  return token ? <OnePlan key={`${token}:${userId ?? ''}`} token={token} /> : <PlanList key={userId ?? ''} openNew={params.open === 'new'} />;
}

function BadLink() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.flex, styles.padded]}>
      <Message title="약속 링크가 아니에요" body="친구에게 받은 링크를 다시 열어 주세요."><Button label="받은 약속 보기" variant="secondary" onPress={() => router.replace('/poll/received')} /></Message>
    </View>
  );
}

const openUrl = (url: string) => void Linking.openURL(url).catch(() => alertFailure('열지 못했어요'));

function openCourse(courseId: string) {
  void markOnboardingDone();
  if (wizardActive()) {
    router.dismissTo('/');
    router.push(`/course/${courseId}`);
  } else {
    router.replace(`/course/${courseId}`);
  }
}

function OnePlan({ token }: { token: string }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  const signedIn = Boolean(session);
  /** undefined = 읽는 중 */
  const [plan, setPlan] = useState<PublicPlan | null | undefined>(undefined);
  const [failure, setFailure] = useState<PollsFailure | null>(null);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  /** 담을 수 있는 서버인지 확인했다. 확인하지 못하면 담기를 보여 주고 서버가 판단한다 */
  const [ready, setReady] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const visible = useRef(true);
  const turn = useRef(0);
  const path = receivedRoute(token);

  useEffect(() => {
    putLoginReturn(path);
    return () => clearLoginReturn(path);
  }, [path]);

  const load = useCallback(async () => {
    visible.current = true;
    if (session === undefined || running.current) return;
    const mine = ++turn.current;
    const [view, box, polls] = await Promise.all([
      pollsClient.view(token),
      signedIn ? readInbox() : null,
      signedIn ? withPollsAuth((t) => pollsClient.mine(t), authDeps) : null,
    ]);
    if (mine !== turn.current || running.current) return;
    const own = polls?.ok ? ownPollOf(polls.polls, token) : null;
    if (own) return router.replace(`/poll/${own.id}`);
    if (view.ok) setPlan(view.plan);
    else if (view.error.code === 'NOT_FOUND') setPlan(null);
    setFailure(view.ok ? null : view);
    if (box?.ok) {
      setInbox(box.inbox);
      if (seesAllNew(box.inbox, token)) void readInbox(true);
    }
    setUnsupported(box !== null && !box.ok && noInbox(box));
    setReady(true);
  }, [session, signedIn, token]);
  useForegroundFocus(load, useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []));

  const received = inbox?.plans.find((p) => p.token === token) ?? null;
  const share = inbox?.shares?.find((s) => s.token === token) ?? null;
  const courseId = received?.courseId ?? share?.courseId ?? null;
  const again = received !== null && received.changed && received.replaceable;

  const once = async (run: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    turn.current += 1;
    setBusy(true);
    try {
      await run();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const receive = () => once(async () => {
    const r = await againIfLost(() => withPollsAuth((t) => pollsClient.receive(token, again, t), authDeps));
    if (r.ok) {
      haptic('success');
      if (!visible.current) return refreshPlanReminders();
      openCourse(r.courseId);
      // 화면을 옮긴 뒤 다른 저장과 같은 방식으로 알림 권한을 한 번 묻는다
      void planSaved(upcomingDate(plan?.date ?? null));
      return;
    }
    if (!visible.current) return;
    if (r.error.code === 'OWN_POLL') return router.replace(r.error.pollId ? `/poll/${r.error.pollId}` : '/poll');
    const d = describePlanFailure(r, { title: '담았는지 확인하지 못했어요', message: '잠시 뒤 다시 눌러 주세요. 두 번 담기지 않아요.' });
    alertFailure(d.title, d.message);
  }).then(() => { if (visible.current) void load(); });

  const dismiss = () => {
    if (!share) return;
    Alert.alert('받은 목록에서 뺄까요?', '이 약속은 다시 보내도 목록에 나타나지 않아요. 보낸 친구에게는 알리지 않아요.', [
      { text: '취소', style: 'cancel' },
      {
        text: '빼기',
        style: 'destructive',
        onPress: () => void once(async () => {
          const r = await againIfLost(() => withPollsAuth((t) => pollsClient.dismiss(share.shareId, t), authDeps));
          if (!r.ok && r.error.code !== 'NOT_FOUND') {
            const d = describePlanFailure(r, { title: '빼지 못했어요', message: '잠시 뒤 다시 눌러 주세요.' });
            return alertFailure(d.title, d.message);
          }
          haptic('destructive');
          if (!visible.current) return;
          if (router.canGoBack()) router.back();
          else router.replace('/');
        }),
      },
    ]);
  };

  if (!ready || session === undefined) {
    return <View style={[styles.flex, styles.padded]}><ActivityIndicator color={colors.accent} accessibilityLabel="약속 불러오는 중" /></View>;
  }

  const closed = plan === null;
  const voting = plan && !plan.decided;
  const canReceive = plan?.decided === true && plan.date !== undefined && !unsupported;
  const d = failure && !closed ? describePollsFailure(failure) : null;

  // 글자가 커도 장소가 가려지지 않게 버튼만 아래에 고정한다
  const note = again ? '담은 뒤에 약속이 바뀌었어요.'
    : !canReceive || courseId !== null ? null
    : signedIn ? '담으면 내 코스로 저장돼요. 보낸 사람에게는 알리지 않고 링크를 닫아도 남아요.'
    : '로그인하면 이 약속으로 돌아와요. 저절로 담지 않아요.';
  const footer = canReceive && courseId === null ? (
    signedIn ? (
      <Button label={busy ? '담는 중…' : '내 약속에 담기'} onPress={() => void receive()} disabled={busy} />
    ) : (
      <FriendLogin label="카카오로 시작하고 담기" />
    )
  ) : again ? (
    <Button label={busy ? '담는 중…' : '다시 담기'} onPress={() => void receive()} disabled={busy} />
  ) : courseId ? (
    <Button label="코스 보기" onPress={() => openCourse(courseId)} disabled={busy} />
  ) : voting && !plan.closed ? (
    <Button label="투표하러 가기" onPress={() => openUrl(pollPage(token))} accessibilityHint="웹에서 투표 페이지를 열어요" />
  ) : plan && !canReceive && plan.decided ? (
    <Button label="웹에서 보기" onPress={() => openUrl(pollPage(token))} />
  ) : null;

  return (
    <View style={styles.flex}>
      <ScrollView style={styles.flex} contentContainerStyle={styles.padded}>
        {d && !plan ? <Message tone="error" title={d.title} body={d.message}><Button label="다시 시도" variant="secondary" onPress={() => void load()} /></Message> : null}
        {closed ? (
          <Message title="열 수 없는 약속이에요" body={courseId ? '링크는 닫혔지만 담은 코스는 남아 있어요.' : '기간이 지났거나 보낸 사람이 닫은 약속이에요.'}>
            {courseId ? null : <Button label="받은 약속 보기" variant="secondary" onPress={() => router.replace('/poll/received')} />}
          </Message>
        ) : null}
        {plan ? (
          <>
            <View>
              <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{plan.title}</Text>
              <Text style={styles.text}>{plan.decided ? (plan.date === undefined ? '여기로 정했어요' : planWhen(plan.date)) : plan.closed ? '투표가 끝났어요. 아직 갈 곳을 정하지 않았어요.' : '아직 투표하고 있어요. 갈 곳을 정하면 담을 수 있어요.'}</Text>
              {note ? <Text style={styles.small} lineBreakStrategyIOS="hangul-word">{note}</Text> : null}
            </View>
            {plan.stops.length > 0 ? (
              <Card style={styles.card}>
                {plan.stops.map((s, i) => <Stop key={`${i}:${s.name}`} stop={s} index={i} total={plan.stops.length} transport={plan.transport} />)}
              </Card>
            ) : null}
          </>
        ) : null}
        {again ? <LinkRow><TextLink label="담은 코스 보기" onPress={() => courseId && openCourse(courseId)} /></LinkRow> : null}
        {share && share.courseId === null ? <LinkRow><TextLink label="목록에서 빼기" accessibilityLabel="이 약속을 받은 목록에서 빼기" disabled={busy} onPress={dismiss} /></LinkRow> : null}
      </ScrollView>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

function Stop({ stop, index, total, transport }: { stop: PublicStop; index: number; total: number; transport: PublicPlan['transport'] }) {
  const styles = useThemedStyles(makeStyles);
  const meta = [stop.slot && total > 1 ? SLOT_LABEL[stop.slot] : null, stop.category, legLabel(stop.legM, transport)].filter(Boolean).join(' · ');
  return (
    <View style={index > 0 ? styles.next : null}>
      {meta ? <Text style={styles.small}>{meta}</Text> : null}
      <Text style={styles.name} lineBreakStrategyIOS="hangul-word">{total > 1 ? `${index + 1}. ${stop.name}` : stop.name}</Text>
      {stop.address ? <Text style={styles.small}>{stop.address}</Text> : null}
      <LinkRow>
        <TextLink label="네이버 지도" accessibilityLabel={`${stop.name} 네이버 지도에서 보기`} onPress={() => openUrl(stop.naver)} />
        <TextLink label="카카오맵" accessibilityLabel={`${stop.name} 카카오맵에서 보기`} onPress={() => openUrl(stop.kakao)} />
      </LinkRow>
    </View>
  );
}

function PlanList({ openNew }: { openNew: boolean }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  const signedIn = Boolean(session);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState<PollsFailure | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const turn = useRef(0);
  const opened = useRef(false);

  const load = useCallback(async () => {
    if (!signedIn) return;
    const mine = ++turn.current;
    // 새 약속이 하나뿐이면 그 화면이 본 것으로 기록한다
    const direct = openNew && !opened.current;
    const r = await readInbox(!direct);
    if (mine !== turn.current) return;
    if (!r.ok) return setError(r);
    const only = direct ? onlyNew(r.inbox) : null;
    opened.current = true;
    if (only) return router.replace(receivedRoute(only) as never);
    if (direct) void readInbox(true);
    setError(null);
    setInbox(r.inbox);
  }, [signedIn, openNew]);
  useForegroundFocus(load, useCallback(() => { turn.current += 1; }, []));

  if (!session) {
    return (
      <View style={[styles.flex, styles.padded]}>
        {session === undefined ? <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" /> : <LoginPrompt path="/poll/received" body="카카오로 로그인하면 친구가 보낸 약속을 볼 수 있어요." />}
      </View>
    );
  }

  const waiting = waitingShares(inbox);
  const plans = inbox?.plans ?? [];
  const unsupported = error !== null && noInbox(error);
  const d = error ? describePollsFailure(error) : null;
  const go = () => {
    const token = parsePlanLink(text);
    if (!token) return alertFailure('약속 링크가 아니에요', '친구에게 받은 글을 그대로 붙여 넣어 주세요.');
    setText('');
    setPasting(false);
    router.push(receivedRoute(token) as never);
  };
  return (
    <KeyboardFormScroll
      style={styles.flex}
      contentContainerStyle={styles.padded}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={() => {
        setRefreshing(true);
        void load().finally(() => setRefreshing(false));
      }} />}
    >
      {d ? (
        <Message tone={unsupported ? 'neutral' : 'error'} title={unsupported ? '받은 약속을 준비하고 있어요' : d.title} body={unsupported ? '서버 준비가 끝나면 볼 수 있어요. 링크는 웹에서 열 수 있어요.' : d.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}
      {!inbox && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="받은 약속 불러오는 중" /> : null}
      {inbox && waiting.length === 0 && plans.length === 0 ? <Message title="받은 약속이 없어요" body="친구가 약속을 보내거나 받은 링크에서 '내 약속에 담기'를 누르면 여기에 모여요." /> : null}
      {waiting.length > 0 ? (
        <FriendSection title="친구가 보낸 약속">
          {waiting.map((s) => <FriendRow key={s.shareId} label={`${s.isNew ? '새 약속 · ' : s.changed ? '바뀐 약속 · ' : ''}${s.nickname}님 · ${s.title}`} value={planLine(s)} hint="받은 약속을 열어요" onPress={() => router.push(shareRoute(s) as never)} />)}
        </FriendSection>
      ) : null}
      {plans.length > 0 ? (
        <FriendSection title="담은 약속">
          {plans.map((p) => <FriendRow key={p.courseId} label={`${p.changed && p.replaceable ? '바뀐 약속 · ' : ''}${p.title}`} value={planLine(p)} hint={p.changed && p.replaceable ? '바뀐 약속을 보고 다시 담아요' : '코스를 열어요'} onPress={() => router.push((p.changed && p.replaceable ? receivedRoute(p.token) : `/course/${p.courseId}`) as never)} />)}
        </FriendSection>
      ) : null}
      {pasting ? (
        <FieldGroup>
          <Field value={text} onChangeText={setText} placeholder="받은 글이나 링크 붙여 넣기" accessibilityLabel="받은 글이나 링크" returnKeyType="go" onSubmitEditing={go} autoFocus />
          <Button label="약속 열기" variant="secondary" onPress={go} disabled={text.trim() === ''} />
        </FieldGroup>
      ) : (
        <LinkRow><TextLink label="받은 링크로 열기" accessibilityLabel="받은 링크를 붙여 넣어 열기" onPress={() => setPasting(true)} /></LinkRow>
      )}
    </KeyboardFormScroll>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    card: { gap: spacing.md, padding: spacing.lg },
    title: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    text: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    small: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textSecondary },
    name: { fontSize: fontSize.bodyLarge, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    next: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, paddingTop: spacing.md },
    footer: { padding: spacing.xl, paddingTop: spacing.md, gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, backgroundColor: c.background },
  });
