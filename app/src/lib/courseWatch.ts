/**
 * 코스 방문 감지 — 네이티브 연결부 (expo-location 지오펜싱 + expo-task-manager + expo-notifications 로컬 알림).
 * 판단은 courseVisit.ts (순수 함수). 이 파일은 app/index.ts 진입점에서 import 해 앱이 백그라운드로 깨어날 때도 태스크가 정의되게 한다.
 * 위치는 기기 안에서만 쓰고 서버로 보내지 않는다. iOS만 감시한다 (Android 는 수동 후기, courseWatchSupported).
 * 12시간 만료 정리는 앱 시작·앞으로 올 때(useCourseWatchHousekeeping)와 지오펜스 이벤트·코스 상세 진입 때 한다. 로그아웃하면 감시를 끝낸다.
 */
import { useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform } from 'react-native';

import {
  buildRegions,
  buildWatch,
  courseWatchSupported,
  decideGeofenceEvent,
  GEOFENCE_TASK,
  isWatchExpired,
  parseWatch,
  recordGeofenceEvent,
  visitNotificationId,
  WATCH_STORAGE_KEY,
  withoutStop,
  type CourseWatch,
  type WatchStartResult,
  type WatchStop,
} from './courseVisit';
import { ensureNotificationPermission } from './notifications';
import { supabase } from './supabase';

type GeofenceTaskData = { eventType: Location.GeofencingEventType; region: Location.LocationRegion };

async function readWatch(): Promise<CourseWatch | null> {
  try {
    return parseWatch(await AsyncStorage.getItem(WATCH_STORAGE_KEY));
  } catch {
    return null;
  }
}

async function writeWatch(watch: CourseWatch | null): Promise<void> {
  try {
    if (watch) await AsyncStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(watch));
    else await AsyncStorage.removeItem(WATCH_STORAGE_KEY);
  } catch (e) {
    console.log(`[course-watch] storage error=${String(e)}`);
  }
}

/**
 * "항상 허용"이 아니어서 시작하지 못한 감시. 설정에서 허용하고 돌아오면 다시 묻지 않고 시작한다.
 * 감시와 같은 12시간 뒤, 코스를 끝내거나 로그아웃하면 지운다.
 */
const PENDING_KEY = 'course-visit-pending:v1';
type Course = { id: string; title: string; stops: readonly WatchStop[] };
type Pending = { course: Course; activatedAt: string };

async function readPending(): Promise<Pending | null> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_KEY);
    const p = raw === null ? null : (JSON.parse(raw) as Partial<Pending> | null);
    return p && typeof p.activatedAt === 'string' && typeof p.course?.id === 'string' && typeof p.course.title === 'string' && Array.isArray(p.course.stops)
      ? (p as Pending)
      : null;
  } catch {
    return null;
  }
}

async function writePending(pending: Pending | null): Promise<void> {
  try {
    if (pending) await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    else await AsyncStorage.removeItem(PENDING_KEY);
  } catch (e) {
    console.log(`[course-watch] storage error=${String(e)}`);
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const RECHECKS = 6;
const RECHECK_MS = 250;

/**
 * "항상 허용"을 물은 뒤 실제로 허용됐는지 다시 확인한다. iOS 에서는 확인 창이 닫히기 전에 expo-location 이 거부로 먼저 답하기도 해서,
 * 앱이 앞으로 돌아온 뒤 실제 권한을 잠깐 다시 읽는다
 */
async function allowedSoon(): Promise<boolean> {
  if (AppState.currentState !== 'active') {
    await new Promise<void>((resolve) => {
      const sub = AppState.addEventListener('change', (state) => {
        if (state !== 'active') return;
        sub.remove();
        resolve();
      });
    });
  }
  for (let i = 0; i < RECHECKS; i += 1) {
    if ((await Location.getBackgroundPermissionsAsync()).granted) return true;
    await wait(RECHECK_MS);
  }
  return false;
}

async function cancelVisitNotifications(watch: CourseWatch | null): Promise<void> {
  if (!watch) return;
  await Promise.all(
    Object.keys(watch.stops).map((id) => Notifications.cancelScheduledNotificationAsync(visitNotificationId(id)).catch(() => {})),
  );
}

async function stopGeofencing(): Promise<void> {
  try {
    if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK)) await Location.stopGeofencingAsync(GEOFENCE_TASK);
  } catch (e) {
    console.log(`[course-watch] stop error=${String(e)}`);
  }
}

