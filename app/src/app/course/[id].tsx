import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Keyboard, Linking, Platform, RefreshControl, StyleSheet, Switch, Text, View, type ScrollViewInstance } from 'react-native';

import { Button } from '@/components/Button';
import { CourseMap } from '@/components/CourseMap';
import { CourseSheet } from '@/components/CourseSheet';
import { CourseTimelineRow } from '@/components/CourseTimelineRow';
import { KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { Appear } from '@/components/Motion';
import { LinkRow, TextLink } from '@/components/friends/FriendUi';
import { DateChips } from '@/components/DateChips';
import { NextTogether } from '@/components/NextTogether';
import { PressableScale } from '@/components/PressableScale';
import { ReviewEditor } from '@/components/ReviewEditor';
import { useSendPlan } from '@/components/SendPlan';
import { authDeps, useSession } from '@/lib/auth';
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
import { refreshPlanReminders } from '@/lib/planReminderSync';
import { attachCourse, setCourseDate, setPollCourse } from '@/lib/pollCourseApi';
import { courseDateMax, describePollsFailure, pollOfCourse, pollsClient, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { shareCourse } from '@/lib/pollShare';
import { peekInbox } from '@/lib/receivedApi';
import { againIfLost, changedPlan, describePlanFailure, type ReceivedPlan } from '@/lib/receivedPlans';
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
import { useForegroundFocus } from '@/lib/useForegroundFocus';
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

  /** 저장 장소인 칸의 게시물과 방문 여부 (장소 id별). 지운 장소는 없다 */
  const [savedPlaces, setSavedPlaces] = useState<ReadonlyMap<string, { postId: string; visited: boolean }>>(new Map());
  /** 코스를 붙인 투표가 허용하는 마지막 날짜 (null = 제한 없음) */
  const [dateMax, setDateMax] = useState<string | null>(null);
  /** 늦게 온 앞 결과가 새 결과나 방금 바꾼 상태를 덮어쓰지 않게 한다 */
  const turn = useRef(0);
  const working = useRef(false);
  working.current = reviewBusy || statusBusy || publicBusy;

  const load = useCallback(async () => {
    if (!supabase || !courseId || working.current) return;
    const client = supabase;
    const mine = ++turn.current;
    const { data, error: e } = await selectCoursesWithFallback((select) =>
      client.from('courses').select(select).eq('id', courseId).order('position', { referencedTable: 'course_stops', ascending: true }),
    );
    if (mine !== turn.current || working.current) return;
    if (e) {
      console.log(`[course] detail error=${e.message}`);
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    setError(null);
    const found = toSavedCourses(data)[0] ?? null;
    setCourse(found);
    setWatchingId(await currentWatchCourseId());
    const ids = (found?.stops ?? []).flatMap((s) => s.place_id ?? []);
    if (ids.length === 0) return;
    const { data: rows, error: pe } = await client.from('places').select('id,post_id,visited_at').in('id', ids);
    if (pe || mine !== turn.current) return;
    setSavedPlaces(new Map((rows as Array<{ id: string; post_id: string; visited_at: string | null }>).map((r) => [r.id, { postId: r.post_id, visited: r.visited_at !== null }])));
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

  const signedIn = Boolean(session);
  const enter = useCallback(() => {
    if (signedIn) void load();
    setRouteAttempt((n) => n + 1);
  }, [load, signedIn]);
  useForegroundFocus(enter, NOOP);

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
    if (stop.place_id !== null) {
      const placeId = stop.place_id;
      setSavedPlaces((m) => (m.has(placeId) ? new Map(m).set(placeId, { postId: m.get(placeId)?.postId as string, visited: true }) : m));
    }
    const review = toReview(data) ?? { rating, body, visitedAt: null };
    const stops = course ? course.stops.map((s) => (s.id === stop.id ? { ...s, review } : s)) : [];
    setCourse((c) => (c ? { ...c, stops: c.stops.map((s) => (s.id === stop.id ? { ...s, review } : s)) } : c));
    setDrafts((d) => dropDraft(d, stop.id));
    setSelection((s) => ({ ...s, editingId: null }));
    // 마지막 후기면 맨 위의 다녀옴 제안이 보이게 한다
    if (course && course.status !== 'done' && stops.every((s) => s.review !== null)) listRef.current?.scrollTo({ y: 0, animated: true });
    else scrollToRow(stop.id);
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

  /** 진행 중인 코스의 도착 알림을 다시 켠다 */
  const restartWatch = async () => {
    if (!course?.activatedAt || working.current) return;
    setStatusBusy(true);
    const r = await startCourseWatch(course, course.activatedAt);
    setWatchingId(await currentWatchCourseId());
    setLocationVersion((v) => v + 1);
    setWatchNotice(describeWatchStart(r));
    setStatusBusy(false);
  };

  const confirmFinish = () =>
    Alert.alert('코스를 끝낼까요?', '다녀온 코스로 남기거나 다음에 다시 갈 수 있게 둘 수 있어요.', [
      { text: '다음에 갈게요', style: 'cancel', onPress: () => void finish() },
      { text: '다녀왔어요', onPress: () => void toggleDone() },
    ]);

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
    refreshPlanReminders();
  };

  /** 담은 뒤 내용이 바뀐 약속을 다시 담았다. 칸이 바뀌므로 고른 칸과 쓰던 후기를 비운다 */
  const reloadReceived = () => {
    setSelection({ selectedId: null, editingId: null });
    setDrafts({});
    rowTop.current.clear();
    void load();
    refreshPlanReminders();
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
    setWatchNotice(null);
    refreshPlanReminders();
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
          refreshPlanReminders();
          if (router.canGoBack()) router.back();
          else router.replace('/course');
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
          <LoginPrompt path={`/course/${courseId}${reviewParam ? `?review=${reviewParam}` : ''}`} body="카카오로 로그인하면 이 코스를 이어서 볼 수 있어요." />
        )}
      </View>
    );
  }

  const selectedIndex = course ? course.stops.findIndex((s) => s.id === selectedId) : -1;
  const refresh = <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />;

  const content = course ? (
    <>
      {course.receivedToken ? <ReceivedChange key={`received:${course.id}`} courseId={course.id} token={course.receivedToken} onReplaced={reloadReceived} /> : null}
      <ActivePanel
        course={course}
        watching={watchingId === course.id}
        busy={statusBusy}
        notice={watchNotice}
        onActivate={activate}
        onFinish={confirmFinish}
        onWatch={() => void restartWatch()}
        onDone={() => void toggleDone()}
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
            visited={s.place_id !== null && savedPlaces.get(s.place_id)?.visited === true}
            onOpenPost={s.place_id !== null && savedPlaces.has(s.place_id) ? () => router.push({ pathname: '/post/[id]', params: { id: savedPlaces.get(s.place_id as string)?.postId as string, place: s.place_id as string } }) : undefined}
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
      {course.receivedToken !== undefined && course.status === 'planned' ? (
        <CourseDate key={`date:${course.id}`} course={course} max={dateMax} onOpen={() => setSnap('full')} onChanged={(date) => {
          turn.current += 1;
          setCourse((c) => (c ? { ...c, date } : c));
          refreshPlanReminders();
        }} />
      ) : null}
      {course.receivedToken ? null : <SharedWithFriends key={course.id} course={course} onDateMax={setDateMax} />}
      {course.receivedToken ? null : <View style={styles.card}>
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
      </View>}
      <Button
        label={statusBusy ? '바꾸는 중…' : course.status === 'done' ? '다녀오지 않은 코스로 되돌리기' : '이 코스 다녀왔어요'}
        variant={course.status === 'done' ? 'secondary' : 'primary'}
        onPress={() => void toggleDone()}
        disabled={statusBusy}
      />
      {course.status === 'done' ? <LinkRow><NextTogether /></LinkRow> : null}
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
      {course === null ? (
        <Message title="코스를 찾을 수 없어요" body="이미 삭제됐을 수 있어요.">
          <Button label="코스 목록 보기" variant="secondary" onPress={() => router.dismissTo('/course')} />
        </Message>
      ) : null}
    </>
  );

  if (!course || !hasMap) {
    return (
      <KeyboardFormScroll ref={listRef} style={styles.flex} contentContainerStyle={styles.padded} refreshControl={refresh}>
        <Stack.Screen options={{ title: course?.title ?? '코스' }} />
        {status}
        {course ? (
          <Appear style={styles.stack}>
            <Summary course={course} routes={routes} />
            {content}
          </Appear>
        ) : null}
      </KeyboardFormScroll>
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
            <KeyboardFormScroll
              ref={listRef}
              style={styles.sheetScroll}
              contentContainerStyle={[styles.sheetContent, { paddingBottom: heights.full - heights[snap] + spacing.xxl }]}
              refreshControl={refresh}
            >
              {status}
              {content}
            </KeyboardFormScroll>
          </CourseSheet>
        </Appear>
      ) : null}
    </View>
  );
}

