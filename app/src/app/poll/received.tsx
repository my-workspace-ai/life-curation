import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { AlertOffer } from '@/components/friends/AlertOffer';
import { Field, FieldGroup, FriendRow, FriendSection, LinkRow, TextLink } from '@/components/friends/FriendUi';
import { FriendLogin } from '@/components/friends/FriendLogin';
import { KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { PollPlaceCard } from '@/components/PollPlaceCard';
import { authDeps, useSession } from '@/lib/auth';
import { SAVED_NOTICE, showsSaved } from '@/lib/connect';
import { connectOffers } from '@/lib/connectStore';
import { SLOT_LABEL } from '@/lib/course';
import { legLabel } from '@/lib/courseMap';
import { alertFailure, haptic } from '@/lib/haptics';
import { clearLoginReturn, putLoginReturn, wizardActive } from '@/lib/onboardingFlow';
import { markOnboardingDone } from '@/lib/onboardingStorage';
import { planSaved, refreshPlanReminders } from '@/lib/planReminderSync';
import { describePollsFailure, newRequestId, pollsClient, upcomingDate, withPollsAuth, type PollsFailure } from '@/lib/polls';
import { noInbox, readInbox } from '@/lib/receivedApi';
import { againIfLost, cancelledBy, cancelledCourseIds, cancelledLine, cancelledOfCourse, closesLabel, describePlanFailure, describeVoteFailure, onlyNew, ownPollOf, parsePlanLink, planChangeLine, planTitle, planToken, planWhen, pollPage, publicTitle, whenLine, receivedRoute, seesAllNew, shareRoute, shownPicks, voteLine, waitingShares, type CancelledPlan, type Inbox, type PublicPlan, type PublicStop } from '@/lib/receivedPlans';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { GUEST, pickVoter } from '@/lib/voters';
import { voters } from '@/lib/votersStore';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 받은 약속과 투표 (/poll/received). token 이 있으면 그것 하나, 없으면 목록이다.
 * 투표 중이면 여기서 고르고 투표한다. 정해지면 같은 화면이 약속(주 버튼 "내 약속에 담기")이 된다.
 * 링크로 열어도 자동으로 담지 않는다. 내가 만든 약속의 링크면 그 투표로 보낸다 (docs/product/connected-flow.md 10절).
 */
export default function ReceivedScreen() {
  const params = useLocalSearchParams<{ token?: string | string[]; open?: string }>();
  const userId = useSession()?.user.id;
  const token = planToken(params.token);
  const guest = useRef<GuestVoter | null>(null);
  if (params.token !== undefined && token === null) return <BadLink />;
  return token ? <OnePlan key={`${token}:${userId ?? ''}`} token={token} guest={guest} /> : <PlanList key={userId ?? ''} openNew={params.open === 'new'} />;
}

/** 이 화면을 로그인하지 않고 보던 동안의 투표 식별자. 이어서 로그인한 회원에게만 한 번 넘긴다 */
interface GuestVoter {
  token: string;
  id: string;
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

function OnePlan({ token, guest }: { token: string; guest: RefObject<GuestVoter | null> }) {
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
  const owner = session?.user.id ?? GUEST;
  /** 투표 식별자. 저장하지 못하면 이 화면을 보는 동안만 쓴다 */
  const voter = useRef<{ id: string; stored: boolean } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState(false);

  const moving = useRef<Promise<unknown>>(Promise.resolve());
  const userId = session?.user.id;
  useEffect(() => {
    const before = guest.current;
    if (!userId || !before) return;
    guest.current = null;
    if (before.token !== token) return;
    voter.current ??= { id: before.id, stored: false };
    moving.current = voters.move(token, userId);
  }, [guest, token, userId]);

  useEffect(() => {
    putLoginReturn(path);
    return () => clearLoginReturn(path);
  }, [path]);

  const load = useCallback(async () => {
    visible.current = true;
    if (session === undefined || running.current) return;
    const mine = ++turn.current;
    await moving.current;
    // 같은 투표의 화면이 쌓여 있거나 앞서 읽지 못했으면 저장된 값이 이 화면의 값과 다를 수 있다
    const found = await voters.find(owner, token);
    if (mine !== turn.current || running.current) return;
    const me = pickVoter(voter.current, found, newRequestId);
    voter.current = me;
    if (session === null) guest.current = { token, id: me.id };
    const [view, box, polls] = await Promise.all([
      pollsClient.view(token, me.id),
      signedIn ? readInbox() : null,
      signedIn ? withPollsAuth((t) => pollsClient.mine(t), authDeps) : null,
    ]);
    if (mine !== turn.current || running.current) return;
    const own = polls?.ok ? ownPollOf(polls.polls, token) : null;
    if (own) return router.replace(`/poll/${own.id}`);
    if (view.ok) {
      setPlan(view.plan);
      // 만든 사람이 초기화했으면 투표하지 않은 것으로 돌린다
      if (me.stored && view.plan.options.length > 0) void voters.mark(owner, token, me.id, view.plan.myVotes.length > 0);
    } else if (view.error.code === 'NOT_FOUND') setPlan(null);
    setFailure(view.ok ? null : view);
    if (box?.ok) {
      setInbox(box.inbox);
      if (seesAllNew(box.inbox, token)) void readInbox(true);
    }
    setUnsupported(box !== null && !box.ok && noInbox(box));
    setReady(true);
  }, [session, signedIn, token, owner, guest]);
  useForegroundFocus(load, useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []));

  const received = inbox?.plans.find((p) => p.token === token) ?? null;
  const share = inbox?.shares?.find((s) => s.token === token) ?? null;
  const voteShare = inbox?.votes?.find((s) => s.token === token) ?? null;
  const retry = useRef(false);
  const courseId = received?.courseId ?? share?.courseId ?? null;
  const again = received !== null && received.changed && received.replaceable;
  const canReceive = plan?.decided === true && plan.date !== undefined && !unsupported;
  /** 담기 버튼과 함께 안내를 보였을 때만 보낸 친구에게 알린다 */
  const notify = signedIn && (again || (canReceive && courseId === null)) && showsSaved(inbox, token);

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
    const r = await againIfLost(() => withPollsAuth((t) => pollsClient.receive(token, again, t, notify), authDeps));
    if (r.ok) {
      if (userId) void connectOffers.put(userId, token);
      haptic('success');
      if (!visible.current) return refreshPlanReminders();
      openCourse(r.courseId);
      // 알림은 코스 화면이 이유와 함께 권한다
      void planSaved(upcomingDate(plan?.date ?? null), false);
      return;
    }
    if (!visible.current) return;
    if (r.error.code === 'OWN_POLL') return router.replace(r.error.pollId ? `/poll/${r.error.pollId}` : '/poll');
    const d = describePlanFailure(r, { title: '담았는지 확인하지 못했어요', message: '잠시 뒤 다시 눌러 주세요. 두 번 담기지 않아요.' });
    alertFailure(d.title, d.message);
  }).then(() => { if (visible.current) void load(); });

  const vote = () => once(async () => {
    if (!voter.current || !plan) return;
    const positions = [...shownPicks(picked, plan.options)];
    if (positions.length === 0) return;
    // 보내기 전에 저장해 응답을 잃어도 같은 사람으로 다시 투표하게 한다
    const claimed = await voters.claim(owner, token, voter.current.id);
    const me = pickVoter(voter.current, claimed, newRequestId);
    voter.current = me;
    if (session === null && visible.current) guest.current = { token, id: me.id };
    const r = await againIfLost(() => pollsClient.vote(token, me.id, positions));
    if (r.ok) {
      if (me.stored) void voters.mark(owner, token, me.id, true);
      haptic('success');
      setPlan(r.plan);
      setFailure(null);
      setEditing(false);
      setPicked(new Set());
      if (visible.current) AccessibilityInfo.announceForAccessibility('투표했어요');
      return;
    }
    if (!visible.current) return;
    const d = describeVoteFailure(r);
    alertFailure(d.title, d.message);
    retry.current = true;
  }).then(() => {
    if (!retry.current) return;
    retry.current = false;
    if (visible.current) void load();
  });

  /** 취소된 약속을 목록에서 뺀다. 잃는 것이 없어 묻지 않는다 */
  const dropCancelled = (c: CancelledPlan) => once(async () => {
    if (!(await dropFromList(c.cancelId))) return;
    if (!visible.current) return;
    if (router.canGoBack()) router.back();
    else router.replace('/');
  });

  const dismiss = () => {
    const item = share ?? voteShare;
    if (!item) return;
    const body = share ? '이 약속은 다시 보내도 목록에 나타나지 않아요. 보낸 친구에게는 알리지 않아요.' : '이 투표는 다시 보내도, 갈 곳을 정한 뒤에도 목록에 나타나지 않아요. 보낸 친구에게는 알리지 않아요.';
    Alert.alert('받은 목록에서 뺄까요?', body, [
      { text: '취소', style: 'cancel' },
      {
        text: '빼기',
        style: 'destructive',
        onPress: () => void once(async () => {
          const r = await againIfLost(() => withPollsAuth((t) => pollsClient.dismiss(item.shareId, t), authDeps));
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
  const cancelled = plan?.cancelled === true;
  const notice = cancelled ? (courseId ? cancelledOfCourse(inbox, courseId) : null) : null;
  const voting = plan !== null && plan !== undefined && !plan.decided && !cancelled;
  const openVote = voting && !plan.closed && plan.options.length > 0;
  const hasVoted = openVote && plan.myVotes.length > 0;
  const picking = openVote && (!hasVoted || editing);
  const picks = plan ? shownPicks(picked, plan.options) : new Set<number>();
  const until = plan ? closesLabel(plan.closesAt) : null;
  const toggle = (n: number) => setPicked((s) => {
    const next = new Set(s);
    if (!next.delete(n)) next.add(n);
    return next;
  });
  const sender = share?.nickname ?? voteShare?.nickname ?? received?.nickname ?? null;
  const moved = again ? planChangeLine(received) : null;
  const status = !plan ? null
    : cancelled ? (notice ? [cancelledLine(notice), cancelledBy(notice.nickname)].filter(Boolean).join(' · ') : '보낸 사람이 이 약속을 취소했어요.')
    : plan.decided ? (plan.date === undefined ? '여기로 정했어요' : planWhen(plan.date, new Date(), plan.time))
    : plan.closed ? '투표가 끝났어요. 정해지면 여기서 약속으로 볼 수 있어요.'
    : hasVoted && !editing ? `투표했어요${plan.voters === null ? '' : ` · ${plan.voters}명 참여`}. 정해지면 여기서 볼 수 있어요.`
    : '가고 싶은 곳을 모두 골라 주세요.';
  const d = failure && !closed ? describePollsFailure(failure) : null;

  // 글자가 커도 장소가 가려지지 않게 버튼만 아래에 고정한다
  const note = cancelled ? (courseId ? '담은 코스는 남아 있고 약속 알림은 보내지 않아요.' : null)
    : again ? (moved ? `담은 뒤에 약속이 바뀌었어요. ${moved}` : '담은 뒤에 약속이 바뀌었어요.')
    : !canReceive || courseId !== null ? null
    // 받은 약속을 읽지 못하면 앞서 동의했는지 모른다
    : signedIn && (notify || inbox === null) ? '담으면 내 코스로 저장되고 링크를 닫아도 남아요.'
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
    <Button label="코스 보기" variant={cancelled ? 'secondary' : 'primary'} onPress={() => openCourse(courseId)} disabled={busy} />
  ) : picking ? (
    <>
      <Button label={busy ? '투표하는 중…' : hasVoted ? '고친 대로 투표하기' : '투표하기'} onPress={() => void vote()} disabled={busy || picks.size === 0} accessibilityHint={picks.size === 0 ? '후보를 하나 이상 골라 주세요' : undefined} />
    </>
  ) : hasVoted ? (
    <Button
      label="다시 고르기"
      variant="secondary"
      onPress={() => {
        setPicked(new Set(plan.myVotes));
        setEditing(true);
      }}
    />
  ) : voting && !plan.closed ? (
    <Button label="투표하러 가기" onPress={() => openUrl(pollPage(token))} accessibilityHint="웹에서 투표 페이지를 열어요" />
  ) : plan && !canReceive && plan.decided ? (
    <Button label="웹에서 보기" onPress={() => openUrl(pollPage(token))} />
  ) : null;

  return (
    <View style={styles.flex}>
      <Stack.Screen options={{ title: voting ? '받은 투표' : cancelled ? '취소된 약속' : '받은 약속' }} />
      <ScrollView style={styles.flex} contentContainerStyle={styles.padded}>
        {d && !plan ? <Message tone="error" title={d.title} body={d.message}><Button label="다시 시도" variant="secondary" onPress={() => void load()} /></Message> : null}
        {closed ? (
          <Message title={received?.cancelled ? '취소된 약속이에요' : '열 수 없는 약속이에요'} body={received?.cancelled ? '담은 코스는 남아 있고 약속 알림은 보내지 않아요.' : courseId ? '링크는 닫혔지만 담은 코스는 남아 있어요.' : '기간이 지났거나 보낸 사람이 닫은 약속이에요.'}>
            {courseId ? null : <Button label="받은 약속 보기" variant="secondary" onPress={() => router.replace('/poll/received')} />}
          </Message>
        ) : null}
        {plan ? (
          <>
            <View>
              <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{publicTitle(plan)}</Text>
              {sender && !cancelled ? <Text style={styles.text}>{`${sender} 님이 보냈어요`}</Text> : null}
              <Text style={styles.text} accessibilityLiveRegion="polite" lineBreakStrategyIOS="hangul-word">{status}</Text>
              {openVote && until ? <Text style={styles.small}>{`${until}에 마감해요.`}</Text> : null}
              {voting && plan.removed > 0 ? <Text style={styles.small}>{`후보 ${plan.removed}곳이 투표에서 빠졌어요.`}</Text> : null}
              {note ? <Text style={styles.small} lineBreakStrategyIOS="hangul-word">{note}</Text> : null}
            </View>
            {plan.stops.length > 0 ? (
              <Card style={styles.card}>
                {plan.stops.map((s, i) => <Stop key={`${i}:${s.name}`} stop={s} index={i} total={plan.stops.length} transport={plan.transport} />)}
              </Card>
            ) : null}
            {voting ? plan.options.map((o) => {
              const mine = plan.myVotes.includes(o.position);
              const line = [o.votes === null ? null : `${o.votes}표`, mine ? '내가 골랐어요' : null].filter(Boolean).join(' · ');
              return picking ? (
                <PollPlaceCard key={o.position} place={o} checked={picks.has(o.position)} onToggle={() => toggle(o.position)} disabled={busy} />
              ) : (
                <PollPlaceCard key={o.position} place={o} highlighted={mine} line={line || undefined} />
              );
            }) : null}
            {session && hasVoted && !editing ? <AlertOffer key={session.user.id} userId={session.user.id} place="vote" /> : null}
            {voting ? (
              <LinkRow>
                {hasVoted && editing ? <TextLink label="고치지 않기" disabled={busy} onPress={() => setEditing(false)} /> : null}
                <TextLink label="웹에서 보기" accessibilityLabel="웹에서 투표 페이지 보기. 신고도 웹에서 할 수 있어요" onPress={() => openUrl(pollPage(token))} />
              </LinkRow>
            ) : null}
          </>
        ) : null}
        {again ? <LinkRow><TextLink label="담은 코스 보기" onPress={() => courseId && openCourse(courseId)} /></LinkRow> : null}
        {notice ? <LinkRow><TextLink label="목록에서 빼기" accessibilityLabel="받은 목록에서 빼기" disabled={busy} onPress={() => void dropCancelled(notice)} /></LinkRow> : null}
        {(share ? share.courseId === null : voteShare !== null) ? <LinkRow><TextLink label="목록에서 빼기" accessibilityLabel="받은 목록에서 빼기" disabled={busy} onPress={dismiss} /></LinkRow> : null}
        {picking ? <Text style={styles.small}>이름 없이 투표해요. 중복 투표를 막으려고 IP 주소와 기기 값의 해시를 저장해요.</Text> : null}
      </ScrollView>
      {footer ? (
        <View style={styles.footer}>
          {notify ? <Text style={styles.small} maxFontSizeMultiplier={1.4} lineBreakStrategyIOS="hangul-word">{SAVED_NOTICE}</Text> : null}
          {footer}
        </View>
      ) : null}
    </View>
  );
}

/** 받은 목록에서 취소된 약속을 뺀다. 뺐으면 true */
async function dropFromList(cancelId: string): Promise<boolean> {
  const r = await againIfLost(() => withPollsAuth((t) => pollsClient.dismiss(cancelId, t), authDeps));
  if (r.ok || r.error.code === 'NOT_FOUND') {
    haptic('selection');
    return true;
  }
  const d = describePlanFailure(r, { title: '빼지 못했어요', message: '잠시 뒤 다시 눌러 주세요.' });
  alertFailure(d.title, d.message);
  return false;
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
  const dropping = useRef(false);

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
        {session === undefined ? <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" /> : <LoginPrompt path="/poll/received" body="카카오로 로그인하면 친구가 보낸 약속과 투표를 볼 수 있어요." />}
      </View>
    );
  }

  const waiting = waitingShares(inbox);
  const votes = inbox?.votes ?? [];
  const plans = inbox?.plans ?? [];
  const cancelled = inbox?.cancelled ?? [];
  const cancelledCourses = cancelledCourseIds(inbox);
  /** 취소된 약속은 위에서만 보여 주고, 목록에서 뺀 뒤에는 코스 탭에만 남는다 */
  const kept = plans.filter((p) => !cancelledCourses.has(p.courseId) && !cancelled.some((c) => c.courseId === p.courseId));
  const drop = async (c: CancelledPlan) => {
    if (dropping.current) return;
    dropping.current = true;
    if (await dropFromList(c.cancelId)) setInbox((box) => (box ? { ...box, cancelled: box.cancelled.filter((x) => x.cancelId !== c.cancelId) } : box));
    dropping.current = false;
  };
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
      {inbox && waiting.length === 0 && votes.length === 0 && kept.length === 0 && cancelled.length === 0 ? <Message title="받은 약속이 없어요" body="친구가 약속이나 투표를 보내거나 받은 링크에서 '내 약속에 담기'를 누르면 여기에 모여요." /> : null}
      {cancelled.length > 0 ? (
        <FriendSection title="취소된 약속">
          {cancelled.map((c) => (
            <View key={c.cancelId}>
              <Text style={styles.name} lineBreakStrategyIOS="hangul-word">{c.title}</Text>
              <Text style={styles.small} lineBreakStrategyIOS="hangul-word">{[cancelledLine(c), cancelledBy(c.nickname)].filter(Boolean).join(' · ')}</Text>
              <LinkRow>
                {c.courseId ? <TextLink label="코스 보기" accessibilityLabel={`취소된 ${c.title}, 코스 보기`} onPress={() => router.push(`/course/${c.courseId}` as never)} /> : null}
                <TextLink label="목록에서 빼기" accessibilityLabel={`취소된 ${c.title}, 목록에서 빼기`} onPress={() => void drop(c)} />
              </LinkRow>
            </View>
          ))}
        </FriendSection>
      ) : null}
      {waiting.length > 0 ? (
        <FriendSection title="친구가 보낸 약속">
          {waiting.map((s) => <FriendRow key={s.shareId} label={`${s.isNew ? '새 약속 · ' : s.changed ? '바뀐 약속 · ' : ''}${s.nickname} 님 · ${planTitle(s)}`} value={whenLine(s)} hint="받은 약속을 열어요" onPress={() => router.push(shareRoute(s) as never)} />)}
        </FriendSection>
      ) : null}
      {votes.length > 0 ? (
        <FriendSection title="친구가 보낸 투표">
          {votes.map((v) => <FriendRow key={v.shareId} label={`${v.isNew && !v.voted && !v.closed ? '새 투표 · ' : ''}${v.nickname} 님 · ${v.title}`} value={voteLine(v)} hint="받은 투표를 열어요" onPress={() => router.push(receivedRoute(v.token) as never)} />)}
        </FriendSection>
      ) : null}
      {kept.length > 0 ? (
        <FriendSection title="담은 약속">
          {kept.map((p) => <FriendRow key={p.courseId} label={`${p.changed && p.replaceable ? '바뀐 약속 · ' : ''}${p.nickname ? `${p.nickname} 님 · ` : ''}${planTitle(p)}`} value={(p.changed && p.replaceable && planChangeLine(p)) || whenLine(p)} hint={p.changed && p.replaceable ? '바뀐 약속을 보고 다시 담아요' : '코스를 열어요'} onPress={() => router.push((p.changed && p.replaceable ? receivedRoute(p.token) : `/course/${p.courseId}`) as never)} />)}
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
