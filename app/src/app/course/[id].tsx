import { useCallback, useState } from 'react';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { CourseStopRow } from '@/components/CourseStopRow';
import { Message } from '@/components/Message';
import { ReviewEditor } from '@/components/ReviewEditor';
import { useSession } from '@/lib/auth';
import {
  classifyCourseError,
  COURSES_SELECT,
  describeCourseError,
  formatCourseDate,
  ratingStars,
  reviewProgress,
  SAVE_STOP_REVIEW_RPC,
  SET_COURSE_STATUS_RPC,
  toReview,
  toSavedCourses,
  TRANSPORT_LABEL,
  type SavedCourse,
  type SavedCourseStop,
} from '@/lib/course';
import { formatDistance } from '@/lib/nearby';
import { supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 코스 상세 (/course/[id]): 순서·직선 거리·지도 버튼, 장소별 후기(별점 1~5 + 글) 작성·수정,
 * "다녀왔어요" 표시(rpc/set_course_status), 코스 삭제(courses 행 직접 삭제, 칸·후기는 cascade).
 * 후기를 저장하면 그 칸이 저장 장소일 때 서버가 "가 봤어요"도 함께 표시한다 (rpc/save_stop_review).
 */
export default function CourseDetailScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const courseId = typeof params.id === 'string' ? params.id : '';
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [course, setCourse] = useState<SavedCourse | null | undefined>(undefined); // undefined = 읽는 중, null = 없음
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<string | null>(null); // 후기 입력 중인 칸 id (한 번에 하나)
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !courseId) return;
    const { data, error: e } = await supabase
      .from('courses')
      .select(COURSES_SELECT)
      .eq('id', courseId)
      .order('position', { referencedTable: 'course_stops', ascending: true });
    if (e) {
      console.log(`[course] detail error=${e.message}`);
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    setError(null);
    setCourse(toSavedCourses(data)[0] ?? null);
  }, [courseId]);

  useFocusEffect(
    useCallback(() => {
      if (session) void load();
    }, [load, session]),
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const saveReview = async (stop: SavedCourseStop, rating: number, body: string | null) => {
    if (!supabase) return;
    setReviewBusy(true);
    setReviewError(null);
    const { data, error: e } = await supabase.rpc(SAVE_STOP_REVIEW_RPC, { p_stop_id: stop.id, p_rating: rating, p_body: body });
    setReviewBusy(false);
    if (e) {
      console.log(`[course] review error=${e.message}`);
      setReviewError(describeCourseError(classifyCourseError(e)).title);
      return;
    }
    const review = toReview(data) ?? { rating, body, visitedAt: null };
    setCourse((c) => (c ? { ...c, stops: c.stops.map((s) => (s.id === stop.id ? { ...s, review } : s)) } : c));
    setEditing(null);
  };

  const toggleDone = async () => {
    if (!supabase || !course) return;
    setStatusBusy(true);
    const next = course.status === 'done' ? 'planned' : 'done';
    const { error: e } = await supabase.rpc(SET_COURSE_STATUS_RPC, { p_course_id: course.id, p_status: next });
    setStatusBusy(false);
    if (e) {
      const d = describeCourseError(classifyCourseError(e));
      Alert.alert(d.title, d.message);
      return;
    }
    setCourse({ ...course, status: next });
  };

  const remove = () => {
    if (!course) return;
    Alert.alert('코스를 지울까요?', '장소별 후기도 함께 지워져요. 저장한 장소는 그대로 남아요.', [
      { text: '취소', style: 'cancel' },
      {
        text: '지우기',
        style: 'destructive',
        onPress: async () => {
          if (!supabase) return;
          const { error: e } = await supabase.from('courses').delete().eq('id', course.id);
          if (e) {
            const d = describeCourseError(classifyCourseError(e));
            Alert.alert(d.title, d.message);
            return;
          }
          router.back();
        },
      },
    ]);
  };

  if (!session) {
    return (
      <View style={[styles.flex, styles.padded]}>
        {session === undefined ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
        ) : (
          <Message title="로그인이 필요해요" body="내 장소 탭에서 카카오로 로그인해 주세요." />
        )}
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.padded}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
    >
      <Stack.Screen options={{ title: course?.title ?? '코스' }} />
      {error ? (
        <Message tone="error" title={error.title} body={error.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}
      {course === undefined && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="코스 불러오는 중" /> : null}
      {course === null ? <Message title="코스를 찾을 수 없어요" body="이미 삭제됐을 수 있어요." /> : null}
      {course ? (
        <>
          <Summary course={course} />
          {course.stops.map((s, i) => (
            <CourseStopRow key={s.id} stop={s} index={i + 1}>
              {editing === s.id ? (
                <ReviewEditor
                  placeName={s.place_name}
                  initial={s.review}
                  busy={reviewBusy}
                  error={reviewError}
                  onSubmit={(rating, body) => void saveReview(s, rating, body)}
                  onCancel={() => {
                    setEditing(null);
                    setReviewError(null);
                  }}
                />
              ) : (
                <ReviewView stop={s} onEdit={() => {
                  setReviewError(null);
                  setEditing(s.id);
                }} />
              )}
            </CourseStopRow>
          ))}
          <Button
            label={statusBusy ? '바꾸는 중…' : course.status === 'done' ? '다녀오지 않은 코스로 되돌리기' : '이 코스 다녀왔어요'}
            variant={course.status === 'done' ? 'secondary' : 'primary'}
            onPress={() => void toggleDone()}
            disabled={statusBusy}
          />
          <Pressable accessibilityRole="button" accessibilityLabel={`${course.title} 코스 삭제`} onPress={remove} style={styles.deleteButton}>
            <Text style={styles.deleteText}>코스 삭제</Text>
          </Pressable>
        </>
      ) : null}
    </ScrollView>
  );
}

function Summary({ course }: { course: SavedCourse }) {
  const styles = useThemedStyles(makeStyles);
  const date = formatCourseDate(course.date);
  const distance = formatDistance(course.totalDistanceM);
  const progress = reviewProgress(course);
  const meta = [
    date ?? '날짜 미정',
    course.region,
    TRANSPORT_LABEL[course.transport],
    course.partySize ? `${course.partySize >= 5 ? '5명 이상' : `${course.partySize}명`}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <View style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        {course.title}
      </Text>
      <Text style={styles.muted}>{meta}</Text>
      <Text style={styles.meta}>
        {`장소 ${course.stops.length}곳${distance ? ` · 총 ${distance} (직선 거리)` : ''} · 후기 ${progress.done}/${progress.total}`}
        {course.status === 'done' ? ' · 다녀옴' : ''}
      </Text>
    </View>
  );
}

function ReviewView({ stop, onEdit }: { stop: SavedCourseStop; onEdit: () => void }) {
  const styles = useThemedStyles(makeStyles);
  if (!stop.review) {
    return (
      <Button
        label="후기 쓰기"
        variant="secondary"
        onPress={onEdit}
        accessibilityLabel={`${stop.place_name} 후기 쓰기`}
        accessibilityHint={stop.source === 'saved' ? '후기를 저장하면 내 장소에 가 봤어요로도 표시돼요' : undefined}
      />
    );
  }
  return (
    <View style={styles.review}>
      <Text style={styles.stars} accessibilityLabel={`별점 ${stop.review.rating}점`}>
        {ratingStars(stop.review.rating)}
      </Text>
      {stop.review.body ? <Text style={styles.muted}>{stop.review.body}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={`${stop.place_name} 후기 고치기`} onPress={onEdit} hitSlop={spacing.sm}>
        <Text style={styles.link}>후기 고치기</Text>
      </Pressable>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.xl,
      gap: spacing.sm,
    },
    title: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    review: { gap: spacing.xs, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.md },
    stars: { fontSize: fontSize.bodyLarge, color: c.accent },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    deleteButton: { alignSelf: 'center', paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
    deleteText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
  });