/** 투표 링크에서 친구에게 보이는 코스일 때만: 다시 보내기, 공유 멈추기(되돌릴 수 있어 묻지 않는다) */
function SharedWithFriends({ course, onDateMax }: { course: SavedCourse; onDateMax: (max: string | null) => void }) {
  const styles = useThemedStyles(makeStyles);
  const [poll, setPoll] = useState<OwnerPoll | null>(null);
  const [stopped, setStopped] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const turn = useRef(0);
  const courseId = course.id;
  const visible = useRef(true);
  const sender = useSendPlan({ poll: stopped ? null : poll, onPoll: setPoll, here: () => visible.current });
  /** 친구가 보는 코스의 날짜를 이 화면에서 바꿨는지 */
  const [toldDate, setToldDate] = useState(course.date);
  const moved = toldDate !== course.date;
  useForegroundFocus(
    useCallback(() => {
      const mine = ++turn.current;
      visible.current = true;
      void withPollsAuth((t) => pollsClient.mine(t), authDeps).then((r) => {
        if (mine !== turn.current || !r.ok || running.current) return;
        const found = pollOfCourse(r.polls, courseId);
        onDateMax(courseDateMax(r.polls, courseId));
        // 방금 멈춘 공유는 되돌릴 수 있게 남긴다
        setPoll((p) => found ?? (p && r.polls.some((x) => x.id === p.id && x.courseId === null && x.decided === p.decided) ? p : null));
        setStopped(found === null);
      });
    }, [courseId, onDateMax]),
    useCallback(() => {
      turn.current += 1;
      visible.current = false;
    }, []),
  );
  if (!poll) return null;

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
  const stop = () => once(async () => {
    const r = await setPollCourse(poll.id, null);
    if (!r.ok) {
      const d = describePollsFailure(r);
      return alertFailure(d.title, d.message);
    }
    haptic('selection');
    setStopped(true);
    onDateMax(null);
  });
  const resume = () => once(async () => {
    const r = await attachCourse(poll, courseId);
    if (r.kind === 'failed') {
      const d = describePollsFailure(r.failure);
      return alertFailure(d.title, d.message);
    }
    if (r.kind === 'declined') return;
    haptic('success');
    setPoll(r.poll);
    setStopped(false);
    onDateMax(r.poll.planDateMax ?? null);
  });
  const share = () => shareCourse(poll, { id: course.id, date: moved || poll.planDate === undefined ? course.date : poll.planDate, places: course.stops.map((s) => s.place_name) });
  /** 이 화면에서 바꾼 날짜는 서버가 약속 날짜로도 저장했다 */
  const told = () => {
    if (moved) setPoll((p) => (p && p.planDate !== undefined ? { ...p, planDate: course.date } : p));
    setToldDate(course.date);
  };
  const resend = () => once(async () => {
    const to = await sender.choose();
    if (to === null) return;
    const ok = to.pairIds.length === 0 || (await sender.deliver(poll, to.pairIds)) !== null;
    if (to.link && visible.current) await share();
    if (ok || to.link) told();
  });
  const tell = () => once(async () => {
    await share();
    told();
  });
  return (
    <View>
      {moved && !stopped ? (
        <>
          <Text style={styles.meta} accessibilityLiveRegion="polite" lineBreakStrategyIOS="hangul-word">약속 날짜를 바꿨어요. 친구는 아직 모를 수 있어요.</Text>
          <LinkRow><TextLink label="바뀐 약속 알리기" accessibilityLabel="바뀐 약속을 친구에게 알리기" disabled={busy} onPress={() => void tell()} /></LinkRow>
        </>
      ) : null}
      <Text style={styles.meta} accessibilityLiveRegion="polite">{stopped ? '공유를 멈췄어요. 투표 링크에서 코스가 보이지 않아요.' : '투표 링크를 가진 사람에게 보이는 코스예요.'}</Text>
      <LinkRow>
        {stopped ? (
          <TextLink label="되돌리기" accessibilityLabel="코스 공유 멈추기 되돌리기" disabled={busy} onPress={() => void resume()} />
        ) : (
          <>
            <TextLink label="친구에게 다시 보내기" disabled={busy} onPress={() => void resend()} />
            <TextLink label="공유 멈추기" accessibilityLabel="투표 링크에서 코스 공유 멈추기" disabled={busy} onPress={() => void stop()} />
          </>
        )}
      </LinkRow>
      {sender.status(() => void resend())}
    </View>
  );
}