// 앱이 꺼져 있어도 iOS 가 지오펜스 이벤트로 앱을 백그라운드에서 깨워 이 태스크를 부른다 (모듈 최상위에서 정의해야 한다)
if (Platform.OS !== 'web' && !TaskManager.isTaskDefined(GEOFENCE_TASK)) {
  TaskManager.defineTask<GeofenceTaskData>(GEOFENCE_TASK, async ({ data, error }) => {
    if (error || !data) {
      console.log(`[course-watch] task error=${error?.message ?? 'no data'}`);
      return;
    }
    const kind = data.eventType === Location.GeofencingEventType.Enter ? 'enter' : 'exit';
    const watch = await readWatch();
    const now = new Date();
    const event = { kind, identifier: data.region?.identifier } as const;
    const action = decideGeofenceEvent(watch, event, now);
    console.log(`[course-watch] event=${kind} action=${action.kind}`);
    if (action.kind === 'stop') {
      await cancelVisitNotifications(watch);
      await writeWatch(null);
      await stopGeofencing();
      return;
    }
    // 칸별 진입 시각·알림 발송 기록 (같은 칸에 알림을 두 번 보내지 않게)
    if (watch) {
      const next = recordGeofenceEvent(watch, event, now);
      if (next !== watch) await writeWatch(next);
    }
    if (action.kind === 'cancel') {
      await Notifications.cancelScheduledNotificationAsync(action.id).catch(() => {});
    } else if (action.kind === 'schedule') {
      await Notifications.scheduleNotificationAsync({
        identifier: action.id,
        content: { title: action.content.title, body: action.content.body, data: action.content.data },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: action.seconds },
      }).catch((e) => console.log(`[course-watch] schedule error=${String(e)}`));
    }
  });
}

async function begin(course: Course, activatedAt: string, regions: Location.LocationRegion[]): Promise<void> {
  await cancelVisitNotifications(await readWatch());
  await writePending(null);
  await writeWatch(buildWatch(course, activatedAt));
  await Location.startGeofencingAsync(GEOFENCE_TASK, regions);
  console.log(`[course-watch] start regions=${regions.length}`);
}

/** 설정에서 "항상 허용"으로 바꾸고 돌아왔으면 미뤄 둔 감시를 시작한다 */
async function startPending(now: Date): Promise<string | null> {
  const pending = await readPending();
  // 그사이 다른 호출이 시작했을 수 있다
  if (!pending) return (await readWatch())?.courseId ?? null;
  if (isWatchExpired(pending.activatedAt, now)) {
    await writePending(null);
    return null;
  }
  try {
    if (!(await Location.getBackgroundPermissionsAsync()).granted) return null;
    // 권한을 읽는 사이에 끝냈으면 시작하지 않고, 후기를 남긴 칸은 뺀다
    const latest = await readPending();
    if (latest?.course.id !== pending.course.id) return null;
    const regions = buildRegions(latest.course.id, latest.course.stops);
    if (regions.length === 0) return null;
    await begin(latest.course, latest.activatedAt, regions);
    return latest.course.id;
  } catch (e) {
    console.log(`[course-watch] pending start error=${String(e)}`);
    await writeWatch(null);
    return null;
  }
}

/**
 * 감시 시작: 위치 "앱 사용 중" → "항상 허용" 순으로 묻고, 알림 권한을 묻고, 후기 없는 칸에 지오펜스를 건다.
 * 위치 권한을 거부하면 location_denied (사용자 결정 2: 알림 없이 수동 후기). 알림 권한은 거부해도 감시는 건다(알림만 안 뜬다).
 */
