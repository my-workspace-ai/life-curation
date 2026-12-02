import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Message } from '@/components/Message';
import { PollPlaceCard, TextLink } from '@/components/PollPlaceCard';
import { authDeps } from '@/lib/auth';
import { classifyCourseError, describeCourseError, SAVE_COURSE_RPC } from '@/lib/course';
import { haptic } from '@/lib/haptics';
import { courseArgsOf, describePollsFailure, leaders, pollsClient, pollStatus, withPollsAuth, type OwnerPoll, type PollOption, type PollsFailure } from '@/lib/polls';
import { sharePoll } from '@/lib/pollShare';
import { supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 투표 결과 (/poll/[id]): 득표, 링크 다시 보내기, 정하고 마감, 정해진 곳을 지도·코스로, 삭제 */
export default function PollScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [poll, setPoll] = useState<OwnerPoll | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [courseId, setCourseId] = useState<string | null>(null);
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
  useFocusEffect(useCallback(() => void load(), [load]));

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
    setCourseId(null);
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
          router.back();
        })(),
      },
    ]);
  };

  const makeCourse = async (o: PollOption) => {
    if (courseId) {
      router.push(`/course/${courseId}`);
      return;
    }
    const args = poll ? courseArgsOf(poll, o) : null;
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
    setCourseId(data);
    router.push(`/course/${data}`);
  };

  const top = poll ? new Set(leaders(poll.options).map((o) => o.position)) : new Set<number>();
  const decided = poll?.options.find((o) => o.position === poll.decided) ?? null;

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
      {gone ? <Message title="볼 수 없는 투표예요" body="기간이 지났거나 삭제한 투표예요." /> : null}
      {!poll && !gone && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="투표 불러오는 중" /> : null}
      {poll ? (
        <>
          <View style={styles.head}>
            <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{poll.title}</Text>
            <Text style={styles.status} accessibilityLiveRegion="polite">{pollStatus(poll)}</Text>
          </View>
          {poll.hidden ? (
            <Message title="링크를 닫았어요" body="개인 정보가 보인다는 신고나 여러 건의 신고를 받았어요. 친구들은 이 투표를 볼 수 없어요.">
              {poll.canReopen ? <Button label="다시 열기" variant="secondary" onPress={confirmReopen} disabled={busy} /> : null}
            </Message>
          ) : null}
          {poll.removed > 0 ? <Text style={styles.status}>저장한 장소를 지우거나 고쳐서 후보 {poll.removed}곳이 투표에서 빠졌어요.</Text> : null}
          {!poll.closed && !poll.hidden ? <Button label="링크 보내기" onPress={() => void sharePoll(poll)} disabled={busy || poll.shareUrl === null} accessibilityHint="카카오톡 같은 앱으로 투표 링크를 공유해요" /> : null}
          {poll.options.map((o) => (
            <PollPlaceCard
              key={o.position}
              place={o}
              highlighted={poll.decided === o.position}
              badge={poll.decided === o.position ? '여기로 정했어요' : undefined}
              line={`${o.votes}표${top.has(o.position) ? ' · 가장 많이 골랐어요' : ''}`}
            >
              {poll.decided !== o.position ? <TextLink label="여기로 정하기" a11y={`${o.place_name}(으)로 정하기`} disabled={busy} onPress={() => confirmClose(o)} /> : null}
            </PollPlaceCard>
          ))}
          {decided ? (
            decided.lat !== null ? (
              <Button label={courseId ? '만든 코스 보기' : '이곳으로 코스 만들기'} onPress={() => void makeCourse(decided)} disabled={busy} />
            ) : (
              <Text style={styles.status}>지도 위치가 없는 곳이라 코스로 만들 수 없어요. 지도 링크로 열어 주세요.</Text>
            )
          ) : null}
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
    status: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
