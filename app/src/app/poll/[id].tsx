import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ChoiceChips } from '@/components/ChoiceChips';
import { Message } from '@/components/Message';
import { PollPlaceCard, TextLink } from '@/components/PollPlaceCard';
import { authDeps } from '@/lib/auth';
import { classifyCourseError, describeCourseError, formatCourseDate, SAVE_COURSE_RPC } from '@/lib/course';
import { alertFailure, haptic } from '@/lib/haptics';
import { describeVisitError, formatVisitedLabel, setPlaceVisit } from '@/lib/placeVisit';
import { courseArgsOf, courseOfPoll, dateChoices, describePollsFailure, leaders, POLL_COURSE_COLUMNS, pollNextStep, pollsClient, pollStatus, upcomingDate, withPollsAuth, type OwnerPoll, type PollOption, type PollsFailure } from '@/lib/polls';
import { shareDecision, sharePoll } from '@/lib/pollShare';
import { supabase } from '@/lib/supabase';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 정한 곳에 이어진 내 기록: 이미 만든 코스, 저장한 장소의 방문 */
interface Follow {
  /** undefined = 확인하지 못함. 같은 코스를 또 만들지 않게 저장을 막는다 */
  course: { id: string; date: string | null } | null | undefined;
  saved: { id: string; postId: string; visitedAt: string | null } | null;
}

/**
 * 투표 결과 (/poll/[id]): 득표, 링크 다시 보내기, 정하고 마감, 삭제.
 * 정한 뒤에는 그 곳을 맨 위에 두고 친구에게 알리기 → 날짜와 코스 → 가 봤어요로 잇는다 (docs/product/connected-flow.md).
 */
