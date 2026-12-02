import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Keyboard, Linking, Platform, RefreshControl, ScrollView, StyleSheet, Switch, Text, View, type ScrollViewInstance } from 'react-native';

import { Button } from '@/components/Button';
import { CourseMap } from '@/components/CourseMap';
import { CourseSheet } from '@/components/CourseSheet';
import { CourseTimelineRow } from '@/components/CourseTimelineRow';
import { Message } from '@/components/Message';
import { Appear } from '@/components/Motion';
import { PressableScale } from '@/components/PressableScale';
import { ReviewEditor } from '@/components/ReviewEditor';
import { useSession } from '@/lib/auth';
import {
  classifyCourseError,
  describeCourseError,
  selectCoursesWithFallback,
  formatCourseDate,
  ratingStars,
  reviewProgress,
  SAVE_STOP_REVIEW_RPC,
  SET_COURSE_STATUS_RPC,
  toReview,
  toSavedCourses,
  TRANSPORT_LABEL,
  localDateString,
  type SavedCourse,
  type SavedCourseStop,
} from '@/lib/course';
import { courseMapVisible, kakaoRouteUrl, sheetHeights, unmappedNotice, type SheetSnap } from '@/lib/courseMap';
import {
  ACTIVATE_COURSE_RPC,
  canActivate,
  courseWatchSupported,
  describeWatchStart,
  formatUntil,
  isActiveNow,
  watchEndsAt,
} from '@/lib/courseVisit';
import { currentWatchCourseId, markStopReviewed, startCourseWatch, stopCourseWatch } from '@/lib/courseWatch';
import { alertFailure, haptic } from '@/lib/haptics';
import {
  ACCEPT_COURSE_TERMS_RPC,
  COURSE_TERMS_ACCEPTED_RPC,
  isTermsRequired,
  publishConfirm,
  SET_COURSE_PUBLIC_RPC,
  SET_REVIEW_BODY_PUBLIC_RPC,
} from '@/lib/publicCourses';
import { afterSelect, draftOf, dropDraft, putDraft, type CourseSelection, type ReviewDrafts } from '@/lib/reviewDraft';
import { supabase } from '@/lib/supabase';
import { useWalkRoutes } from '@/lib/useWalkRoutes';
import { routeLoader } from '@/lib/walkingRouteNative';
import { routeNotice, shortLegCount, totalText, type WalkRoutes } from '@/lib/walkRoute';
import { courseMap, duration, fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 코스 상세 (/course/[id]): 위는 코스 지도(번호 핀·순서를 잇는 선), 아래는 시트에 칸 목록 (docs/product/course-map.md).
 * 걷는 구간은 Apple 도보 경로를 받아 실선과 실제 시간으로 바꾼다 (lib/useWalkRoutes, 못 받으면 점선과 어림값).
 * 목록의 칸이나 핀을 누르면 서로 강조되고 카메라가 움직인다. 지도를 못 그리면(iOS 외·좌표 없음·범위가 너무 넓음) 목록만 보여 준다.
 * 칸을 펼치면 지도 버튼과 장소별 후기(별점 1~5 + 글) 작성·수정,
 * "다녀왔어요" 표시(rpc/set_course_status), 코스 삭제(courses 행 직접 삭제, 칸·후기는 cascade).
 * 후기를 저장하면 그 칸이 저장 장소일 때 서버가 "가 봤어요"도 함께 표시한다 (rpc/save_stop_review).
 * 2차: "오늘 이 코스로 가요"(rpc/activate_course) → 위치 "항상 허용"을 물어 기기 안 지오펜싱으로 도착을 감지하고 로컬 알림
 * (lib/courseWatch). 거부하면 알림 없이 진행한다 (사용자 결정 2). 도착 알림을 누르면 ?review=<칸 id> 로 열려 후기 입력을 띄운다.
 * Android 는 도착 감시를 하지 않는다 (수동 후기).
 * 3차: 공개로 바꿀 때 노출 항목·직접 추가한 장소 경고와 (처음이면) 이용 규칙 동의를 확인한다 (rpc/accept_course_terms).
 */
export default function CourseDetailScreen() {
  const params = useLocalSearchParams<{ id?: string; review?: string }>();
  const courseId = typeof params.id === 'string' ? params.id : '';
  const reviewParam = typeof params.review === 'string' ? params.review : null;
  const reviewParamDone = useRef(false);
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [course, setCourse] = useState<SavedCourse | null | undefined>(undefined); // undefined = 읽는 중, null = 없음
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // 지도·목록에서 고른 칸(null = 코스 전체)과 후기 입력 중인 칸 (한 번에 하나)
  const [selection, setSelection] = useState<CourseSelection>({ selectedId: null, editingId: null });
  const { selectedId, editingId: editing } = selection;
  // 쓰다 만 후기. 다른 칸을 골라도 남고, 취소하거나 저장하면 지운다
  const [drafts, setDrafts] = useState<ReviewDrafts>({});
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  // 이 기기에서 도착 감시 중인 코스 id (null = 감시 없음)
  const [watchingId, setWatchingId] = useState<string | null>(null);
  const [watchNotice, setWatchNotice] = useState<{ title: string; message: string; openSettings?: boolean } | null>(null);
  const [publicBusy, setPublicBusy] = useState(false);
  const [locationVersion, setLocationVersion] = useState(0);
  const [routeAttempt, setRouteAttempt] = useState(0);
  const [snap, setSnap] = useState<SheetSnap>('half');
  const [bodyHeight, setBodyHeight] = useState(0);
  const listRef = useRef<ScrollViewInstance>(null);
  const listTop = useRef(0);
  const rowTop = useRef(new Map<string, number>());
  const pendingRow = useRef<string | null>(null);
  const hasMap = !!course && courseMapVisible(Platform.OS, course.stops);
  // 경로는 Apple 지도 위에서만 쓰므로 지도가 없으면 받지 않는다
  const routes = useWalkRoutes(hasMap && course ? course.stops : null, course?.transport ?? 'walk', routeAttempt);
  // 반이나 접힌 높이에서는 키보드가 시트를 모두 가린다
  useEffect(() => {
    if (snap !== 'full') Keyboard.dismiss();
  }, [snap]);
  const heights = useMemo(() => sheetHeights(bodyHeight, courseMap.sheet), [bodyHeight]);

  // 기다리던 칸으로 옮긴다. 아직 그려지지 않았으면 그 행의 onLayout 이 다시 부른다
  const flushScroll = useCallback(() => {
    // 펼쳐진 뒤의 위치로 옮긴다
    setTimeout(() => {
      const id = pendingRow.current;
      const y = id === null ? undefined : rowTop.current.get(id);
      if (y === undefined || !listRef.current) return;
      pendingRow.current = null;
      listRef.current.scrollTo({ y: Math.max(0, listTop.current + y), animated: true });
    }, duration.press);
  }, []);

  const scrollToRow = useCallback(
    (id: string) => {
      pendingRow.current = id;
      flushScroll();
    },
    [flushScroll],
  );

  const select = useCallback(
    (id: string | null, from: 'map' | 'list') => {
      // 후기를 저장하는 동안에는 입력이 닫히지 않게 선택을 바꾸지 않는다
      if (reviewBusy) return;
      const next = afterSelect(selection, id, drafts, reviewBusy);
      setSelection(next);
      setReviewError(null);
      pendingRow.current = null;
      if (id === null) return;
      if (from === 'map') {
        haptic('selection');
        setSnap((s) => (s === 'peek' ? 'half' : s));
        scrollToRow(id);
      } else {
        // 다 펼친 목록에서 고르면 지도가 보이게 반으로 내린다
        setSnap('half');
        scrollToRow(id);
      }
    },
    [drafts, reviewBusy, scrollToRow, selection],
  );

  const load = useCallback(async () => {
    if (!supabase || !courseId) return;
    const client = supabase;
    const { data, error: e } = await selectCoursesWithFallback((select) =>
      client.from('courses').select(select).eq('id', courseId).order('position', { referencedTable: 'course_stops', ascending: true }),
    );
    if (e) {
      console.log(`[course] detail error=${e.message}`);
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    setError(null);
    setCourse(toSavedCourses(data)[0] ?? null);
    setWatchingId(await currentWatchCourseId());
  }, [courseId]);

  // 도착 알림으로 열렸으면 그 칸의 후기 입력을 한 번 띄운다
  useEffect(() => {
    if (!course || !reviewParam || reviewParamDone.current) return;
    reviewParamDone.current = true;
    if (course.stops.some((s) => s.id === reviewParam)) {
      setSelection({ selectedId: reviewParam, editingId: reviewParam });
      setSnap('full');
      scrollToRow(reviewParam);
    }
  }, [course, reviewParam, scrollToRow]);

  useFocusEffect(
    useCallback(() => {
      if (session) void load();
      setRouteAttempt((n) => n + 1);
    }, [load, session]),
  );

  const onRefresh = async () => {
    setRefreshing(true);
    routeLoader?.retryFailed();
    setRouteAttempt((n) => n + 1);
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
      haptic('error');
      setReviewError(describeCourseError(classifyCourseError(e)).title);
      return;
    }
    haptic('success');
    Keyboard.dismiss();
    const review = toReview(data) ?? { rating, body, visitedAt: null };
    const stops = course ? course.stops.map((s) => (s.id === stop.id ? { ...s, review } : s)) : [];
    setCourse((c) => (c ? { ...c, stops: c.stops.map((s) => (s.id === stop.id ? { ...s, review } : s)) } : c));
    setDrafts((d) => dropDraft(d, stop.id));
    setSelection((s) => ({ ...s, editingId: null }));
    scrollToRow(stop.id);
    if (course && watchingId === course.id) {
      await markStopReviewed(course.id, stop.id, stops);
      setWatchingId(await currentWatchCourseId());
    }
  };

  const activate = () => {
    if (!course) return;
    Alert.alert(
      '오늘 이 코스로 가요',
      courseWatchSupported(Platform.OS)
        ? '코스 장소에 20분 넘게 머물면 "이용하셨나요?" 알림을 보내 드려요. 앱을 닫아 두어도 알림을 받으려면 위치 권한을 "항상 허용"으로 골라 주세요. 위치는 기기 안에서만 쓰고 서버로 보내지 않으며, 12시간이 지나면 멈춰요.'
        : '이 기기에서는 도착 알림을 보내지 않아요. 다녀온 곳의 후기는 코스 화면에서 직접 쓸 수 있어요.',
      [
        { text: '취소', style: 'cancel' },
        { text: '시작하기', onPress: () => void doActivate() },
      ],
    );
  };

  const doActivate = async () => {
    if (!supabase || !course) return;
    setStatusBusy(true);
    setWatchNotice(null);
    const { data, error: e } = await supabase.rpc(ACTIVATE_COURSE_RPC, { p_course_id: course.id });
    if (e) {
      setStatusBusy(false);
      const kind = classifyCourseError(e);
      const d = kind === 'bad_request'
        ? { title: '오늘 날짜의 코스만 시작할 수 있어요', message: '코스 날짜를 확인해 주세요.' }
        : describeCourseError(kind);
      alertFailure(d.title, d.message);
      return;
    }
    const row = (Array.isArray(data) ? data[0] : data) as { activated_at?: unknown; course_date?: unknown } | null;
    const activatedAt = typeof row?.activated_at === 'string' ? row.activated_at : new Date().toISOString();
    const date = typeof row?.course_date === 'string' ? row.course_date : course.date;
    const next: SavedCourse = { ...course, status: 'active', activatedAt, date };
    haptic('success');
    setCourse(next);
    const r = await startCourseWatch(next, activatedAt);
    setWatchingId(await currentWatchCourseId());
    setLocationVersion((v) => v + 1);
    setWatchNotice(describeWatchStart(r));
    setStatusBusy(false);
  };

  const finish = async () => {
    if (!supabase || !course) return;
    setStatusBusy(true);
    const { error: e } = await supabase.rpc(SET_COURSE_STATUS_RPC, { p_course_id: course.id, p_status: 'planned' });
    if (watchingId === course.id) await stopCourseWatch();
    setStatusBusy(false);
    setWatchNotice(null);
    setWatchingId(await currentWatchCourseId());
    if (e) {
      const d = describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
      return;
    }
    setCourse({ ...course, status: 'planned', activatedAt: null });
  };

  const toggleDone = async () => {
    if (!supabase || !course) return;
    setStatusBusy(true);
    const next = course.status === 'done' ? 'planned' : 'done';
    const { error: e } = await supabase.rpc(SET_COURSE_STATUS_RPC, { p_course_id: course.id, p_status: next });
    if (!e && watchingId === course.id) {
      await stopCourseWatch();
      setWatchingId(null);
    }
    setStatusBusy(false);
    if (e) {
      const d = describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
      return;
    }
    if (next === 'done') haptic('success');
    setCourse({ ...course, status: next, activatedAt: null });
  };

  const applyPublic = async (value: boolean) => {
    if (!supabase || !course) return;
    const prev = course.isPublic;
    setCourse((c) => (c ? { ...c, isPublic: value } : c));
    const { error: e } = await supabase.rpc(SET_COURSE_PUBLIC_RPC, { p_course_id: course.id, p_public: value });
    if (e) {
      setCourse((c) => (c ? { ...c, isPublic: prev } : c));
      const d = isTermsRequired(e)
        ? { title: '이용 규칙 동의가 필요해요', message: '다시 공개를 켜서 이용 규칙에 동의해 주세요.' }
        : describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
    }
  };

  // 공개 끄기는 바로, 켜기는 노출 항목·직접 추가한 장소·이용 규칙(처음 한 번)을 확인한 뒤에
  const setPublic = async (value: boolean) => {
    if (!supabase || !course || publicBusy) return;
    if (!value) {
      await applyPublic(false);
      return;
    }
    const client = supabase;
    setPublicBusy(true);
    const placeIds = course.stops.map((s) => s.place_id).filter((id): id is string => typeof id === 'string');
    const [terms, places] = await Promise.all([
      client.rpc(COURSE_TERMS_ACCEPTED_RPC),
      placeIds.length > 0 ? client.from('places').select('id, origin').in('id', placeIds) : Promise.resolve({ data: [], error: null }),
    ]);
    setPublicBusy(false);
    if (terms.error) console.log(`[course] terms check error=${terms.error.message}`);
    if (places.error) console.log(`[course] places origin error=${places.error.message}`);
    const termsAccepted = !terms.error && typeof terms.data === 'string';
    const userAdded = new Set(
      (Array.isArray(places.data) ? (places.data as Array<{ id?: unknown; origin?: unknown }>) : [])
        .filter((p) => p.origin === 'user' && typeof p.id === 'string')
        .map((p) => p.id as string),
    );
    const c = publishConfirm({ stops: course.stops, userAddedPlaceIds: userAdded, termsAccepted });
    Alert.alert(c.title, c.message, [
      { text: '취소', style: 'cancel' },
      {
        text: c.confirmLabel,
        onPress: async () => {
          if (!termsAccepted) {
            const { error: e } = await client.rpc(ACCEPT_COURSE_TERMS_RPC);
            if (e) {
              const d = describeCourseError(classifyCourseError(e));
              alertFailure(d.title, d.message);
              return;
            }
          }
          await applyPublic(true);
        },
      },
    ]);
  };

  const setBodyPublic = async (stop: SavedCourseStop, value: boolean) => {
    if (!supabase || !stop.review) return;
    const update = (v: boolean) =>
      setCourse((c) => (c ? { ...c, stops: c.stops.map((s) => (s.id === stop.id && s.review ? { ...s, review: { ...s.review, bodyPublic: v } } : s)) } : c));
    update(value);
    const { error: e } = await supabase.rpc(SET_REVIEW_BODY_PUBLIC_RPC, { p_stop_id: stop.id, p_public: value });
    if (e) {
      update(!value);
      const d = describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
    }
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
          haptic('destructive');
          if (watchingId === course.id) await stopCourseWatch();
          const { error: e } = await supabase.from('courses').delete().eq('id', course.id);
          if (e) {
            const d = describeCourseError(classifyCourseError(e));
            alertFailure(d.title, d.message);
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

  const selectedIndex = course ? course.stops.findIndex((s) => s.id === selectedId) : -1;
  const refresh = <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />;

  const content = course ? (
    <>
      <ActivePanel
        course={course}
        watching={watchingId === course.id}
        busy={statusBusy}
        notice={watchNotice}
        onActivate={activate}
        onFinish={() => void finish()}
      />
      <View
        onLayout={(e) => {
          listTop.current = e.nativeEvent.layout.y;
        }}
      >
        {course.stops.map((s, i) => (
          <CourseTimelineRow
            key={s.id}
            stop={s}
            previous={i > 0 ? course.stops[i - 1] : null}
            index={i}
            transport={course.transport}
            routes={routes}
            selected={selectedId === s.id}
            hasMap={hasMap}
            onPress={() => select(selectedId === s.id ? null : s.id, 'list')}
            onLayout={(e) => {
              rowTop.current.set(s.id, e.nativeEvent.layout.y);
              if (pendingRow.current === s.id) flushScroll();
            }}
          >
            {editing === s.id ? (
              <ReviewEditor
                placeName={s.place_name}
                draft={draftOf(drafts, s.id, s.review)}
                onChange={(d) => setDrafts((all) => putDraft(all, s.id, d, s.review))}
                busy={reviewBusy}
                error={reviewError}
                onFocus={() => setSnap('full')}
                onSubmit={(rating, body) => void saveReview(s, rating, body)}
                onCancel={() => {
                  setDrafts((all) => dropDraft(all, s.id));
                  setSelection((x) => ({ ...x, editingId: null }));
                  setReviewError(null);
                }}
              />
            ) : (
              <ReviewView
                stop={s}
                coursePublic={course.isPublic}
                onBodyPublic={(v) => void setBodyPublic(s, v)}
                onEdit={() => {
                  setReviewError(null);
                  setSelection({ selectedId: s.id, editingId: s.id });
                  setSnap('full');
                  scrollToRow(s.id);
                }}
              />
            )}
          </CourseTimelineRow>
        ))}
      </View>
      <RouteFooter course={course} routes={routes} hasMap={hasMap} />
      <View style={styles.card}>
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>다른 사람에게 공개</Text>
          <Switch
            value={course.isPublic}
            disabled={publicBusy}
            onValueChange={(v) => void setPublic(v)}
            trackColor={{ true: colors.accent, false: colors.surfaceMuted }}
            accessibilityLabel="이 코스를 다른 사람에게 공개"
          />
        </View>
        <Text style={styles.meta}>
          공개하면 코스 이름·동네·공개 시각과 장소 이름·주소·지도 위치·별점이 익명 닉네임으로 보여요. 날짜·인원과 후기 글은 보이지 않고, 글은 장소마다 따로 공개할 수 있어요. 후기 글을 고치면 글 공개가 꺼져요.
        </Text>
      </View>
      <Button
        label={statusBusy ? '바꾸는 중…' : course.status === 'done' ? '다녀오지 않은 코스로 되돌리기' : '이 코스 다녀왔어요'}
        variant={course.status === 'done' ? 'secondary' : 'primary'}
        onPress={() => void toggleDone()}
        disabled={statusBusy}
      />
      <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${course.title} 코스 삭제`} onPress={remove} style={styles.deleteButton}>
        <Text style={styles.deleteText}>코스 삭제</Text>
      </PressableScale>
    </>
  ) : null;

  const status = (
    <>
      {error ? (
        <Message tone="error" title={error.title} body={error.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      ) : null}
      {course === undefined && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="코스 불러오는 중" /> : null}
      {course === null ? <Message title="코스를 찾을 수 없어요" body="이미 삭제됐을 수 있어요." /> : null}
    </>
  );

  if (!course || !hasMap) {
    return (
      <ScrollView ref={listRef} style={styles.flex} contentContainerStyle={styles.padded} keyboardShouldPersistTaps="handled" refreshControl={refresh}>
        <Stack.Screen options={{ title: course?.title ?? '코스' }} />
        {status}
        {course ? (
          <Appear style={styles.stack}>
            <Summary course={course} routes={routes} />
            {content}
          </Appear>
        ) : null}
      </ScrollView>
    );
  }

  // 다 펼치면 지도가 가려지므로 카메라는 반 펼침 기준으로 둔다
  const covered = snap === 'peek' ? heights.peek : heights.half;
  return (
    <View style={styles.flex} onLayout={(e) => setBodyHeight(e.nativeEvent.layout.height)}>
      <Stack.Screen options={{ title: course.title }} />
      {bodyHeight > 0 ? (
        <Appear style={styles.flex}>
          <CourseMap
            stops={course.stops}
            routes={routes}
            selected={selectedIndex >= 0 ? selectedIndex : null}
            onSelect={(i) => select(i === null ? null : course.stops[i]?.id ?? null, 'map')}
            coveredBottom={covered}
            covered={snap === 'full'}
            locationVersion={locationVersion}
          />
          <CourseSheet heights={heights} snap={snap} onSnap={setSnap} header={<Summary course={course} routes={routes} titleInHeader />}>
            <ScrollView
              ref={listRef}
              style={styles.sheetScroll}
              contentContainerStyle={[styles.sheetContent, { paddingBottom: heights.full - heights[snap] + spacing.xxl }]}
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              keyboardDismissMode="interactive"
              refreshControl={refresh}
            >
              {status}
              {content}
            </ScrollView>
          </CourseSheet>
        </Appear>
      ) : null}
    </View>
  );
}

/** 코스 전체 길찾기와 안내. 지도에 없는 칸이 있으면 알려 준다 */
function RouteFooter({ course, routes, hasMap }: { course: SavedCourse; routes: WalkRoutes; hasMap: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const url = course.stops.length > 2 ? kakaoRouteUrl(course.stops, course.transport) : null;
  const missing = hasMap ? unmappedNotice(course.stops) : null;
  const notice = routeNotice(course.stops.length, routes.size, hasMap, shortLegCount(course.stops.map((x) => x.leg_distance_m)));
  return (
    <View style={styles.footer}>
      {missing ? <Text style={styles.meta}>{missing}</Text> : null}
      {notice ? <Text style={styles.meta}>{notice}</Text> : null}
      {url ? (
        <Button
          label="카카오맵에서 전체 길찾기"
          variant="secondary"
          onPress={() => {
            Linking.openURL(url).catch((e) => console.log(`[course] route open failed: ${String(e)}`));
          }}
        />
      ) : null}
    </View>
  );
}

function ActivePanel({
  course,
  watching,
  busy,
  notice,
  onActivate,
  onFinish,
}: {
  course: SavedCourse;
  watching: boolean;
  busy: boolean;
  notice: { title: string; message: string; openSettings?: boolean } | null;
  onActivate: () => void;
  onFinish: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const noticeView = notice ? (
    <>
      <Text style={styles.meta}>{`${notice.title} · ${notice.message}`}</Text>
      {notice.openSettings ? (
        <Button label="설정 앱에서 위치 권한 바꾸기" variant="secondary" onPress={() => void Linking.openSettings()} />
      ) : null}
    </>
  ) : null;
  const now = new Date();
  if (isActiveNow(course, now)) {
    const end = watchEndsAt(course.activatedAt);
    return (
      <View style={[styles.card, styles.activeCard]} accessibilityRole="summary">
        <Text style={styles.activeTitle}>코스 진행 중</Text>
        <Text style={styles.muted}>
          {watching
            ? `${end ? formatUntil(end) : ''} 코스 장소에 20분 넘게 머물면 후기 알림을 보내요.`
            : '이 기기에서는 도착 알림이 꺼져 있어요. 다녀온 곳의 후기는 아래 목록에서 장소를 눌러 쓸 수 있어요.'}
        </Text>
        {noticeView}
        <Button label={busy ? '끝내는 중…' : '코스 끝내기'} variant="secondary" onPress={onFinish} disabled={busy} />
      </View>
    );
  }
  if (!canActivate(course, localDateString(now))) return null;
  return (
    <View style={styles.card}>
      <Text style={styles.muted}>오늘 이 코스로 다녀오면, 장소에 도착한 뒤 후기 알림을 보내 드려요.</Text>
      {noticeView}
      <Button label={busy ? '시작하는 중…' : '오늘 이 코스로 가요'} onPress={onActivate} disabled={busy} />
    </View>
  );
}

function Summary({ course, routes, titleInHeader = false }: { course: SavedCourse; routes: WalkRoutes; /** 화면 헤더에 제목이 있어 시트에서는 뺀다 */ titleInHeader?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const date = formatCourseDate(course.date);
  const total = totalText(course.stops.map((x) => x.leg_distance_m), course.transport, routes);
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
    <View style={styles.summary}>
      {titleInHeader ? null : (
        <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
          {course.title}
        </Text>
      )}
      <Text style={titleInHeader ? styles.summaryMain : styles.meta}>{meta}</Text>
      <Text style={styles.meta}>
        {`장소 ${course.stops.length}곳${total ? ` · ${total}` : ''} · 후기 ${progress.done}/${progress.total}`}
        {course.status === 'done' ? ' · 다녀옴' : ''}
      </Text>
    </View>
  );
}

function ReviewView({
  stop,
  coursePublic,
  onBodyPublic,
  onEdit,
}: {
  stop: SavedCourseStop;
  coursePublic: boolean;
  onBodyPublic: (value: boolean) => void;
  onEdit: () => void;
}) {
  const { colors } = useTheme();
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
      {coursePublic && stop.review.body ? (
        <View style={styles.switchRow}>
          <Text style={styles.meta}>후기 글도 공개</Text>
          <Switch
            value={stop.review.bodyPublic === true}
            onValueChange={onBodyPublic}
            trackColor={{ true: colors.accent, false: colors.surfaceMuted }}
            accessibilityLabel={`${stop.place_name} 후기 글 공개`}
          />
        </View>
      ) : null}
      <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${stop.place_name} 후기 고치기`} onPress={onEdit} hitSlop={spacing.sm}>
        <Text style={styles.link}>후기 고치기</Text>
      </PressableScale>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    sheetScroll: { flex: 1 },
    sheetContent: { paddingHorizontal: spacing.xl, gap: spacing.lg },
    footer: { gap: spacing.sm },
    summaryMain: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    summary: { gap: spacing.xs },
    /** 불러온 코스 내용 묶음 (padded 와 같은 간격) */
    stack: { gap: spacing.lg },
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
    activeCard: { borderColor: c.accent },
    switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
    switchLabel: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    activeTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.accentText },
    deleteButton: { alignSelf: 'center', paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
    deleteText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
  });
