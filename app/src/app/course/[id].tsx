import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Keyboard, Linking, Platform, RefreshControl, StyleSheet, Switch, Text, View, type ScrollViewInstance } from 'react-native';

import { Button } from '@/components/Button';
import { CourseMap } from '@/components/CourseMap';
import { CourseSheet } from '@/components/CourseSheet';
import { CourseTimelineRow } from '@/components/CourseTimelineRow';
import { ParkingLine } from '@/components/ParkingLine';
import { KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { Appear } from '@/components/Motion';
import { ConnectOffer } from '@/components/friends/ConnectOffer';
import { AlertOffer } from '@/components/friends/AlertOffer';
import { LinkRow, TextLink } from '@/components/friends/FriendUi';
import { DateChips } from '@/components/DateChips';
import { MoreButton, openMoreMenu, type MoreAction } from '@/components/MoreMenu';
import { NextTogether } from '@/components/NextTogether';
import { PressableScale } from '@/components/PressableScale';
import { ReviewEditor } from '@/components/ReviewEditor';
import { useSendPlan } from '@/components/SendPlan';
import { authDeps, useSession } from '@/lib/auth';
import { canOfferConnect, SAVED_NOTICE, showsSaved } from '@/lib/connect';
import { connectOffers } from '@/lib/connectStore';
import {
  classifyCourseError,
  describeCourseError,
  selectCoursesWithFallback,
  courseName,
  hasLegs,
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
import { courseMenu, coursePrimary, type CourseMenuItem } from '@/lib/courseActions';
import { claimedVisits, courseStage, markVisits, stopPlaceIds, toPlaceRows, toReviewTimes, undoVisits, type CourseStage, type VisitMarks, type VisitTries } from '@/lib/courseDone';
import { courseMapVisible, kakaoRouteUrl, sheetHeights, unmappedNotice, type SheetSnap } from '@/lib/courseMap';
import {
  ACTIVATE_COURSE_RPC,
  courseWatchSupported,
  describeWatchStart,
  formatUntil,
  watchEndsAt,
} from '@/lib/courseVisit';
import { currentWatchCourseId, markStopReviewed, startCourseWatch, stopCourseWatchOf } from '@/lib/courseWatch';
import { refreshDrawerNudges } from '@/lib/drawerNudgeSync';
import { alertFailure, haptic } from '@/lib/haptics';
import { planRoute, pollRoute } from '@/lib/directPlan';
import { setPlaceVisit } from '@/lib/placeVisit';
import { readLater, setLater } from '@/lib/planLater';
import { laterKey } from '@/lib/planReminder';
import { refreshPlanReminders } from '@/lib/planReminderSync';
import { attachCourse, setCourseDate, setPollCourse } from '@/lib/pollCourseApi';
import { ownCoursesReady, rememberOwnCourse } from '@/lib/ownCoursesStore';
import { courseDateMax, describePollsFailure, knowsPlans, planOfCourse, pollOfCourse, pollsClient, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { timedStops, whenLabel } from '@/lib/planTime';
import { shareChanged, shareCourse } from '@/lib/pollShare';
import { peekInbox } from '@/lib/receivedApi';
import { againIfLost, cancelledBy, cancelledCourseIds, cancelledOfCourse, changedPlan, describePlanFailure, planChangeLine, reachedIds, type CancelledPlan, type ReceivedPlan } from '@/lib/receivedPlans';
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
import { wantsParking } from '@/lib/parking';
import { useParking } from '@/lib/useParking';
import { useWalkRoutes } from '@/lib/useWalkRoutes';
import { routeLoader } from '@/lib/walkingRouteNative';
import { routeNotice, shortLegCount, totalText, type WalkRoutes } from '@/lib/walkRoute';
import { courseMap, duration, fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 코스 상세 (/course/[id]): 위는 코스 지도(번호 핀·순서를 잇는 선), 아래는 시트에 칸 목록 (docs/product/course-map.md).
 * 걷는 구간은 Apple 도보 경로를 받아 실선과 실제 시간으로 바꾼다 (lib/useWalkRoutes, 못 받으면 점선과 어림값).
 * 목록의 칸이나 핀을 누르면 서로 강조되고 카메라가 움직인다. 지도를 못 그리면(iOS 외·좌표 없음·범위가 너무 넓음) 목록만 보여 준다.
 * 칸을 펼치면 지도 버튼과 장소별 후기(별점 1~5 + 글) 작성·수정,
 * "다녀왔어요" 표시(rpc/set_course_status)와 저장 장소의 가 봤어요(lib/courseDone, 되돌릴 수 있다), 코스 삭제(courses 행 직접 삭제, 칸·후기는 cascade).
 * 후기를 저장하면 그 칸이 저장 장소일 때 서버가 "가 봤어요"도 함께 표시한다 (rpc/save_stop_review).
 * 2차: "오늘 이 코스로 가요"(rpc/activate_course) → 위치 "항상 허용"을 물어 기기 안 지오펜싱으로 도착을 감지하고 로컬 알림
 * (lib/courseWatch). 거부하면 알림 없이 진행한다 (사용자 결정 2). 도착 알림을 누르면 ?review=<칸 id> 로 열려 후기 입력을 띄운다.
 * Android 는 도착 감시를 하지 않는다 (수동 후기).
 * 3차: 공개로 바꿀 때 노출 항목·직접 추가한 장소 경고와 (처음이면) 이용 규칙 동의를 확인한다 (rpc/accept_course_terms).
 * 화면 정리(docs/product/ux-simplify.md 7-3절): 가기 전과 다녀온 뒤마다 주 버튼은 하나만 두고(lib/courseActions),
 * 친구에게 보내기·도착 알림·코스 끝내기·날짜 바꾸기·다녀왔어요 표시와 되돌리기·전체 길찾기·공개·삭제는 머리 오른쪽 "⋯"에 모은다.
 */
export default function CourseDetailScreen() {
  const params = useLocalSearchParams<{ id?: string; review?: string; date?: string }>();
  const courseId = typeof params.id === 'string' ? params.id : '';
  const reviewParam = typeof params.review === 'string' ? params.review : null;
  /** 날짜를 다시 잡으러 왔다. 날짜 고르기를 맨 위에 펼쳐 둔다 */
  const pickingDate = params.date === '1';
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
  const [snap, setSnap] = useState<SheetSnap>(pickingDate ? 'full' : 'half');
  /** 날짜 고르기를 펼쳤는지. 날짜를 다시 잡으러 왔으면 처음부터 펼친다 */
  const [dateOpen, setDateOpen] = useState(pickingDate);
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
  /** 이 코스의 약속 시간. 내 약속이면 투표, 담은 약속이면 받은 약속에서 읽는다 */
  const [planTime, setPlanTime] = useState<string | null>(null);
  /** 시간을 바꿀 수 있는 내 약속 */
  const [timedPoll, setTimedPoll] = useState<OwnerPoll | null>(null);
  /** 친구에게 보낼 경로 (바로 약속이나 이 코스를 만든 약속). 이미 보이는 코스면 null */
  const [sendRoute, setSendRoute] = useState<string | null>(null);
  /** 이 코스로 만든 약속을 이미 친구의 앱으로 보냈다 */
  const [sent, setSent] = useState(false);
  /** 담은 약속을 보낸 친구 */
  const [sender, setSender] = useState<string | null>(null);
  /** 링크로만 담아 보낸 사람과 연결을 권할 수 있다 */
  const [connectable, setConnectable] = useState(false);
  /** 다시 담은 횟수 */
  const [round, setRound] = useState(0);
  /** 담은 약속이 취소됐다. 받은 약속을 읽기 전에는 코스 행의 값을 사용한다 */
  const [cancelNotice, setCancelNotice] = useState<{ plan: CancelledPlan | null } | null>(null);
  const cancelled = cancelNotice !== null || course?.receivedCancelled === true;
  /** 자동차 코스의 주차장. 다녀왔거나 취소된 약속, 날짜가 지난 코스는 부르지 않는다 */
  const parking = useParking(course && wantsParking(course, cancelled, localDateString(new Date())) ? course.stops : null, course?.transport ?? 'walk');
  /** 늦게 온 앞 결과가 새 결과나 방금 바꾼 상태를 덮어쓰지 않게 한다 */
  const turn = useRef(0);
  /** 코스를 다녀왔다고 할 때 이 화면에서 남긴 곳. 화면을 닫으면 되돌리기도 사라진다 */
  const [visits, setVisits] = useState<CourseVisits>(NO_VISITS);
  const [visitBusy, setVisitBusy] = useState(false);
  /** 이 날짜는 다음에 가기로 했는지 */
  const [later, setLaterState] = useState<ReadonlySet<string>>(new Set());
  const working = useRef(false);
  working.current = reviewBusy || statusBusy || publicBusy || visitBusy;
  /** 화면을 다시 그리기 전에 두 번 눌러도 한 번만 처리한다 */
  const changing = useRef(false);

  /** 감시를 확인한다. 설정에서 허용하고 돌아와 이 코스의 감시가 시작됐으면 설정 안내를 비운다 */
  const readWatching = useCallback(async () => {
    const id = await currentWatchCourseId();
    setWatchingId(id);
    if (id !== null && id === courseId) setWatchNotice((n) => (n?.openSettings ? null : n));
    return id === courseId;
  }, [courseId]);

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
    await readWatching();
    setLaterState(await readLater());
    const ids = (found?.stops ?? []).flatMap((s) => s.place_id ?? []);
    if (ids.length === 0) return;
    const { data: rows, error: pe } = await client.from('places').select('id,post_id,visited_at').in('id', ids);
    if (pe || mine !== turn.current) return;
    setSavedPlaces(new Map((rows as Array<{ id: string; post_id: string; visited_at: string | null }>).map((r) => [r.id, { postId: r.post_id, visited: r.visited_at !== null }])));
  }, [courseId, readWatching]);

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
    if (signedIn) {
      void load();
      // 코스를 읽지 못해도 알림 상태는 갱신한다
      void readWatching();
    }
    setRouteAttempt((n) => n + 1);
  }, [load, readWatching, signedIn]);
  useForegroundFocus(enter, NOOP);

  const onRefresh = async () => {
    setRefreshing(true);
    routeLoader?.retryFailed();
    setRouteAttempt((n) => n + 1);
    await load();
    setRefreshing(false);
  };

  const toTop = () => {
    pendingRow.current = null;
    setSnap((s) => (s === 'peek' ? 'half' : s));
    listRef.current?.scrollTo({ y: 0, animated: true });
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
    if (course && course.status !== 'done' && stops.every((s) => s.review !== null)) toTop();
    else scrollToRow(stop.id);
    if (course) {
      await markStopReviewed(course.id, stop.id, stops);
      await readWatching();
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
    if (date !== null) await setLater(next.id, date, false);
    setLaterState(await readLater());
    const r = await startCourseWatch(next, activatedAt);
    const on = await readWatching();
    setLocationVersion((v) => v + 1);
    setWatchNotice(on && !r.ok ? null : describeWatchStart(r));
    setStatusBusy(false);
  };

  /** 진행 중인 코스의 도착 알림을 다시 켠다 */
  const restartWatch = async () => {
    if (!course?.activatedAt || working.current) return;
    setStatusBusy(true);
    const r = await startCourseWatch(course, course.activatedAt);
    const on = await readWatching();
    setLocationVersion((v) => v + 1);
    setWatchNotice(on && !r.ok ? null : describeWatchStart(r));
    setStatusBusy(false);
  };

  const confirmFinish = () =>
    Alert.alert('코스를 끝낼까요?', '다녀온 코스로 남기거나 다음에 다시 갈 수 있게 둘 수 있어요.', [
      { text: '계속하기', style: 'cancel' },
      { text: '다음에 갈게요', onPress: () => void goLater() },
      { text: '다녀왔어요', onPress: () => void toggleDone() },
    ]);

  /** 다녀오지 않은 코스로 두고 이 날짜의 약속은 더 묻지 않는다 */
  const goLater = async () => {
    if (!supabase || !course || changing.current) return;
    changing.current = true;
    turn.current += 1;
    setStatusBusy(true);
    const { error: e } = course.status === 'active' ? await supabase.rpc(SET_COURSE_STATUS_RPC, { p_course_id: course.id, p_status: 'planned' }) : { error: null };
    await stopCourseWatchOf(course.id);
    if (!e && course.date !== null) await setLater(course.id, course.date, true);
    setLaterState(await readLater());
    changing.current = false;
    setStatusBusy(false);
    setWatchNotice(null);
    await readWatching();
    if (e) {
      const d = describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
      return;
    }
    setCourse((c) => (c ? { ...c, status: 'planned', activatedAt: null } : c));
    refreshPlanReminders();
  };

  /** 담은 뒤 내용이 바뀐 약속을 다시 담았다. 칸이 바뀌므로 고른 칸과 쓰던 후기를 비운다 */
  const reloadReceived = () => {
    setSelection({ selectedId: null, editingId: null });
    setDrafts({});
    rowTop.current.clear();
    setRound((n) => n + 1);
    void load();
    refreshPlanReminders();
  };

  const toggleDone = async () => {
    if (!supabase || !course || changing.current) return;
    changing.current = true;
    turn.current += 1;
    setStatusBusy(true);
    const next = course.status === 'done' ? 'planned' : 'done';
    const { error: e } = await supabase.rpc(SET_COURSE_STATUS_RPC, { p_course_id: course.id, p_status: next });
    if (!e) {
      await stopCourseWatchOf(course.id);
      setWatchingId((id) => (id === course.id ? null : id));
    }
    changing.current = false;
    setStatusBusy(false);
    if (e) {
      const d = describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
      return;
    }
    if (next === 'done') haptic('success');
    setCourse((c) => (c ? { ...c, status: next, activatedAt: null } : c));
    setWatchNotice(null);
    refreshPlanReminders();
    if (next === 'done') {
      toTop();
      await markPlaces(stopPlaceIds(course.stops));
    } else await undoPlaces();
  };

  const readPlaces = async (ids: readonly string[]) => {
    if (!supabase) return null;
    const { data, error: e } = await supabase.from('places').select('id,visited_at,visit_note').in('id', [...ids]);
    return e ? null : toPlaceRows(data);
  };
  const readReviews = async (ids: readonly string[]) => {
    if (!supabase) return null;
    const { data, error: e } = await supabase.from('course_stops').select('place_id,reviews(updated_at)').in('place_id', [...ids]);
    return e ? null : toReviewTimes(data);
  };
  const setVisit = (id: string, visited: boolean) => setPlaceVisit((fn, args) => (supabase ? supabase.rpc(fn, args) : Promise.reject(new Error('no client'))), id, visited, null);
  const showVisited = (ids: Iterable<string>, visited: boolean) =>
    setSavedPlaces((m) => {
      const next = new Map(m);
      for (const id of ids) {
        const p = next.get(id);
        if (p) next.set(id, { ...p, visited });
      }
      return next;
    });

  /** 방문 기록을 바꾼다. 바꾼 뒤에는 서랍 알림과 약속 알림도 다시 정한다 */
  const changeVisits = async (run: () => Promise<void>) => {
    if (changing.current) return;
    changing.current = true;
    turn.current += 1;
    setVisitBusy(true);
    try {
      await run();
    } finally {
      changing.current = false;
      setVisitBusy(false);
      void refreshDrawerNudges();
      refreshPlanReminders();
    }
  };

  /** 저장 장소를 가 본 곳으로 남긴다. 다시 시도하면 앞에서 남긴 곳과 합친다 */
  const markPlaces = (ids: readonly string[]) => changeVisits(async () => {
    const r = await markVisits(ids, readPlaces, setVisit, visits.tried);
    showVisited(r.marks.keys(), true);
    setVisits((v) => ({ marks: new Map([...v.marks, ...r.marks]), failed: r.failed, tried: r.tried, undoFailed: false, note: null }));
  });

  /** 이 화면에서 남긴 곳만 되돌린다. 그 뒤에 후기를 쓴 곳은 그대로 둔다 */
  const undoPlaces = () => changeVisits(async () => {
    // 응답을 잃었지만 남은 곳도 함께 되돌린다
    const lost = visits.tried.size > 0 ? await readPlaces([...visits.tried.keys()]).catch(() => null) : [];
    const marks = new Map([...visits.marks, ...claimedVisits(lost ?? [], visits.tried)]);
    if (marks.size === 0) return setVisits(NO_VISITS);
    const r = await undoVisits(marks, readPlaces, readReviews, setVisit);
    showVisited(r.undone, false);
    const note = r.kept > 0 ? `되돌렸어요. 그 뒤에 기록을 남긴 ${r.kept}곳은 그대로 뒀어요.` : '되돌렸어요.';
    setVisits({ marks: r.failed, failed: [], tried: NO_VISITS.tried, undoFailed: r.failed.size > 0, note: r.failed.size > 0 ? null : note });
  });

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
          await stopCourseWatchOf(course.id);
          const { error: e } = await supabase.from('courses').delete().eq('id', course.id);
          if (e) {
            const d = describeCourseError(classifyCourseError(e));
            alertFailure(d.title, d.message);
            return;
          }
          const notice = cancelNotice?.plan;
          if (notice) void withPollsAuth((t) => pollsClient.dismiss(notice.cancelId, t), authDeps);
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
          <LoginPrompt path={`/course/${courseId}${reviewParam ? `?review=${reviewParam}` : pickingDate ? '?date=1' : ''}`} body="카카오로 로그인하면 이 코스를 이어서 볼 수 있어요." />
        )}
      </View>
    );
  }

  const selectedIndex = course ? course.stops.findIndex((s) => s.id === selectedId) : -1;
  const refresh = <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />;

  const now = new Date();
  const found = course ? courseStage(course, now, localDateString(now), course.date !== null && later.has(laterKey(course.id, course.date))) : 'idle';
  // 취소된 약속은 시작을 권하거나 다녀왔는지 묻지 않는다
  const stage = cancelled && (found === 'start' || found === 'past') ? 'idle' : found;
  const busy = statusBusy || visitBusy;
  const stops = course ? timedStops(course.stops, planTime) : [];
  const dateRow = course && course.receivedToken !== undefined && course.status === 'planned' ? (
    <CourseDate key={`date:${course.id}`} course={course} open={dateOpen} onOpenChange={setDateOpen} max={dateMax} poll={timedPoll} time={planTime} onTime={(p) => {
      setTimedPoll(p);
      setPlanTime(p.planTime ?? null);
      refreshPlanReminders();
    }} onChanged={(date) => {
      turn.current += 1;
      setCourse((c) => (c ? { ...c, date } : c));
      if (date === null) setPlanTime(null);
      refreshPlanReminders();
    }} />
  ) : null;
  const allReviewed = !!course && course.stops.length > 0 && course.stops.every((s) => s.review !== null);
  const menuInput = course
    ? {
        stage,
        canSend: Boolean(sendRoute) && course.status === 'planned',
        canDate: dateRow !== null,
        canWatch: watchingId !== course.id && !allReviewed && courseWatchSupported(Platform.OS) && !watchNotice?.openSettings,
        hasRoute: course.stops.length > 2,
        received: Boolean(course.receivedToken),
        isPublic: course.isPublic,
      }
    : null;
  const primary = menuInput ? coursePrimary(menuInput) : null;
  const menuAction = (item: CourseMenuItem): MoreAction | null => {
    if (!course) return null;
    switch (item) {
      case 'send':
        return { label: '친구에게 보내기', onPress: () => sendRoute && router.push(sendRoute as never) };
      case 'watch':
        return { label: '도착 알림 켜기', onPress: () => void restartWatch() };
      case 'finish':
        return { label: '코스 끝내기', onPress: confirmFinish };
      case 'date':
        return {
          label: timedPoll?.planTime !== undefined ? '날짜와 시간 바꾸기' : '날짜 바꾸기',
          onPress: () => {
            setDateOpen(true);
            setSnap('full');
            listRef.current?.scrollTo({ y: 0, animated: true });
          },
        };
      case 'markDone':
        return { label: '이 코스 다녀왔어요', onPress: () => void toggleDone() };
      case 'undoDone':
        return { label: '다녀오지 않았어요', onPress: () => void toggleDone() };
      case 'route': {
        const url = kakaoRouteUrl(course.stops, course.transport);
        if (url === null) return null;
        return { label: '카카오맵에서 전체 길찾기', onPress: () => void Linking.openURL(url).catch(() => console.log('[course] route open failed')) };
      }
      case 'publish':
        return { label: '다른 사람에게 공개하기', onPress: () => void setPublic(true) };
      case 'unpublish':
        return { label: '공개 멈추기', onPress: () => void setPublic(false) };
      case 'delete':
        return { label: '코스 삭제', destructive: true, onPress: remove };
    }
  };
  const moreActions = menuInput ? courseMenu(menuInput).flatMap((m) => menuAction(m) ?? []) : [];
  const headerRight = () => <MoreButton accessibilityLabel="코스 더보기" title={course ? courseName(course) : undefined} actions={moreActions} disabled={busy || publicBusy} />;
  const content = course ? (
    <>
      {course.receivedToken ? <ReceivedChange key={`received:${course.id}`} courseId={course.id} token={course.receivedToken} onReplaced={reloadReceived} onTime={setPlanTime} onCancelled={setCancelNotice} onSender={setSender} userId={session.user.id} onConnectable={setConnectable} /> : null}
      {cancelled && course.receivedToken ? (
        <View style={[styles.card, styles.activeCard]}>
          <Text style={styles.activeTitle} accessibilityLiveRegion="polite">취소된 약속이에요</Text>
          <Text style={styles.muted} lineBreakStrategyIOS="hangul-word">{`${cancelledBy(cancelNotice?.plan?.nickname ?? null)}. 코스는 남아 있고 약속 알림은 보내지 않아요.`}</Text>
          <LinkRow><TextLink label="이 코스 지우기" accessibilityLabel={`취소된 ${course.title} 코스 지우기`} disabled={busy} onPress={remove} /></LinkRow>
        </View>
      ) : null}
      <VisitLine visits={visits} busy={busy} onRetry={() => void (visits.undoFailed ? undoPlaces() : markPlaces(visits.failed))} onUndo={() => void (course.status === 'done' ? toggleDone() : undoPlaces())} />
      {dateOpen ? dateRow : null}
      <StagePanel
        course={course}
        stage={stage}
        watching={watchingId === course.id}
        busy={busy}
        notice={watchNotice}
        canWatch={menuInput?.canWatch ?? false}
        onActivate={activate}
        onLater={() => void goLater()}
        onDone={() => void toggleDone()}
      />
      {primary === 'send' && sendRoute ? <Button label="친구에게 보내기" variant={sent ? 'secondary' : 'primary'} accessibilityHint="날짜와 친구를 골라 이 코스를 보내요" onPress={() => router.push(sendRoute as never)} /> : null}
      {course.receivedToken && connectable && !cancelled ? <ConnectOffer key={`connect:${session.user.id}:${course.receivedToken}`} session={session} token={course.receivedToken} round={round} onFocus={() => setSnap('full')} /> : null}
      {course.receivedToken && course.status === 'planned' && !cancelled ? <AlertOffer key={session.user.id} userId={session.user.id} place="course" plan={course.date !== null} /> : null}
      <View
        onLayout={(e) => {
          listTop.current = e.nativeEvent.layout.y;
        }}
      >
        {stops.map((s, i) => (
          <CourseTimelineRow
            key={s.id}
            stop={s}
            previous={i > 0 ? course.stops[i - 1] : null}
            index={i}
            transport={course.transport}
            routes={routes}
            selected={selectedId === s.id}
            hasMap={hasMap}
            received={Boolean(course.receivedToken)}
            visited={s.place_id !== null && savedPlaces.get(s.place_id)?.visited === true}
            onOpenPost={s.place_id !== null && savedPlaces.has(s.place_id) ? () => router.push({ pathname: '/post/[id]', params: { id: savedPlaces.get(s.place_id as string)?.postId as string, place: s.place_id as string } }) : undefined}
            below={parking.has(i) ? <ParkingLine spot={parking.get(i)} /> : null}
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
      {course.receivedToken ? null : <SharedWithFriends key={course.id} course={course} time={planTime} onDateMax={setDateMax} onFound={(poll, route, sentToApp) => {
        setTimedPoll(poll);
        setPlanTime(poll && poll.planDate === course.date ? poll.planTime ?? null : null);
        setSendRoute(route);
        setSent(sentToApp);
      }} />}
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
        <Stack.Screen options={{ title: course ? courseName(course) : '코스', headerRight }} />
        {status}
        {course ? (
          <Appear style={styles.stack}>
            <Summary course={course} routes={routes} time={planTime} cancelled={cancelled} sender={sender} />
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
      <Stack.Screen options={{ title: courseName(course), headerRight }} />
      {bodyHeight > 0 ? (
        <Appear style={styles.flex}>
          <CourseMap
            stops={stops}
            routes={routes}
            selected={selectedIndex >= 0 ? selectedIndex : null}
            onSelect={(i) => select(i === null ? null : course.stops[i]?.id ?? null, 'map')}
            coveredBottom={covered}
            covered={snap === 'full'}
            locationVersion={locationVersion}
          />
          <CourseSheet heights={heights} snap={snap} onSnap={setSnap} header={<Summary course={course} routes={routes} time={planTime} cancelled={cancelled} sender={sender} titleInHeader />}>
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
function SharedWithFriends({ course, time, onDateMax, onFound }: {
  course: SavedCourse;
  time: string | null;
  onDateMax: (max: string | null) => void;
  /** 이 코스가 보이는 약속과, 아직 보이지 않으면 친구에게 보낼 경로 */
  onFound: (poll: OwnerPoll | null, sendRoute: string | null, sentToApp: boolean) => void;
}) {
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
  const [toldTime, setToldTime] = useState<string | null | undefined>(undefined);
  const moved = toldDate !== course.date || (toldTime !== undefined && toldTime !== time);
  const report = useRef({ onFound, course });
  report.current = { onFound, course };
  useForegroundFocus(
    useCallback(() => {
      const mine = ++turn.current;
      visible.current = true;
      void Promise.all([withPollsAuth((t) => pollsClient.mine(t), authDeps), ownCoursesReady()]).then(([r]) => {
        if (mine !== turn.current || !r.ok || running.current) return;
        const found = pollOfCourse(r.polls, courseId);
        onDateMax(courseDateMax(r.polls, courseId));
        setToldTime((x) => (x === undefined && found ? found.planTime ?? null : x));
        const made = found ?? planOfCourse(r.polls, report.current.course);
        report.current.onFound(found, found || knowsPlans(r.polls) === false ? (made && !found ? pollRoute(made.id) : null) : made ? pollRoute(made.id) : planRoute({ courseId }), made !== null && reachedIds(made).length > 0);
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
    // 짝을 기록하지 않는 서버에서는 공유를 멈춰도 이 약속의 코스로 남긴다
    if (poll.linkedCourseId === undefined) await rememberOwnCourse(poll.id, courseId);
    const r = await setPollCourse(poll.id, null);
    if (!r.ok) {
      const d = describePollsFailure(r);
      return alertFailure(d.title, d.message);
    }
    haptic('selection');
    setStopped(true);
    onDateMax(null);
    onFound(null, null, false);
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
    onFound(r.poll, null, false);
  });
  const shared = { ...poll, ...(moved ? { planDate: poll.planDate === undefined ? undefined : course.date, planTime: poll.planTime === undefined ? undefined : time } : {}) };
  const share = () => shareCourse(shared, { id: course.id, date: moved || poll.planDate === undefined ? course.date : poll.planDate, places: course.stops.map((s) => s.place_name) });
  /** 이 화면에서 바꾼 날짜는 서버가 약속 날짜로도 저장했다 */
  const told = () => {
    if (moved) setPoll((p) => (p && p.planDate !== undefined ? { ...p, planDate: course.date, ...(p.planTime !== undefined ? { planTime: time } : {}) } : p));
    setToldDate(course.date);
    setToldTime((x) => (x === undefined ? x : time));
  };
  const resend = () => once(async () => {
    const to = await sender.choose();
    if (to === null) return;
    const ok = to.pairIds.length === 0 || (await sender.deliver(poll, to.pairIds)) !== null;
    const shared = ok && to.link && visible.current && (await share());
    // 공유 창을 닫았고 앱으로 보낸 친구도 없으면 알린 것이 아니다
    if ((ok && to.pairIds.length > 0) || shared) told();
  });
  const tell = () => once(async () => {
    const option = poll.options.find((o) => o.position === poll.decided);
    if (await (option ? shareChanged(shared, option, { date: toldDate, time: toldTime ?? null }, { date: course.date, time }) : share())) told();
  });
  return (
    <View>
      {moved && !stopped ? (
        <>
          <Text style={styles.meta} accessibilityLiveRegion="polite" lineBreakStrategyIOS="hangul-word">약속 날짜나 시간을 바꿨어요. {sender.hasSent ? '앱으로 보낸 친구에게는 바뀐 약속으로 보여요.' : '친구는 아직 모를 수 있어요.'}</Text>
          <LinkRow><TextLink label="바뀐 약속 알리기" accessibilityLabel="바뀐 약속을 친구에게 알리기" disabled={busy} onPress={() => void tell()} /></LinkRow>
        </>
      ) : null}
      <Text style={styles.meta} accessibilityLiveRegion="polite">{stopped ? `공유를 멈췄어요. ${poll.direct ? '약속' : '투표'} 링크에서 코스가 보이지 않아요.` : `${poll.direct ? '약속' : '투표'} 링크를 가진 사람에게 보이는 코스예요.`}</Text>
      <LinkRow>
        {stopped ? (
          <TextLink label="되돌리기" accessibilityLabel="코스 공유 멈추기 되돌리기" disabled={busy} onPress={() => void resume()} />
        ) : (
          <>
            <TextLink label="약속 보기" disabled={busy} onPress={() => router.push({ pathname: '/poll/[id]', params: { id: poll.id } })} />
            <TextLink
              label="공유 관리"
              accessibilityLabel="코스 공유 관리. 친구에게 다시 보내기, 공유 멈추기"
              disabled={busy}
              onPress={() =>
                openMoreMenu('코스 공유', [
                  { label: '친구에게 다시 보내기', onPress: () => void resend() },
                  { label: '공유 멈추기', destructive: true, onPress: () => void stop() },
                ])
              }
            />
          </>
        )}
      </LinkRow>
      {sender.status(() => void resend())}
    </View>
  );
}

/** 저장한 코스의 날짜 고르기(펼쳤을 때만). 친구가 보는 코스면 약속 날짜도 함께 바뀌고 시간도 고를 수 있다 */
function CourseDate({ course, open, onOpenChange, max, poll, time, onTime, onChanged }: { course: SavedCourse; open: boolean; onOpenChange: (open: boolean) => void; max: string | null; /** 이 코스가 보이는 내 약속 */ poll: OwnerPoll | null; time: string | null; onTime: (p: OwnerPoll) => void; onChanged: (date: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const change = async (date: string | null) => {
    if (running.current) return;
    if (date === course.date) return onOpenChange(false);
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
    if (poll?.planTime === undefined || date === null) onOpenChange(false);
    onChanged(date);
  };
  const changeTime = async (value: string | null) => {
    if (running.current || !poll || course.date === null || value === time) return;
    running.current = true;
    setBusy(true);
    const r = await withPollsAuth((t) => pollsClient.date(poll.id, course.date, t, value), authDeps);
    running.current = false;
    setBusy(false);
    if (!r.ok) {
      const d = describePlanFailure(r, { title: '시간을 저장했는지 확인하지 못했어요', message: '잠시 뒤 다시 골라 주세요.' });
      return alertFailure(d.title, d.message);
    }
    haptic('success');
    onTime(r.poll);
  };
  // 닫혀 있으면 그리지 않는다. 여는 곳은 머리 오른쪽 "⋯"의 날짜 바꾸기다
  if (!open) return null;
  return (
    <View>
      {open ? <DateChips title="언제 갈까요?" disabled={busy} date={course.date} max={max} time={time} onPick={(v) => void change(v)} onPickTime={poll?.planTime !== undefined && poll.courseId === course.id ? (v) => void changeTime(v) : undefined} /> : null}
      <LinkRow><TextLink label="접기" accessibilityLabel="코스 날짜 고르기 접기" disabled={busy} onPress={() => onOpenChange(false)} /></LinkRow>
    </View>
  );
}

/** 담은 약속이 바뀌었으면 다시 담기. 시작했거나 후기를 쓴 코스는 서버가 다시 담지 않는다 */
function ReceivedChange({ courseId, token, onReplaced, onTime, onCancelled, onSender, userId, onConnectable }: {
  userId: string;
  onConnectable: (yes: boolean) => void;
  onSender: (nickname: string | null) => void;
  courseId: string;
  token: string;
  onReplaced: () => void;
  onTime: (time: string | null) => void;
  onCancelled: (c: { plan: CancelledPlan | null } | null) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const [plan, setPlan] = useState<ReceivedPlan | null>(null);
  /** 다시 담으면 보낸 친구에게 보인다고 안내한다 */
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const turn = useRef(0);
  useForegroundFocus(
    useCallback(() => {
      const mine = ++turn.current;
      void peekInbox().then((box) => {
        if (mine !== turn.current || running.current || !box) return;
        setPlan(changedPlan(box, courseId));
        setNotify(showsSaved(box, token));
        onConnectable(canOfferConnect(box, token));
        const received = box.plans.find((p) => p.courseId === courseId);
        onTime(received?.time ?? null);
        onSender(box.shares?.find((s) => s.token === token)?.nickname ?? received?.nickname ?? null);
        onCancelled(cancelledCourseIds(box).has(courseId) ? { plan: cancelledOfCourse(box, courseId) } : null);
      }).catch(() => undefined);
    }, [courseId, token, onTime, onCancelled, onSender, onConnectable]),
    useCallback(() => { turn.current += 1; }, []),
  );
  if (!plan) return null;
  const again = async () => {
    if (running.current) return;
    running.current = true;
    turn.current += 1;
    setBusy(true);
    const r = await againIfLost(() => withPollsAuth((t) => pollsClient.receive(token, true, t, notify), authDeps));
    running.current = false;
    setBusy(false);
    if (!r.ok) {
      const d = describePlanFailure(r, { title: '다시 담지 못했어요', message: '잠시 뒤 다시 눌러 주세요.' });
      return alertFailure(d.title, d.message);
    }
    haptic('success');
    await connectOffers.put(userId, token);
    setPlan(null);
    onTime(plan.linkTime ?? null);
    onReplaced();
  };
  return (
    <View style={[styles.card, styles.activeCard]}>
      <Text style={styles.activeTitle} accessibilityLiveRegion="polite">약속이 바뀌었어요</Text>
      {planChangeLine(plan) ? <Text style={styles.muted}>{planChangeLine(plan)}</Text> : null}
      <Text style={styles.muted} lineBreakStrategyIOS="hangul-word">다시 담으면 장소와 순서, 날짜가 지금 약속대로 바뀌어요.</Text>
      {notify ? <Text style={styles.muted} lineBreakStrategyIOS="hangul-word">{SAVED_NOTICE}</Text> : null}
      <Button label={busy ? '담는 중…' : '다시 담기'} onPress={() => void again()} disabled={busy} />
    </View>
  );
}

/** 경로 안내. 지도에 없는 칸이 있으면 알려 준다. 전체 길찾기는 머리 오른쪽 "⋯"에 있다 */
function RouteFooter({ course, routes, hasMap }: { course: SavedCourse; routes: WalkRoutes; hasMap: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const missing = hasMap ? unmappedNotice(course.stops) : null;
  const notice = routeNotice(course.stops.length, routes.size, hasMap, shortLegCount(course.stops.map((x) => x.leg_distance_m)));
  if (!missing && !notice) return null;
  return (
    <View style={styles.footer}>
      {missing ? <Text style={styles.meta}>{missing}</Text> : null}
      {notice ? <Text style={styles.meta}>{notice}</Text> : null}
    </View>
  );
}

const NOOP = () => {};

interface CourseVisits {
  marks: VisitMarks;
  /** 남기지 못한 장소 id */
  failed: readonly string[];
  /** 남기려 했지만 결과를 모르는 곳: 장소 id → 시작 시각 */
  tried: VisitTries;
  undoFailed: boolean;
  note: string | null;
}
const NO_VISITS: CourseVisits = { marks: new Map(), failed: [], tried: new Map(), undoFailed: false, note: null };

/** 코스를 다녀왔다고 하면서 함께 남긴 저장 장소와 되돌리기 */
function VisitLine({ visits, busy, onRetry, onUndo }: { visits: CourseVisits; busy: boolean; onRetry: () => void; onUndo: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const n = visits.marks.size;
  const failed = visits.failed.length;
  const text = visits.undoFailed
    ? `${n}곳을 되돌리지 못했어요. 연결을 확인하고 다시 시도해 주세요.`
    : [n > 0 ? `저장한 ${n}곳도 가 봤어요로 남겼어요.` : null, failed > 0 ? `${failed}곳은 남기지 못했어요.` : null].filter(Boolean).join(' ') || visits.note;
  if (text === null) return null;
  return (
    <View>
      <Text style={styles.muted} accessibilityLiveRegion="polite" lineBreakStrategyIOS="hangul-word">{text}</Text>
      {n > 0 || failed > 0 ? (
        <LinkRow>
          {visits.undoFailed || failed > 0 ? <TextLink label="다시 시도" accessibilityLabel={visits.undoFailed ? '가 봤어요 되돌리기 다시 시도' : '가 봤어요 남기기 다시 시도'} disabled={busy} onPress={onRetry} /> : null}
          {!visits.undoFailed && n > 0 ? <TextLink label="되돌리기" accessibilityLabel="함께 남긴 가 봤어요 되돌리기" disabled={busy} onPress={onUndo} /> : null}
        </LinkRow>
      ) : null}
    </View>
  );
}

/** 코스의 상태와 그 상태의 주 버튼 하나 (lib/courseActions coursePrimary). 나머지 동작은 머리 오른쪽 "⋯" */
function StagePanel({
  course,
  stage,
  watching,
  busy,
  notice,
  canWatch,
  onActivate,
  onLater,
  onDone,
}: {
  course: SavedCourse;
  stage: CourseStage;
  watching: boolean;
  busy: boolean;
  notice: { title: string; message: string; openSettings?: boolean } | null;
  /** 머리 오른쪽 "⋯"에서 도착 알림을 켤 수 있다 */
  canWatch: boolean;
  onActivate: () => void;
  onLater: () => void;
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
  const doneButton = <Button label={busy ? '바꾸는 중…' : '다녀왔어요'} accessibilityLabel="이 코스 다녀왔어요" onPress={onDone} disabled={busy} />;
  switch (stage) {
    case 'done':
      return <NextTogether primary />;
    case 'active': {
      const end = watchEndsAt(course.activatedAt);
      const allReviewed = course.stops.length > 0 && course.stops.every((s) => s.review !== null);
      return (
        <View style={[styles.card, styles.activeCard]} accessibilityRole="summary">
          <Text style={styles.activeTitle}>코스 진행 중</Text>
          {watching || !busy ? <Text style={styles.muted}>
            {watching
              ? `${end ? formatUntil(end) : ''} 코스 장소에 20분 넘게 머물면 후기 알림을 보내요.`
              : `이 기기에서는 도착 알림이 꺼져 있어요.${canWatch ? ' 오른쪽 위 ⋯에서 켤 수 있어요.' : ''} 다녀온 곳의 후기는 아래 목록에서 장소를 눌러 쓸 수 있어요.`}
          </Text> : null}
          {noticeView}
          {allReviewed ? <Text style={styles.muted} accessibilityLiveRegion="polite">후기를 모두 남겼어요. 다녀온 코스로 남길까요?</Text> : null}
          {doneButton}
        </View>
      );
    }
    case 'reviewed':
      return (
        <View style={styles.card}>
          <Text style={styles.muted} accessibilityLiveRegion="polite">후기를 모두 남겼어요. 다녀온 코스로 남길까요?</Text>
          {doneButton}
        </View>
      );
    case 'past':
      return (
        <View style={styles.card}>
          <Text style={styles.muted}>이 코스, 다녀왔나요?</Text>
          {doneButton}
          <LinkRow>
            <TextLink label="다음에 갈게요" accessibilityLabel="이 코스는 다음에 갈게요" disabled={busy} onPress={onLater} />
          </LinkRow>
        </View>
      );
    case 'start':
      return (
        <View style={styles.card}>
          <Text style={styles.muted}>오늘 이 코스로 다녀오면, 장소에 도착한 뒤 후기 알림을 보내 드려요.</Text>
          {noticeView}
          <Button label={busy ? '시작하는 중…' : '오늘 이 코스로 가요'} onPress={onActivate} disabled={busy} />
        </View>
      );
    default:
      return null;
  }
}

function Summary({ course, routes, time, cancelled, sender, titleInHeader = false }: { sender: string | null; course: SavedCourse; routes: WalkRoutes; time: string | null; cancelled: boolean; /** 화면 헤더에 제목이 있어 시트에서는 뺀다 */ titleInHeader?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const date = whenLabel(course.date, time);
  const total = totalText(course.stops.map((x) => x.leg_distance_m), course.transport, routes);
  const progress = reviewProgress(course);
  const meta = [
    cancelled ? '취소된 약속' : null,
    date ?? '날짜 미정',
    course.region,
    hasLegs(course) ? TRANSPORT_LABEL[course.transport] : null,
    course.partySize ? `${course.partySize >= 5 ? '5명 이상' : `${course.partySize}명`}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <View style={styles.summary}>
      {titleInHeader ? null : (
        <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
          {courseName(course)}
        </Text>
      )}
      {sender && !cancelled ? <Text style={styles.meta}>{`${sender} 님이 보냈어요`}</Text> : null}
      <Text style={titleInHeader ? styles.summaryMain : styles.meta}>{meta}</Text>
      <Text style={styles.meta}>
        {`장소 ${course.stops.length}곳${total && hasLegs(course) ? ` · ${total}` : ''} · 후기 ${progress.done}/${progress.total}`}
        {course.status === 'done' ? ' · 다녀옴' : ''}
        {course.isPublic ? ' · 공개 중' : ''}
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
      <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${stop.place_name} 후기 고치기`} onPress={onEdit} hitSlop={spacing.sm} style={styles.editButton}>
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
    stars: { fontSize: fontSize.bodyLarge, color: c.accentText },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    activeCard: { borderColor: c.accent },
    switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
    switchLabel: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    activeTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.accentText },
    editButton: { alignSelf: 'flex-start', minHeight: size.minTouch, justifyContent: 'center' },
  });