export default function PollScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [poll, setPoll] = useState<OwnerPoll | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  /** 정한 곳의 다음 단계. undefined = 아직 읽는 중 */
  const [follow, setFollow] = useState<Follow | undefined>(undefined);
  /** 약속 날짜. undefined = 투표의 날짜를 따른다 */
  const [chosenDate, setChosenDate] = useState<string | null | undefined>(undefined);
  /** 늦게 도착한 목록이 방금 마감한 결과를 덮어쓰지 않게 하는 요청 번호 */
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    const r = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
    if (mine !== turn.current) return;
    if (!r.ok) {
      setError(describePollsFailure(r));
      return;
    }
    setError(null);
    const found = r.polls.find((p) => p.id === id) ?? null;
    setPoll(found);
    setGone(found === null);
  }, [id]);
  const leaveScreen = useCallback(() => {
    turn.current += 1;
  }, []);
  useForegroundFocus(load, leaveScreen);

  const decided = poll?.options.find((o) => o.position === poll.decided) ?? null;

  // 투표를 다시 읽거나 정한 곳이 바뀔 때마다 확인한다. 늦게 온 앞 결과는 버린다
  const followTurn = useRef(0);
  const loadFollow = useCallback(async (p: OwnerPoll, o: PollOption) => {
    const mine = ++followTurn.current;
    const [courses, place] = await Promise.all([
      supabase?.from('courses').select(POLL_COURSE_COLUMNS).eq('region_label', p.region).order('created_at', { ascending: false }).limit(50),
      o.place_id === null ? null : supabase?.from('places').select('id,post_id,visited_at').eq('id', o.place_id).maybeSingle(),
    ]);
    if (mine !== followTurn.current) return;
    const row = place && !place.error ? (place.data as { id: string; post_id: string; visited_at: string | null } | null) : null;
    setFollow((f) => ({
      course: courses && !courses.error ? courseOfPoll(courses.data, p, o) : (f?.course ?? undefined),
      saved: place?.error ? (f?.saved ?? null) : row ? { id: row.id, postId: row.post_id, visitedAt: row.visited_at } : null,
    }));
  }, []);
  const decidedKey = decided?.position ?? null;
  useEffect(() => {
    followTurn.current += 1;
    setFollow(undefined);
  }, [decidedKey]);
  useEffect(() => {
    if (poll && decided) void loadFollow(poll, decided);
  }, [poll, decided, loadFollow]);

  const showFailure = (f: PollsFailure) => {
    haptic('error');
    setError(describePollsFailure(f));
  };

  const apply = async (run: (token: string | null) => Promise<{ ok: true; poll: OwnerPoll } | PollsFailure>) => {
    setBusy(true);
    const r = await withPollsAuth(run, authDeps);
    turn.current += 1;
    setBusy(false);
    if (!r.ok) return showFailure(r);
    haptic('success');
    setError(null);
    setPoll(r.poll);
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
    Alert.alert(
      o ? `${o.place_name}(으)로 정할까요?` : '투표를 마감할까요?',
      already ? '투표 링크에도 정해진 곳으로 보여요.' : '마감하면 더 투표할 수 없고, 투표 링크에서 결과를 볼 수 있어요.',
      [{ text: '취소', style: 'cancel' }, { text: o ? '정하기' : '마감하기', onPress: () => void close(o?.position ?? null) }],
    );
  };

  const remove = () => {
    Alert.alert('투표를 삭제할까요?', '투표 링크가 바로 닫히고 결과도 지워져요. 되돌릴 수 없어요.', [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        onPress: () => void (async () => {
          setBusy(true);
          const r = await withPollsAuth((t) => pollsClient.remove(id, t), authDeps);
          setBusy(false);
          if (!r.ok && r.error.code !== 'NOT_FOUND') return showFailure(r);
          if (router.canGoBack()) router.back();
          else router.replace('/poll');
        })(),
      },
    ]);
  };

  const makeCourse = async (o: PollOption) => {
    if (follow?.course) {
      router.push(`/course/${follow.course.id}`);
      return;
    }
    if (poll && follow?.course === undefined) return loadFollow(poll, o);
    const args = poll ? courseArgsOf({ ...poll, date }, o) : null;
    if (!args || !supabase) return;
    setBusy(true);
    const { data, error: e } = await supabase.rpc(SAVE_COURSE_RPC, args);
    setBusy(false);
    if (e || typeof data !== 'string') {
      haptic('error');
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    haptic('success');
    followTurn.current += 1;
    setFollow((f) => ({ saved: f?.saved ?? null, course: { id: data, date } }));
    router.push(`/course/${data}`);
  };

  const visit = async (saved: NonNullable<Follow['saved']>) => {
    if (!supabase) return;
    const client = supabase;
    setBusy(true);
    const r = await setPlaceVisit((fn, args) => client.rpc(fn, args), saved.id, true, null);
    setBusy(false);
    if (!r.ok) {
      const d = describeVisitError(r.kind);
      alertFailure(d.title, d.message);
      return;
    }
    haptic('success');
    AccessibilityInfo.announceForAccessibility('다녀온 곳으로 기록했어요');
    followTurn.current += 1;
    setFollow((f) => (f ? { ...f, saved: { ...saved, visitedAt: r.visit.visitedAt } } : f));
  };
  const confirmVisit = (name: string, saved: NonNullable<Follow['saved']>) =>
    Alert.alert(`다녀온 곳으로 기록할까요? ${name}`, '내 장소에 다녀온 곳으로 남아요. 투표한 친구에게는 보이지 않아요.', [
      { text: '취소', style: 'cancel' },
      { text: '가 봤어요', onPress: () => void visit(saved) },
    ]);

  const top = poll ? new Set(leaders(poll.options).map((o) => o.position)) : new Set<number>();
  const others = poll?.options.filter((o) => o.position !== decided?.position) ?? [];
  const course = follow?.course ?? null;
  // 만든 코스가 있으면 그 날짜를 따른다
  const date = course ? upcomingDate(course.date) : chosenDate === undefined ? upcomingDate(poll?.date ?? null) : chosenDate;
  const dates = useMemo(() => dateChoices(date), [date]);
  const nextStep = poll ? pollNextStep(poll) : null;
  const card = (o: PollOption) => (
    <PollPlaceCard
      key={o.position}
      place={o}
      highlighted={poll?.decided === o.position}
      badge={poll?.decided === o.position ? '여기로 정했어요' : undefined}
      line={`${o.votes}표${top.has(o.position) ? ' · 가장 많이 골랐어요' : ''}`}
    >
      {poll?.decided !== o.position ? <TextLink label="여기로 정하기" a11y={`${o.place_name}(으)로 정하기`} disabled={busy} onPress={() => confirmClose(o)} /> : null}
    </PollPlaceCard>
  );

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
      {gone ? <Message title="볼 수 없는 투표예요" body="기간이 지났거나 삭제한 투표예요. 코스로 저장한 약속은 코스 탭에 남아 있어요."><Button label="보낸 투표 보기" variant="secondary" onPress={() => router.replace('/poll')} /></Message> : null}
      {!poll && !gone && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="투표 불러오는 중" /> : null}
      {poll ? (
        <>
          <View style={styles.head}>
            <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{poll.title}</Text>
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
              {card(decided)}
              <Card style={styles.next}>
                <Text style={styles.nextTitle} accessibilityRole="header">그럼, 같이 가요</Text>
                {decided.lat === null ? (
                  <Text style={styles.status}>지도 위치가 없는 곳이라 코스로 만들 수 없어요. 지도 링크로 열어 주세요.</Text>
                ) : course ? (
                  <Text style={styles.status}>{formatCourseDate(course.date) ?? '날짜는 아직 정하지 않았어요'}</Text>
                ) : (
                  <ChoiceChips title="언제 갈까요?" choices={dates} selected={new Set([date ?? ''])} onToggle={(v) => setChosenDate(v === '' ? null : v)} />
                )}
                <Button label="친구에게 알리기" onPress={() => void shareDecision(poll, decided, date)} disabled={busy || follow === undefined} accessibilityHint="정한 곳과 날짜를 카카오톡 같은 앱으로 보내요" />
                {decided.lat !== null ? (
                  <>
                    <Button
                      label={course ? '코스에서 약속 보기' : follow && follow.course === undefined ? '코스 다시 확인하기' : '코스에 약속 저장하기'}
                      variant="secondary"
                      onPress={() => void makeCourse(decided)}
                      disabled={busy || follow === undefined}
                    />
                    {course ? null : <Text style={styles.status}>투표는 만든 지 14일이 지나면 볼 수 없어요. 저장하면 코스 탭에 남아요.</Text>}
                  </>
                ) : null}
                {follow?.saved ? (
                  follow.saved.visitedAt ? (
                    <View style={styles.visited}>
                      <Text style={styles.nextTitle}>{formatVisitedLabel(follow.saved.visitedAt)}</Text>
                      <TextLink label="한 줄 남기러 가기" a11y={`${decided.place_name} 게시물에서 한 줄 남기기`} onPress={() => router.push({ pathname: '/post/[id]', params: { id: follow.saved?.postId ?? '' } })} />
                    </View>
                  ) : (
                    <Button label="가 봤어요" variant="secondary" accessibilityLabel={`${decided.place_name} 가 봤어요`} onPress={() => follow.saved && confirmVisit(decided.place_name, follow.saved)} disabled={busy} />
                  )
                ) : course ? (
                  <Text style={styles.status}>다녀온 뒤에는 코스에서 후기를 남길 수 있어요.</Text>
                ) : null}
              </Card>
              {others.length > 0 ? <Text style={styles.nextTitle} accessibilityRole="header">다른 후보</Text> : null}
            </>
          ) : null}
          {others.map(card)}
          {!poll.closed ? <Button label="정하지 않고 마감하기" variant="secondary" onPress={() => confirmClose(null)} disabled={busy} /> : null}
          {!poll.closed && poll.voters > 0 ? <Button label="투표 초기화" variant="secondary" onPress={confirmReset} disabled={busy} accessibilityHint="받은 표를 모두 지우고 다시 투표를 받아요" /> : null}
          <Button label="투표 삭제" variant="secondary" onPress={remove} disabled={busy} />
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
    next: { gap: spacing.md, padding: spacing.lg },
    nextTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    visited: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.lg },
    status: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