/** 저장한 코스의 날짜 바꾸기. 친구가 보는 코스면 약속 날짜도 함께 바뀐다 */
function CourseDate({ course, max, onOpen, onChanged }: { course: SavedCourse; max: string | null; onOpen: () => void; onChanged: (date: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const change = async (date: string | null) => {
    if (running.current) return;
    if (date === course.date) return setOpen(false);
    running.current = true;
    setBusy(true);
    const failed = await setCourseDate(course.id, date);
    running.current = false;
    setBusy(false);
    if (failed !== null) {
      const d = describeCourseError(failed);
      return alertFailure(d.title, d.message);
    }
    haptic('success');
    setOpen(false);
    onChanged(date);
  };
  return (
    <View>
      {open ? <DateChips title="언제 갈까요?" disabled={busy} date={course.date} max={max} onPick={(v) => void change(v)} /> : null}
      <LinkRow><TextLink label={open ? '날짜 그대로 두기' : '날짜 바꾸기'} accessibilityLabel={open ? '코스 날짜 그대로 두기' : '코스 날짜 바꾸기'} disabled={busy} onPress={() => {
        if (!open) onOpen();
        setOpen(!open);
      }} /></LinkRow>
    </View>
  );
}

/** 담은 약속이 바뀌었으면 다시 담기. 시작했거나 후기를 쓴 코스는 서버가 다시 담지 않는다 */
function ReceivedChange({ courseId, token, onReplaced }: { courseId: string; token: string; onReplaced: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const [plan, setPlan] = useState<ReceivedPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const turn = useRef(0);
  useForegroundFocus(
    useCallback(() => {
      const mine = ++turn.current;
      void peekInbox().then((box) => { if (mine === turn.current && !running.current) setPlan(changedPlan(box, courseId)); }).catch(() => undefined);
    }, [courseId]),
    useCallback(() => { turn.current += 1; }, []),
  );
  if (!plan) return null;
  const again = async () => {
    if (running.current) return;
    running.current = true;
    turn.current += 1;
    setBusy(true);
    const r = await againIfLost(() => withPollsAuth((t) => pollsClient.receive(token, true, t), authDeps));
    running.current = false;
    setBusy(false);
    if (!r.ok) {
      const d = describePlanFailure(r, { title: '다시 담지 못했어요', message: '잠시 뒤 다시 눌러 주세요.' });
      return alertFailure(d.title, d.message);
    }
    haptic('success');
    setPlan(null);
    onReplaced();
  };
  return (
    <View style={[styles.card, styles.activeCard]}>
      <Text style={styles.activeTitle} accessibilityLiveRegion="polite">약속이 바뀌었어요</Text>
      <Text style={styles.muted} lineBreakStrategyIOS="hangul-word">다시 담으면 장소와 순서, 날짜가 지금 약속대로 바뀌어요.</Text>
      <Button label={busy ? '담는 중…' : '다시 담기'} onPress={() => void again()} disabled={busy} />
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
            Linking.openURL(url).catch(() => console.log('[course] route open failed'));
          }}
        />
      ) : null}
    </View>
  );
}

