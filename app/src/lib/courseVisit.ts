/**
 * 코스 방문 감지 (2차) — 순수 함수 (Node 테스트용). 네이티브 연결은 courseWatch.ts.
 * 설계: docs/product/course-and-review.md 8절. 사용자 결정 2 = A ("항상 허용"은 코스를 활성화할 때만 요청, 거부하면 수동 후기).
 *
 * 흐름: 코스 활성화 → 후기 없는 칸마다 반경 150m 지오펜스 → 들어가면 20분 뒤 로컬 알림 예약 → 20분 안에 나가면 예약 취소
 * → 알림을 누르면 /course/[id]?review=<칸 id> 로 열어 후기 입력을 띄운다.
 * 위치는 기기 안에서만 쓰고 서버로 보내지 않는다. 활성화 뒤 12시간이 지나면 감시를 끝낸다.
 */

export const GEOFENCE_TASK = 'course-visit-geofence';
/** 지오펜스 반경 (m). iOS 는 100m 미만을 보장하지 않는다 */
export const VISIT_RADIUS_M = 150;
/** 이만큼 머물면 다녀간 것으로 본다 */
export const DWELL_SECONDS = 20 * 60;
/** 활성화 뒤 감시 시간 */
export const ACTIVE_HOURS = 12;
/** iOS 앱당 동시 감시 영역 상한 */
export const MAX_REGIONS = 20;
export const WATCH_STORAGE_KEY = 'course-visit-watch:v1';
export const ACTIVATE_COURSE_RPC = 'activate_course';

/** 기기에 저장해 두는 감시 상태 (백그라운드 태스크가 알림 문구를 만들 때 읽는다) */
export interface CourseWatch {
  courseId: string;
  courseTitle: string;
  /** ISO */
  activatedAt: string;
  /** 후기를 아직 안 쓴 칸: 칸 id → 장소 이름 */
  stops: Record<string, string>;
}

export interface WatchStop {
  id: string;
  place_name: string;
  lat: number;
  lng: number;
  review: unknown | null;
}

/** expo-location LocationRegion 과 같은 모양 */
export interface GeofenceRegion {
  identifier: string;
  latitude: number;
  longitude: number;
  radius: number;
  notifyOnEnter: boolean;
  notifyOnExit: boolean;
}

export function regionIdentifier(courseId: string, stopId: string): string {
  return `course:${courseId}:${stopId}`;
}

export function parseRegionIdentifier(identifier: unknown): { courseId: string; stopId: string } | null {
  if (typeof identifier !== 'string') return null;
  const m = /^course:([^:]+):([^:]+)$/.exec(identifier);
  return m ? { courseId: m[1], stopId: m[2] } : null;
}

/** 후기 없는 칸의 지오펜스 (최대 20개) */
export function buildRegions(courseId: string, stops: readonly WatchStop[]): GeofenceRegion[] {
  return stops
    .filter((s) => s.review === null && Number.isFinite(s.lat) && Number.isFinite(s.lng))
    .slice(0, MAX_REGIONS)
    .map((s) => ({
      identifier: regionIdentifier(courseId, s.id),
      latitude: s.lat,
      longitude: s.lng,
      radius: VISIT_RADIUS_M,
      notifyOnEnter: true,
      notifyOnExit: true,
    }));
}

/** 감시 상태 만들기 (후기 없는 칸만) */
export function buildWatch(course: { id: string; title: string; stops: readonly WatchStop[] }, activatedAt: string): CourseWatch {
  const stops: Record<string, string> = {};
  for (const s of course.stops) if (s.review === null) stops[s.id] = s.place_name;
  return { courseId: course.id, courseTitle: course.title, activatedAt, stops };
}

export function parseWatch(raw: string | null | undefined): CourseWatch | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<CourseWatch>;
    if (typeof v.courseId !== 'string' || typeof v.activatedAt !== 'string' || !v.stops || typeof v.stops !== 'object') return null;
    return { courseId: v.courseId, courseTitle: typeof v.courseTitle === 'string' ? v.courseTitle : '', activatedAt: v.activatedAt, stops: v.stops };
  } catch {
    return null;
  }
}

/** 감시 끝 시각 (활성화 + 12시간). activatedAt 을 읽을 수 없으면 null */
export function watchEndsAt(activatedAt: string | null | undefined): Date | null {
  if (!activatedAt) return null;
  const t = new Date(activatedAt).getTime();
  return Number.isFinite(t) ? new Date(t + ACTIVE_HOURS * 3600_000) : null;
}

export function isWatchExpired(activatedAt: string | null | undefined, now: Date): boolean {
  const end = watchEndsAt(activatedAt);
  return end === null || now.getTime() >= end.getTime();
}

export function visitNotificationId(stopId: string): string {
  return `course-visit:${stopId}`;
}