export async function startCourseWatch(
  course: Course,
  activatedAt: string,
): Promise<WatchStartResult> {
  // Android 는 백그라운드 위치 권한을 매니페스트에 넣지 않아 권한 요청이 예외를 던진다 → 묻지 않고 수동 후기
  if (!courseWatchSupported(Platform.OS)) return { ok: false, reason: 'unavailable' };
  const regions = buildRegions(course.id, course.stops);
  if (regions.length === 0) return { ok: false, reason: 'no_regions' };
  try {
    const fg = await Location.requestForegroundPermissionsAsync();
    if (!fg.granted) {
      await writePending({ course, activatedAt });
      return { ok: false, reason: 'location_denied' };
    }
    const bg = await Location.requestBackgroundPermissionsAsync();
    if (!bg.granted && !(await allowedSoon())) {
      await writePending({ course, activatedAt });
      return { ok: false, reason: 'location_denied' };
    }
    await ensureNotificationPermission();
    await begin(course, activatedAt, regions);
    return { ok: true, regions: regions.length };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.log(`[course-watch] start error=${message}`);
    await writeWatch(null);
    return { ok: false, reason: /unavailable|not available/i.test(message) ? 'unavailable' : 'error', message };
  }
}

/** 감시 끝 (코스 끝내기·다녀왔어요·삭제) */
export async function stopCourseWatch(): Promise<void> {
  if (Platform.OS === 'web') return;
  await writePending(null);
  await cancelVisitNotifications(await readWatch());
  await writeWatch(null);
  await stopGeofencing();
}

/** 이 코스의 감시와 미뤄 둔 감시만 끝낸다. 다른 코스의 감시는 그대로 둔다 */
export async function stopCourseWatchOf(courseId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  if ((await readPending())?.course.id === courseId) await writePending(null);
  if ((await readWatch())?.courseId === courseId) await stopCourseWatch();
}

/** 후기를 쓴 칸은 감시와 미뤄 둔 감시에서 빼고 예약된 알림을 취소한다. 남은 칸이 없으면 감시를 끝낸다 */
export async function markStopReviewed(courseId: string, stopId: string, remaining: readonly WatchStop[]): Promise<void> {
  if (Platform.OS === 'web') return;
  const pending = await readPending();
  if (pending?.course.id === courseId) {
    const stops = pending.course.stops.filter((s) => s.id !== stopId);
    await writePending(buildRegions(courseId, stops).length > 0 ? { ...pending, course: { ...pending.course, stops } } : null);
  }
  const watch = await readWatch();
  if (!watch || watch.courseId !== courseId) return;
  await Notifications.cancelScheduledNotificationAsync(visitNotificationId(stopId)).catch(() => {});
  const next = withoutStop(watch, stopId);
  if (Object.keys(next.stops).length === 0) {
    await stopCourseWatch();
    return;
  }
  await writeWatch(next);
  try {
    await Location.startGeofencingAsync(GEOFENCE_TASK, buildRegions(courseId, remaining));
  } catch (e) {
    console.log(`[course-watch] restart error=${String(e)}`);
  }
}

let starting: Promise<string | null> | null = null;
/** 지금 감시 중인 코스 id (12시간이 지났으면 정리하고 null). 앱이 앞으로 올 때 부른다 */
export async function currentWatchCourseId(now: Date = new Date()): Promise<string | null> {
  if (Platform.OS === 'web') return null;
  const watch = await readWatch();
  if (!watch) {
    // 앱이 돌아오면 화면과 정리 훅이 함께 부른다. 한 번만 시작하고 결과를 나눈다
    starting ??= startPending(now).finally(() => { starting = null; });
    return starting;
  }
  if (isWatchExpired(watch.activatedAt, now)) {
    await stopCourseWatch();
    return null;
  }
  return watch.courseId;
}

/** 앱 시작과 앞으로 올 때(active) 12시간이 지난 감시를 정리한다. 루트 레이아웃에서 한 번 부른다 */
export function useCourseWatchHousekeeping(): void {
  useEffect(() => {
    if (Platform.OS === 'web') return;
    void currentWatchCourseId().catch(() => null);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void currentWatchCourseId().catch(() => null);
    });
    return () => sub.remove();
  }, []);
}

// 로그아웃(설정의 로그아웃·토큰 갱신 실패 등 모든 signOut 경로)하면 감시를 끝낸다: 다른 계정의 코스 알림이 남지 않게
if (Platform.OS !== 'web' && supabase) {
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') {
      void stopCourseWatch().catch((e) => console.log(`[course-watch] sign-out stop error=${String(e)}`));
    }
  });
}