const NOOP = () => {};

function ActivePanel({
  course,
  watching,
  busy,
  notice,
  onActivate,
  onFinish,
  onWatch,
  onDone,
}: {
  course: SavedCourse;
  watching: boolean;
  busy: boolean;
  notice: { title: string; message: string; openSettings?: boolean } | null;
  onActivate: () => void;
  onFinish: () => void;
  onWatch: () => void;
  onDone: () => void;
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
  // 후기를 모두 남겼으면 다녀온 코스로 남기기를 권한다
  const progress = reviewProgress(course);
  const allReviewed = course.status !== 'done' && progress.total > 0 && progress.done === progress.total;
  const doneView = (
    <>
      <Text style={styles.muted} accessibilityLiveRegion="polite">후기를 모두 남겼어요. 다녀온 코스로 남길까요?</Text>
      <Button label={busy ? '바꾸는 중…' : '다녀왔어요'} onPress={onDone} disabled={busy} />
    </>
  );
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
        {allReviewed ? doneView : null}
        {!watching && !allReviewed && courseWatchSupported(Platform.OS) && !notice?.openSettings ? (
          <Button label={busy ? '켜는 중…' : '도착 알림 켜기'} variant="secondary" onPress={onWatch} disabled={busy} accessibilityHint="코스 장소에 20분 넘게 머물면 알림을 보내요" />
        ) : null}
        <Button label={busy ? '끝내는 중…' : '코스 끝내기'} variant="secondary" onPress={onFinish} disabled={busy} />
      </View>
    );
  }
  if (allReviewed) return <View style={styles.card}>{doneView}</View>;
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