export const COURSE_LINK_PREFIX = 'lifecuration://course/';

export function visitNotificationContent(watch: CourseWatch, stopId: string): { title: string; body: string; data: { url: string } } {
  const name = watch.stops[stopId] ?? '코스 장소';
  return {
    title: `혹시 ${name} 이용하셨나요?`,
    body: '다녀왔다면 별점과 후기를 남겨 두세요.',
    data: { url: `${COURSE_LINK_PREFIX}${watch.courseId}?review=${stopId}` },
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 알림 data → 앱 경로 (/course/<id>?review=<칸 id>). 코스 알림이 아니면 null */
export function courseNotificationRouteOf(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const url = (data as { url?: unknown }).url;
  if (typeof url !== 'string' || !url.startsWith(COURSE_LINK_PREFIX)) return null;
  const rest = url.slice(COURSE_LINK_PREFIX.length);
  const [id, query = ''] = rest.split('?', 2);
  if (!UUID_RE.test(id)) return null;
  const review = new URLSearchParams(query).get('review');
  return review && UUID_RE.test(review) ? `/course/${id}?review=${review}` : `/course/${id}`;
}

export type GeofenceEventKind = 'enter' | 'exit';

export type GeofenceAction =
  | { kind: 'stop' }
  | { kind: 'schedule'; id: string; seconds: number; content: ReturnType<typeof visitNotificationContent> }
  | { kind: 'cancel'; id: string }
  | { kind: 'ignore' };

/**
 * 지오펜스 이벤트 → 할 일.
 * - 감시 상태가 없거나 12시간이 지났으면 감시를 끝낸다
 * - 다른 코스·후기를 이미 쓴 칸이면 무시
 * - 들어가면 20분 뒤 알림 예약, 나가면 예약 취소 (20분 안에 나가면 알림이 오지 않는다)
 */
export function decideGeofenceEvent(watch: CourseWatch | null, event: { kind: GeofenceEventKind; identifier: unknown }, now: Date): GeofenceAction {
  if (!watch || isWatchExpired(watch.activatedAt, now)) return { kind: 'stop' };
  const region = parseRegionIdentifier(event.identifier);
  if (!region || region.courseId !== watch.courseId || !(region.stopId in watch.stops)) return { kind: 'ignore' };
  const id = visitNotificationId(region.stopId);
  if (event.kind === 'exit') return { kind: 'cancel', id };
  return { kind: 'schedule', id, seconds: DWELL_SECONDS, content: visitNotificationContent(watch, region.stopId) };
}

/** 후기를 쓴 칸을 감시에서 뺀 새 상태 */
export function withoutStop(watch: CourseWatch, stopId: string): CourseWatch {
  const stops = { ...watch.stops };
  delete stops[stopId];
  return { ...watch, stops };
}

/** "오늘 이 코스로 가요"를 보여도 되는지: 다녀온 코스가 아니고 날짜가 오늘이거나 비어 있음 */
export function canActivate(course: { status: string; date: string | null }, today: string): boolean {
  return course.status !== 'done' && (course.date === null || course.date === today);
}

/** 지금 진행 중인 코스인지 (서버 status active + 12시간 이내) */
export function isActiveNow(course: { status: string; activatedAt: string | null }, now: Date): boolean {
  return course.status === 'active' && !isWatchExpired(course.activatedAt, now);
}

/** "오후 9:30까지" (기기 시간대) */
export function formatUntil(date: Date): string {
  const h = date.getHours();
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h < 12 ? '오전' : '오후'} ${h % 12 === 0 ? 12 : h % 12}:${m}까지`;
}

export type WatchStartResult =
  | { ok: true; regions: number }
  | { ok: false; reason: 'location_denied' | 'unavailable' | 'no_regions' | 'error'; message?: string };

export function describeWatchStart(r: WatchStartResult): { title: string; message: string } {
  if (r.ok) {
    return { title: '도착하면 알려 드릴게요', message: `코스 장소 ${r.regions}곳 근처에 20분 넘게 머물면 후기 알림을 보내요.` };
  }
  switch (r.reason) {
    case 'location_denied':
      return { title: '도착 알림 없이 진행해요', message: '위치 권한을 "항상 허용"으로 바꾸면 도착 알림을 받을 수 있어요. 후기는 코스 화면에서 직접 쓸 수 있어요.' };
    case 'no_regions':
      return { title: '모든 장소에 후기를 남겼어요', message: '알림을 보낼 장소가 남아 있지 않아요.' };
    case 'unavailable':
      return { title: '이 기기에서는 도착 알림을 쓸 수 없어요', message: '후기는 코스 화면에서 직접 쓸 수 있어요.' };
    default:
      return { title: '도착 알림을 켜지 못했어요', message: r.message ?? '잠시 후 다시 시도해 주세요.' };
  }
}
