import { useCallback, useRef, useState } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Divider, FriendRow, TextLink } from '@/components/friends/FriendUi';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { Appear } from '@/components/Motion';
import { PressableScale } from '@/components/PressableScale';
import { signInWithKakao, useSession } from '@/lib/auth';
import {
  classifyCourseError,
  describeCourseError,
  selectCoursesWithFallback,
  courseName,
  hasLegs,
  reviewProgress,
  SLOT_LABEL,
  splitCourses,
  toSavedCourses,
  TRANSPORT_LABEL,
  type SavedCourse,
} from '@/lib/course';
import { authDeps } from '@/lib/auth';
import type { FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { homeOverlapLine, withNames } from '@/lib/homeNext';
import { ownCoursesReady } from '@/lib/ownCoursesStore';
import { loosePlans, planDateOf, planName, pollsClient, pollsReady, decidedPlaceIds, putHandoffPrompt, readPollDraft, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { readVisits } from '@/lib/pollVisits';
import { peekInbox } from '@/lib/receivedApi';
import { cancelledCourseIds, changedPlans, receivedRoute, receivedTimes } from '@/lib/receivedPlans';
import { timedStops, whenLabel } from '@/lib/planTime';
import { supabase } from '@/lib/supabase';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 같이 가기 탭 (/course, 이전 이름 "코스"): 주요 행동은 "코스 만들기" 하나다. 문장 추천·투표는 글자 링크,
 * 친구와 투표·약속 목록은 한 카드의 두 줄로 들어간다. 아래에 보낸 약속·다가오는 코스·지난 코스 목록 (docs/product/ux-simplify.md 3-3절).
 * courses(+course_stops·reviews)는 supabase-js 로 직접 읽는다 (RLS: 본인 행만). 코스를 누르면 /course/[id].
 * 설계: docs/product/course-and-review.md 7절.
 */
export default function CourseTab() {
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  if (!supabase) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Message tone="error" title="앱 설정(Supabase 주소·키)이 비어 있어요" body=".env 를 설정한 뒤 앱을 다시 빌드하세요." />
      </View>
    );
  }
  if (session === undefined) {
    return (
      <View style={[styles.flex, styles.centerFill]}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
      </View>
    );
  }
  return session ? <CourseList /> : <CourseLogin />;
}

function CourseLogin() {
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await signInWithKakao();
      if (!r.ok && !r.cancelled) setError(r.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.padded}
      // 탭 바 여백은 아래 목록과 같은 이유로 직접 켠다
      contentInsetAdjustmentBehavior="automatic"
      alwaysBounceVertical={false}
    >
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">
          저장한 곳에{'\n'}같이 가요
        </Text>
        <Text style={styles.muted}>카카오로 로그인하면 저장한 동네로 하루 코스를 짜고, 친구에게 보내 약속을 잡을 수 있어요.</Text>
        <KakaoLoginButton onPress={onLogin} loading={busy} />
      </View>
      {error ? <Message tone="error" title="로그인하지 못했어요" body={error} /> : null}
    </ScrollView>
  );
}

