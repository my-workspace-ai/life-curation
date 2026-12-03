import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { Appear } from '@/components/Motion';
import { PressableScale } from '@/components/PressableScale';
import { signInWithKakao, useSession } from '@/lib/auth';
import {
  classifyCourseError,
  describeCourseError,
  selectCoursesWithFallback,
  formatCourseDate,
  reviewProgress,
  SLOT_LABEL,
  splitCourses,
  toSavedCourses,
  TRANSPORT_LABEL,
  type SavedCourse,
} from '@/lib/course';
import { formatDistance } from '@/lib/nearby';
import { supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 코스 탭 (/course): 새 코스 만들기 버튼 + 다가오는 코스·지난 코스 목록.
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
          저장한 곳으로{'\n'}하루 코스를 짜 드려요
        </Text>
        <Text style={styles.muted}>카카오로 로그인하고 장소를 저장하면, 동네를 골라 점심·볼거리·카페·저녁 코스를 만들 수 있어요.</Text>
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
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    const client = supabase;
    const { data, error: e } = await selectCoursesWithFallback((select) =>
      client
        .from('courses')
        .select(select)
        .order('created_at', { ascending: false })
        .order('position', { referencedTable: 'course_stops', ascending: true }),
    );
    if (e) {
      console.log(`[course] list error=${e.message}`);
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    setError(null);
    setCourses(toSavedCourses(data));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const { upcoming, past } = splitCourses(courses ?? []);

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
          어디로 가 볼까요?
        </Text>
        <Text style={styles.muted}>저장한 동네를 고르면 점심 → 볼거리 → 카페 → 저녁 순서로 동선을 짜 드려요. 빈 칸은 근처 가게로 채워요.</Text>
        <Button label="새 코스 만들기" onPress={() => router.push('/course/new')} />
        <Button label="다른 사람 코스 둘러보기" variant="secondary" onPress={() => router.push('/course/explore')} />
      </View>

      {error ? (
        <Message tone="error" title={error.title} body={error.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}

      {courses === null && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="코스 불러오는 중" /> : null}

      {courses !== null && courses.length === 0 ? (
        <Text style={styles.muted}>아직 만든 코스가 없어요.</Text>
      ) : null}

      {upcoming.length > 0 ? <Section title="다가오는 코스" courses={upcoming} /> : null}
      {past.length > 0 ? <Section title="지난 코스" courses={past} past /> : null}
    </ScrollView>
  );
}

function Section({ title, courses, past = false }: { title: string; courses: SavedCourse[]; past?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Appear style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {courses.map((c) => (
        <CourseRow key={c.id} course={c} past={past} />
      ))}
    </Appear>
  );
}

function CourseRow({ course, past }: { course: SavedCourse; past: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const date = formatCourseDate(course.date);
  const distance = formatDistance(course.totalDistanceM);
  const route = course.stops.map((s) => `${SLOT_LABEL[s.slot]} ${s.place_name}`).join(' → ');
  const progress = reviewProgress(course);
  const meta = [date ?? '날짜 미정', course.region, TRANSPORT_LABEL[course.transport], distance ? `총 ${distance}` : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <PressableScale
      feedback="card"
      accessibilityRole="button"
      accessibilityLabel={`${course.title}, ${meta}${past ? `, 후기 ${progress.done}/${progress.total}` : ''}`}
      accessibilityHint="코스를 열어 장소와 후기를 봐요"
      onPress={() => router.push(`/course/${course.id}`)}
      style={styles.card}
    >
      <View style={styles.rowHeader}>
        <Text style={styles.rowTitle}>{course.title}</Text>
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
