import { useCallback, useEffect, useRef, useState } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { DateChips } from '@/components/DateChips';
import { LinkRow, Muted, TextLink } from '@/components/friends/FriendUi';
import { PlacePicks } from '@/components/friends/PlacePicks';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { useSendPlan } from '@/components/SendPlan';
import { authDeps, useSession } from '@/lib/auth';
import { selectCoursesWithFallback, toSavedCourses } from '@/lib/course';
import { makePlan, planRoute, pollRoute, uuidParam } from '@/lib/directPlan';
import type { FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { planSaved } from '@/lib/planReminderSync';
import {
  describePollsFailure, knowsPlans, newRequestId, PINNED_COLUMNS, pinnedCandidates, pollOfCourse, pollOfPlace, pollsClient, putHandoffPlaces, upcomingDate, withPollsAuth,
  type OwnerPoll, type PlanTarget,
} from '@/lib/polls';
import { shareCourse, shareDecision } from '@/lib/pollShare';
import { confirmPublic } from '@/lib/publicConfirm';
import { describePlanFailure, preselected, sendOrder } from '@/lib/receivedPlans';
import { supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 보낼 곳. ids 는 투표로 바꿔 고를 때 후보에 넣을 내 장소 */
interface Subject {
  name: string;
  detail: string | null;
  /** 내 코스의 날짜 (지나지 않은 것) */
  date: string | null;
  ids: string[];
  /** 위치가 없으면 친구가 담을 수 없다 */
  located: boolean;
  places: string[];
}
type Friends = FriendState['friends'];

/**
 * 바로 약속 (/poll/plan?place= 또는 ?course=): 투표 없이 이곳이나 내 코스로 약속을 만들어 보낸다.
 * 날짜와 시간은 선택이고 미리 고르지 않는다. 여러 곳 중에 고르고 싶을 때만 투표로 간다 (docs/product/connected-flow.md 13절).
 */
export default function PlanScreen() {
  const params = useLocalSearchParams<{ place?: string; course?: string; with?: string }>();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  const place = uuidParam(params.place);
  const course = uuidParam(params.course);
  const from = uuidParam(params.with);
  const target: PlanTarget | null = place ? { placeId: place } : course ? { courseId: course } : null;
  const body = !target ? (
    <Message title="보낼 곳을 찾지 못했어요" body="장소나 코스에서 다시 눌러 주세요."><Button label="내 장소 보기" variant="secondary" onPress={() => router.replace('/my')} /></Message>
  ) : session === undefined ? (
    <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
  ) : session === null ? (
    <LoginPrompt path={planRoute(target, from)} body="카카오로 로그인하면 이곳으로 약속을 보낼 수 있어요." />
  ) : null;
  return (
    <>
      <Stack.Screen options={{ title: '같이 가자고 하기' }} />
      {body ? <View style={[styles.flex, styles.padded]}>{body}</View> : <Plan key={`${session?.user.id}:${place ?? course}`} target={target as PlanTarget} from={from} />}
    </>
  );
}

async function readSubject(target: PlanTarget): Promise<Subject | null | undefined> {
  if (!supabase) return undefined;
  const client = supabase;
  if ('placeId' in target) {
    const { data, error } = await client.from('places').select(PINNED_COLUMNS).eq('id', target.placeId);
    if (error) return undefined;
    const c = pinnedCandidates(data, [target.placeId])[0];
    if (!c) return null;
    return { name: c.place_name, detail: [c.category, c.address].filter(Boolean).join(' · ') || null, date: null, ids: [target.placeId], located: c.lat !== null, places: [c.place_name] };
  }
  const { data, error } = await selectCoursesWithFallback((select) => client.from('courses').select(select).eq('id', target.courseId).order('position', { referencedTable: 'course_stops', ascending: true }));
  if (error) return undefined;
  const c = toSavedCourses(data)[0];
  if (!c || c.stops.length === 0) return null;
  const places = c.stops.map((s) => s.place_name);
  return { name: c.title, detail: places.join(' → '), date: upcomingDate(c.date), ids: c.stops.flatMap((s) => s.place_id ?? []), located: c.stops.every((s) => s.lat !== null), places };
}

/** 직접 추가하거나 고친 곳. 읽지 못하면 비워 두고 서버가 확인을 요구하게 한다 */
async function manualPlaces(ids: readonly string[]): Promise<Array<{ id: string; name: string }>> {
  if (!supabase || ids.length === 0) return [];
  const { data } = await supabase.from('places').select('id,place_name,origin').in('id', [...ids]);
  return (Array.isArray(data) ? (data as Array<{ id: string; place_name: string | null; origin: string | null }>) : []).filter((p) => p.origin === 'user').map((p) => ({ id: p.id, name: p.place_name ?? '이 장소' }));
}

function Plan({ target, from }: { target: PlanTarget; from: string | null }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  /** undefined = 읽는 중이거나 읽지 못함 */
  const [subject, setSubject] = useState<Subject | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [friends, setFriends] = useState<Friends>([]);
  const [existing, setExisting] = useState<OwnerPoll | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  const here = () => alive.current;
  const request = useRef(newRequestId());
  const sender = useSendPlan({ poll: null, onPoll: () => undefined, here });
  const isCourse = 'courseId' in target;

  /** 투표로 바꿔도 시작한 친구에게 보내게 한다 */
  const known = useRef<Friends>([]);
  const toVote = useCallback((ids: readonly string[]) => {
    const friend = known.current.find((f) => f.id === from);
    putHandoffPlaces(ids, Date.now(), 'picked', friend ? { id: friend.id, nickname: friend.nickname } : null);
    router.replace('/poll/new');
  }, [from]);

  const load = useCallback(async () => {
    setFailed(false);
    const [s, mine, f] = await Promise.all([readSubject(target), withPollsAuth((t) => pollsClient.mine(t), authDeps), friendsApi.state()]);
    if (!alive.current) return;
    const list = f.ok ? sendOrder(f.value.friends) : [];
    known.current = list;
    if (mine.ok) {
      // 같은 코스로 만든 약속이 있으면 그 약속을 연다
      const made = 'courseId' in target ? pollOfCourse(mine.polls, target.courseId) : null;
      if (made) return router.replace(pollRoute(made.id, from) as never);
      if (knowsPlans(mine.polls) === false && s && s.ids.length > 0 && 'placeId' in target) return toVote(s.ids);
      const poll = 'placeId' in target ? pollOfPlace(mine.polls, target.placeId, new Map()) : null;
      setExisting(poll?.decided != null ? poll : null);
    }
    setFriends(list);
    setPicked(new Set(preselected(list, [], [], from)));
    if (s) setDate(s.date);
    setSubject(s);
    setFailed(s === undefined);
  // target 은 화면마다 하나다
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, toVote]);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);

  const ids = friends.filter((f) => picked.has(f.id)).map((f) => f.id);

  const send = async (link: boolean) => {
    if (running.current || !subject) return;
    running.current = true;
    setBusy(true);
    try {
      const ask = async (): Promise<readonly string[] | null> => {
        const manual = await manualPlaces(subject.ids);
        if (!here()) return null;
        return manual.length === 0 || (await confirmPublic(manual.map((m) => m.name))) ? manual.map((m) => m.id) : null;
      };
      const confirmed = await ask();
      if (confirmed === null) return;
      const r = await makePlan({
        when: { date, time }, followsCourse: isCourse, confirmed, ask,
        plan: (c) => withPollsAuth((t) => pollsClient.plan(target, { date, time }, c, request.current, t), authDeps),
        setWhen: (id) => withPollsAuth((t) => pollsClient.date(id, date, t, date === null ? null : time), authDeps),
      });
      if (!here() || r.kind === 'declined') return;
      if (r.kind === 'own') return router.replace((r.pollId ? pollRoute(r.pollId, from) : '/poll') as never);
      if (r.kind === 'unsupported') {
        if (!isCourse) return toVote(subject.ids);
        return alertFailure('아직 쓸 수 없어요', '서버 업데이트가 끝나면 코스를 바로 보낼 수 있어요.');
      }
      if (r.kind !== 'made') {
        const d = r.kind === 'lost'
          ? { title: '약속을 만들었는지 확인하지 못했어요', message: '인터넷 연결을 확인하고 다시 눌러 주세요. 약속이 두 개 생기지 않아요.' }
          : describePlanFailure(r.failure, describePollsFailure(r.failure));
        return alertFailure(d.title, d.message);
      }
      // 만든 약속은 다음 요청과 다른 약속이다
      request.current = newRequestId();
      const poll = r.poll;
      const sent = ids.length === 0 ? null : await sender.deliver(poll, ids);
      if (ids.length === 0) haptic('success');
      if (link && here() && (ids.length === 0 || sent !== null)) {
        const option = poll.options[0];
        if (isCourse) await shareCourse(poll, { id: target.courseId, date: poll.planDate ?? null, places: subject.places });
        else if (option) await shareDecision(poll, option, poll.planDate ?? null);
      }
      if (!here()) return;
      if (r.dateFailed) alertFailure('고른 날짜를 저장하지 못했어요', '약속 화면에서 날짜를 다시 골라 주세요.');
      router.replace(pollRoute(poll.id, from) as never);
      void planSaved(poll.planDate ?? null, false);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  if (!subject) {
    return (
      <View style={[styles.flex, styles.padded]}>
        {failed ? <Message tone="error" title="보낼 곳을 불러오지 못했어요" body="인터넷 연결을 확인해 주세요."><Button label="다시 시도" variant="secondary" onPress={() => void load()} /></Message>
          : subject === null ? <Message title="보낼 곳을 찾지 못했어요" body="지운 장소나 코스예요."><Button label="뒤로 가기" variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} /></Message>
          : <ActivityIndicator color={colors.accent} accessibilityLabel="보낼 곳 불러오는 중" />}
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      <ScrollView style={styles.flex} contentContainerStyle={styles.padded}>
        <View>
          <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">{subject.name}</Text>
          {subject.detail ? <Text style={styles.text} numberOfLines={3} lineBreakStrategyIOS="hangul-word">{subject.detail}</Text> : null}
          {existing ? <LinkRow><TextLink label="이미 정한 약속 보기" accessibilityLabel={`${subject.name}, 이미 정한 약속 보기`} onPress={() => router.replace(pollRoute(existing.id, from) as never)} /></LinkRow> : null}
        </View>
        <Card style={styles.card}>
          <DateChips title="언제 갈까요? (정하지 않아도 돼요)" disabled={busy} date={date} time={time} onPick={(v) => {
            setDate(v);
            if (v === null) setTime(null);
          }} onPickTime={setTime} />
        </Card>
        {friends.length > 0 ? (
          <Card style={styles.card}>
            <Text style={styles.label} accessibilityRole="header">누구에게 보낼까요?</Text>
            <PlacePicks
              disabled={busy}
              items={friends.map((f) => ({ key: f.id, name: f.nickname, detail: f.overlapCount > 0 ? `둘 다 찜한 곳 ${f.overlapCount}곳` : null }))}
              picked={picked}
              onToggle={(k) => setPicked((s) => {
                const next = new Set(s);
                if (!next.delete(k)) next.add(k);
                return next;
              })}
            />
          </Card>
        ) : null}
        {subject.located ? null : <Muted>지도 위치가 없는 곳이 있어 친구가 내 약속에 담을 수 없어요.</Muted>}
        {isCourse || subject.ids.length === 0 ? null : <LinkRow><TextLink label="투표로 정하기" accessibilityLabel="이곳을 넣은 여러 곳 중에 투표로 정하기" disabled={busy} onPress={() => toVote(subject.ids)} /></LinkRow>}
      </ScrollView>
      <View style={styles.footer}>
        {ids.length > 0 ? <Button label={busy ? '보내는 중…' : '보내기'} accessibilityHint="고른 친구의 앱으로 약속을 보내요" onPress={() => void send(false)} disabled={busy} /> : null}
        <Button label={ids.length > 0 ? '앱으로 보내고 링크도 공유' : busy ? '보내는 중…' : '링크로 보내기'} variant={ids.length > 0 ? 'secondary' : 'primary'} accessibilityHint="카카오톡 같은 앱으로 약속 링크를 공유해요" onPress={() => void send(true)} disabled={busy} />
        <Text style={styles.small} lineBreakStrategyIOS="hangul-word">{`링크를 가진 사람에게 ${isCourse ? '장소와 순서' : '이름, 주소, 종류, 지도'}, 날짜가 보여요. 받은 친구가 담으면 링크를 닫아도 남아요.`}</Text>
      </View>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    card: { gap: spacing.md, padding: spacing.lg },
    title: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    label: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    text: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    small: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textSecondary },
    footer: { padding: spacing.xl, paddingTop: spacing.md, gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, backgroundColor: c.background },
  });