function CourseList() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [courses, setCourses] = useState<SavedCourse[] | null>(null);
  /** 다시 담아야 하는 바뀐 약속의 코스 */
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  /** 취소된 담은 약속의 코스와 담은 약속의 시간 */
  const [cancelled, setCancelled] = useState<ReadonlySet<string>>(new Set());
  const [times, setTimes] = useState<ReadonlyMap<string, string>>(new Map());
  /** 코스로 만들지 않은 내 약속과 보낸 친구 */
  const [plans, setPlans] = useState<OwnerPoll[]>([]);
  const [friendState, setFriendState] = useState<FriendState | null>(null);
  const friends = friendState?.friends ?? [];
  const session = useSession();
  const userId = session?.user.id ?? null;
  /** 서버가 투표까지 보낼 준비가 됐는지. 준비됐을 때만 추천·투표 진입을 보인다 */
  const [ready, setReady] = useState(pollsReady.last);
  /** 추천 화면에서 고르던 후보나 쓰던 문장이 남아 있으면 이어 가는 링크의 문구 */
  const [draftLabel, setDraftLabel] = useState<string | null>(null);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const turn = useRef(0);
  const load = useCallback(async () => {
    if (!supabase) return;
    const mine = ++turn.current;
    const client = supabase;
    const { data, error: e } = await selectCoursesWithFallback((select) =>
      client
        .from('courses')
        .select(select)
        .order('created_at', { ascending: false })
        .order('position', { referencedTable: 'course_stops', ascending: true }),
    );
    if (mine !== turn.current) return;
    if (e) {
      console.log(`[course] list error=${e.message}`);
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    setError(null);
    const list = toSavedCourses(data);
    setCourses(list);
    void friendsApi
      .state()
      .then((s) => {
        if (mine === turn.current && s.ok) setFriendState(s.value);
      })
      .catch(() => undefined);
    void (async () => {
      const draft = readPollDraft(userId);
      setDraftLabel(draft === null ? null : draft.picks ? '고르던 후보 이어서 보기' : '쓰던 문장 이어서 쓰기');
      const isReady = await pollsReady.check();
      if (mine !== turn.current) return;
      setReady(isReady);
      if (!isReady) return;
      const r = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
      if (mine !== turn.current || !r.ok) return;
      const [visits] = await Promise.all([readVisits(decidedPlaceIds(r.polls)), ownCoursesReady()]);
      if (mine !== turn.current) return;
      const loose = loosePlans(r.polls, visits, data);
      setPlans(loose);
    })().catch(() => undefined);
    const box = list.some((c) => c.receivedToken && c.status === 'planned') ? await peekInbox().catch(() => null) : null;
    if (mine !== turn.current || !box) return;
    setChanged(new Set(changedPlans(box).map((p) => p.courseId)));
    setCancelled(cancelledCourseIds(box));
    setTimes(receivedTimes(box));
  }, [userId]);

  useForegroundFocus(load, NOOP);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const split = splitCourses(courses ?? []);
  const isCancelled = (c: SavedCourse) => c.receivedCancelled === true || cancelled.has(c.id);
  const upcoming = split.upcoming.filter((c) => !isCancelled(c));
  const past = split.past.filter((c) => !isCancelled(c) || c.status === 'done');
  const ended = [...split.upcoming, ...split.past].filter((c) => isCancelled(c) && c.status !== 'done');

  return (
    <ScrollView
      style={styles.flex}
      // react-native-screens 는 화면을 처음 붙일 때 있던 ScrollView 에만 탭 바 여백을 켠다. 로그인 확인 뒤에 나타나는 본문은 직접 켠다
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.padded}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
    >
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">
          저장한 곳에{'\n'}같이 가요
        </Text>
        <Text style={styles.muted}>저장한 동네로 하루 코스를 짜고, 친구에게 보내 약속을 잡아요.</Text>
        <Button label="코스 만들기" onPress={() => router.push('/course/new')} />
        {ready ? (
          <TextLink
            label={draftLabel ?? '문장으로 추천 받고 투표 보내기'}
            onPress={() => {
              putHandoffPrompt('');
              router.push('/poll/new');
            }}
          />
        ) : null}
      </View>

      <Card style={styles.hub}>
        <FriendRow label="친구" value={homeOverlapLine(friendState)} hint="친구를 연결하고 둘 다 찜한 곳을 봐요" onPress={() => router.push('/friends')} />
        {ready ? (
          <>
            <Divider />
            <FriendRow label="투표와 약속" value="보낸 투표와 친구에게 받은 약속을 봐요." hint="투표와 약속 목록을 열어요" onPress={() => router.push('/poll')} />
          </>
        ) : null}
      </Card>

      {error ? (
        <Message tone="error" title={error.title} body={error.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}

      {courses === null && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="코스 불러오는 중" /> : null}

      {courses !== null && courses.length === 0 && plans.length === 0 ? (
        <Text style={styles.muted}>아직 만든 코스가 없어요.</Text>
      ) : null}

      {plans.length > 0 ? (
        <Appear style={styles.section}>
          <Text style={styles.sectionTitle} accessibilityRole="header">보낸 약속</Text>
          {plans.map((p) => <PlanRow key={p.id} plan={p} friends={friends} />)}
        </Appear>
      ) : null}
      {upcoming.length > 0 ? <Section title="다가오는 코스" courses={upcoming} changed={changed} cancelled={cancelled} times={times} /> : null}
      {past.length > 0 ? <Section title="지난 코스" courses={past} changed={changed} cancelled={cancelled} times={times} past /> : null}
      {ended.length > 0 ? <Section title="취소된 약속" courses={ended} changed={changed} cancelled={cancelled} times={times} /> : null}
      <TextLink label="다른 사람 코스 둘러보기" onPress={() => router.push('/course/explore')} />
    </ScrollView>
  );
}

const NOOP = () => {};

function Section({ title, courses, changed, cancelled, times, past = false }: { title: string; courses: SavedCourse[]; changed: ReadonlySet<string>; cancelled: ReadonlySet<string>; times: ReadonlyMap<string, string>; past?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Appear style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {courses.map((c) => (
        <CourseRow key={c.id} course={c} changedToken={changed.has(c.id) ? c.receivedToken ?? null : null} cancelled={c.receivedCancelled === true || cancelled.has(c.id)} time={times.get(c.id) ?? null} past={past} />
      ))}
    </Appear>
  );
}

/** 한 곳으로 만든 내 약속. 누르면 약속을 연다 */
function PlanRow({ plan, friends }: { plan: OwnerPoll; friends: FriendState['friends'] }) {
  const styles = useThemedStyles(makeStyles);
  const meta = [whenLabel(planDateOf(plan), plan.planTime) ?? '날짜 미정', withNames((plan.sentPairIds ?? []).map((id) => friends.find((f) => f.id === id)?.nickname))].filter(Boolean).join(' · ');
  return (
    <PressableScale feedback="card" accessibilityRole="button" accessibilityLabel={`${planName(plan)}, ${meta}`} accessibilityHint="약속을 열어요" onPress={() => router.push(`/poll/${plan.id}`)} style={styles.card}>
      <Text style={styles.rowTitle}>{planName(plan)}</Text>
      <Text style={styles.meta}>{meta}</Text>
    </PressableScale>
  );
}

function CourseRow({ course, changedToken, cancelled, time, past }: { course: SavedCourse; /** 바뀐 약속의 링크 token */ changedToken: string | null; cancelled: boolean; time: string | null; past: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const date = whenLabel(course.date, time);
  const route = timedStops(course.stops, time).map((s) => `${SLOT_LABEL[s.slot]} ${s.place_name}`).join(' → ');
  const progress = reviewProgress(course);
  const meta = [date ?? '날짜 미정', course.region, hasLegs(course) ? TRANSPORT_LABEL[course.transport] : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <PressableScale
      feedback="card"
      accessibilityRole="button"
      accessibilityLabel={`${cancelled ? '취소된 약속, ' : changedToken ? '바뀐 약속, ' : ''}${courseName(course)}, ${meta}${past ? `, 후기 ${progress.done}/${progress.total}` : ''}`}
      accessibilityHint={changedToken ? '바뀐 약속을 보고 다시 담아요' : '코스를 열어 장소와 후기를 봐요'}
      onPress={() => router.push((changedToken ? receivedRoute(changedToken) : `/course/${course.id}`) as never)}
      style={styles.card}
    >
      <View style={styles.rowHeader}>
        <Text style={styles.rowTitle}>{courseName(course)}</Text>
        {cancelled ? <Text style={styles.doneBadge}>취소된 약속</Text> : changedToken ? <Text style={styles.doneBadge}>바뀐 약속</Text> : null}
        {course.isPublic ? <Text style={styles.doneBadge}>공개</Text> : null}
        {course.status === 'done' ? <Text style={styles.doneBadge}>다녀옴</Text> : null}
      </View>
      <Text style={styles.meta}>{meta}</Text>
      <Text style={styles.route} numberOfLines={2}>
        {route}
      </Text>
      {past ? (
        <Text style={styles.meta}>
          {progress.done === progress.total ? '후기를 모두 남겼어요' : `후기 ${progress.done}/${progress.total} · 다녀온 곳에 후기를 남겨 보세요`}
        </Text>
      ) : null}
    </PressableScale>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    hub: { gap: spacing.md, paddingVertical: spacing.lg },
    centerFill: { alignItems: 'center', justifyContent: 'center' },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.xl,
      gap: spacing.md,
    },
    title: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    section: { gap: spacing.md },
    sectionTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    rowHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    rowTitle: { flex: 1, fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    doneBadge: {
      fontSize: fontSize.caption,
      color: c.accentOnMuted,
      backgroundColor: c.accentMuted,
      borderRadius: radius.sm,
      paddingHorizontal: spacing.sm,
      overflow: 'hidden',
    },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    route: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
