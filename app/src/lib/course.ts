/**
 * 코스 만들기·저장·후기 — 순수 함수 (Node 테스트용)
 * 계약: docs/api-contract.md "코스 만들기 — `course` action", "코스 저장·후기"
 * 설계: docs/product/course-and-review.md
 */
import type { SavedPost } from './myPosts.ts';
import { dateDayNumber, dayNumberToDate, localDayNumber } from './localDay.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import { isVisited } from './placeVisit.ts';
import { regionOf } from './postFilter.ts';

// ---- 계약 타입 ----
export type CourseSlot = 'lunch' | 'sight' | 'cafe' | 'dinner';
export const SLOT_ORDER: readonly CourseSlot[] = ['lunch', 'sight', 'cafe', 'dinner'];
export const SLOT_LABEL: Record<CourseSlot, string> = { lunch: '점심', sight: '볼거리', cafe: '카페', dinner: '저녁' };

export type Transport = 'walk' | 'transit' | 'car';
export const TRANSPORTS: readonly Transport[] = ['walk', 'transit', 'car'];
export const TRANSPORT_LABEL: Record<Transport, string> = { walk: '걷기', transit: '대중교통', car: '자동차' };

export type CourseStatus = 'planned' | 'active' | 'done';

/** 서버 course action 후보 상한 */
export const COURSE_CANDIDATES_MAX = 30;
export const COURSE_TITLE_MAX = 60;
export const REVIEW_BODY_MAX = 500;
export const PARTY_SIZE_MAX = 20;

export const SAVE_COURSE_RPC = 'save_course';
export const SET_COURSE_STATUS_RPC = 'set_course_status';
/** 저장한 코스의 날짜 바꾸기 (20261203020000) */
export const SET_COURSE_DATE_RPC = 'set_course_date';
export const SAVE_STOP_REVIEW_RPC = 'save_stop_review';

/** 칸의 출처. 담은 약속의 칸은 만든 사람이 고른 곳이라 근처 추천이 아니다 */
export const sourceLabel = (source: CourseStop['source'], received = false): string => (source === 'saved' ? '저장한 곳' : received ? '같이 갈 곳' : '근처 추천');

/** 코스 미리보기 한 칸 (서버 CourseStop 그대로, save_course 에 다시 보낸다) */
export interface CourseStop {
  slot: CourseSlot;
  source: 'saved' | 'suggested';
  place_id: string | null;
  place_name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
  naver_map_url: string;
  kakao_map_url: string;
  leg_distance_m: number | null;
}

/** 취향 문장 적용 결과 (2차). reason: none = 문장 없음, off = 서버 설정 없음, limit = 오늘 한도, failed = 분석 실패 */
export interface CourseTaste {
  applied: boolean;
  reason: 'none' | 'off' | 'limit' | 'failed' | null;
  summary: string | null;
}

export interface CoursePlan {
  transport: Transport;
  stops: CourseStop[];
  missing: CourseSlot[];
  totalDistanceM: number;
  taste: CourseTaste;
  /** 정한 곳이 놓인 칸. 정한 곳 주변에서 짤 수 없는 서버면 null */
  anchorSlot?: CourseSlot | null;
  /** 칸마다 바꿔 넣을 곳 */
  alternatives?: Partial<Record<CourseSlot, CourseStop[]>>;
}

/** 취향 문장 최대 길이 (서버와 같음) */
export const TASTE_MAX = 100;

const TASTE_REASONS = new Set(['none', 'off', 'limit', 'failed']);

function toTaste(raw: unknown): CourseTaste {
  if (!isObject(raw)) return { applied: false, reason: 'none', summary: null };
  const reason = typeof raw.reason === 'string' && TASTE_REASONS.has(raw.reason) ? (raw.reason as CourseTaste['reason']) : null;
  return { applied: raw.applied === true, reason: raw.applied === true ? null : reason ?? 'none', summary: str(raw.summary) };
}

/** 취향 문장을 쓰지 못했을 때 안내 (적용됐거나 문장이 없으면 null) */
export function tasteNotice(taste: CourseTaste): string | null {
  switch (taste.reason) {
    case 'limit':
      return '오늘 취향 반영 횟수를 다 썼어요. 이번 코스는 거리 기준으로만 짰어요.';
    case 'failed':
    case 'off':
      return '취향을 반영하지 못해 거리 기준으로만 짰어요.';
    default:
      return null;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isSlot = (v: unknown): v is CourseSlot => typeof v === 'string' && (SLOT_ORDER as readonly string[]).includes(v);
const isTransport = (v: unknown): v is Transport => typeof v === 'string' && (TRANSPORTS as readonly string[]).includes(v);
const httpsMap = (v: unknown, prefix: string): string | null => (typeof v === 'string' && v.startsWith(prefix) ? v : null);

/** 응답 stops 하나 → CourseStop. 이름·좌표·칸·지도 링크가 없으면 null */
export function toCourseStop(raw: unknown): CourseStop | null {
  if (!isObject(raw) || !isSlot(raw.slot)) return null;
  const place_name = str(raw.place_name);
  const lat = num(raw.lat);
  const lng = num(raw.lng);
  const naver = httpsMap(raw.naver_map_url, 'https://map.naver.com/');
  const kakao = httpsMap(raw.kakao_map_url, 'https://map.kakao.com/');
  if (place_name === null || lat === null || lng === null || naver === null || kakao === null) return null;
  const leg = num(raw.leg_distance_m);
  return {
    slot: raw.slot,
    source: raw.source === 'saved' ? 'saved' : 'suggested',
    place_id: str(raw.place_id),
    place_name,
    address: str(raw.address),
    category: str(raw.category),
    lat,
    lng,
    naver_map_url: naver,
    kakao_map_url: kakao,
    leg_distance_m: leg !== null && leg >= 0 ? Math.round(leg) : null,
  };
}

function toAlternatives(raw: unknown): Partial<Record<CourseSlot, CourseStop[]>> {
  const out: Partial<Record<CourseSlot, CourseStop[]>> = {};
  for (const slot of isObject(raw) ? SLOT_ORDER : []) {
    const list = (raw as Record<string, unknown>)[slot];
    if (Array.isArray(list)) out[slot] = list.map(toCourseStop).filter((s): s is CourseStop => s !== null);
  }
  return out;
}

/** course 성공 본문 → CoursePlan. course·stops 모양이 다르면 null (INVALID_RESPONSE) */
export function parseCourseBody(body: Record<string, unknown>): CoursePlan | null {
  const c = body.course;
  if (!isObject(c) || !Array.isArray(c.stops)) return null;
  const stops = c.stops.map(toCourseStop).filter((s): s is CourseStop => s !== null);
  const missing = Array.isArray(c.missing) ? c.missing.filter(isSlot) : [];
  const total = num(c.total_distance_m);
  return {
    transport: isTransport(c.transport) ? c.transport : 'walk',
    stops,
    missing,
    totalDistanceM: total !== null && total >= 0 ? Math.round(total) : stops.reduce((s, x) => s + (x.leg_distance_m ?? 0), 0),
    taste: toTaste(c.taste),
    ...(isSlot(c.anchor_slot) ? { anchorSlot: c.anchor_slot, alternatives: toAlternatives(c.alternatives) } : {}),
  };
}

// ---- 코스 만들기 입력 ----

export interface RegionPlace {
  id: string;
  name: string;
  category: string | null;
}

/** 코스 만들기 지역 선택지: 동네(시·도 + 시·군·구)별 좌표 있는 저장 장소 */
export interface CourseRegion {
  region: string;
  places: RegionPlace[];
}

/** 코스 후보가 될 수 있는 저장 장소: id·이름·좌표·동네가 있는 곳 */
function candidateRows(posts: readonly SavedPost[]) {
  return posts.flatMap((post) =>
    post.places.flatMap((place) => {
      const region = regionOf(place.address);
      if (!place.id || !place.place_name || typeof place.lat !== 'number' || typeof place.lng !== 'number' || !region) return [];
      return [{ id: place.id, place, region, key: place.place_name.replace(/\s+/g, '').toLowerCase() }];
    }),
  );
}

/** 후보가 될 저장 장소는 있지만 모두 다녀왔거나 끝났는지 */
export const noneLeft = (posts: readonly SavedPost[], now: Date = new Date()): boolean => candidateRows(posts).length > 0 && courseRegions(posts, null, now).length === 0;

/**
 * 저장 게시물 → 지역 선택지. 이미 다녀온 곳, 같은 동네에서 다녀온 곳과 이름이 같은 곳, 코스 날짜(없으면 오늘, 한국) 전에 끝나는 곳은 뺀다
 * (투표 추천과 같은 기준, supabase/functions/polls/handler.ts).
 * 좌표·id 가 있는 장소만, 같은 이름은 한 번만(먼저 나온 것 = 최근 저장).
 * 지역당 최대 30곳 (서버 후보 상한). 장소 많은 순, 같으면 지역 이름 순.
 */
export function courseRegions(posts: readonly SavedPost[], date: string | null = null, now: Date = new Date()): CourseRegion[] {
  const rows = candidateRows(posts);
  const visited = new Set(rows.filter((r) => isVisited(r.place)).map((r) => `${r.region}|${r.key}`));
  const day = date ?? dayNumberToDate(localDayNumber(now, KST_OFFSET_MINUTES));
  const map = new Map<string, { places: RegionPlace[]; names: Set<string> }>();
  for (const { id, place: p, region, key } of rows) {
    if (visited.has(`${region}|${key}`)) continue;
    if (p.endsOn && dateDayNumber(p.endsOn) !== null && p.endsOn.slice(0, 10) < day) continue;
    const entry = map.get(region) ?? { places: [], names: new Set<string>() };
    map.set(region, entry);
    if (entry.names.has(key) || entry.places.length >= COURSE_CANDIDATES_MAX) continue;
    entry.names.add(key);
    entry.places.push({ id, name: p.place_name as string, category: p.category ?? null });
  }
  return [...map.entries()]
    .map(([region, e]) => ({ region, places: e.places }))
    .sort((a, b) => b.places.length - a.places.length || a.region.localeCompare(b.region, 'ko'));
}

/**
 * 카테고리가 없어 코스에 넣지 못한 후보 안내 (서버는 category 없는 장소를 칸에 배치하지 않는다).
 * 고른 후보 중 카테고리 없는 곳이 없으면 null. 이름은 앞 3곳까지.
 */
export function uncategorizedNotice(places: readonly RegionPlace[], selectedIds: readonly string[]): string | null {
  const selected = new Set(selectedIds);
  const names = places.filter((p) => selected.has(p.id) && (p.category ?? '').trim() === '').map((p) => p.name);
  if (names.length === 0) return null;
  const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? ` 외` : '');
  return `카테고리가 없는 장소 ${names.length}곳(${shown})은 코스에 넣지 못했어요. 내 장소에서 카테고리를 넣으면 다음에 함께 짤 수 있어요.`;
}

/** 'YYYY-MM-DD' (기기 시간대) */
export function localDateString(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

/** 날짜 선택지: 정하지 않음 / 오늘 / 내일 / 이번 토요일 / 이번 일요일 (오늘·내일과 겹치면 뺀다) */
export function courseDateOptions(now: Date = new Date()): Array<{ label: string; value: string | null }> {
  const today = addDays(now, 0);
  const out: Array<{ label: string; value: string | null }> = [
    { label: '정하지 않음', value: null },
    { label: '오늘', value: localDateString(today) },
    { label: '내일', value: localDateString(addDays(today, 1)) },
  ];
  const seen = new Set(out.map((o) => o.value));
  const dow = today.getDay();
  for (const [label, target] of [['이번 토요일', 6], ['이번 일요일', 0]] as const) {
    const diff = (target - dow + 7) % 7;
    const value = localDateString(addDays(today, diff));
    if (!seen.has(value)) {
      seen.add(value);
      out.push({ label, value });
    }
  }
  return out;
}

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

/** '2026-12-05' → "12월 5일 (토)". 올해가 아니면 연도를 붙인다. 읽을 수 없으면 null */
export function formatCourseDate(value: string | null | undefined, now: Date = new Date()): string | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(d.getTime()) || d.getMonth() !== Number(m[2]) - 1) return null;
  const day = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAY[d.getDay()]})`;
  return d.getFullYear() === now.getFullYear() ? day : `${d.getFullYear()}년 ${day}`;
}

/** 기본 제목: "서울 성동구 코스" (60자 넘으면 자른다) */
export function defaultCourseTitle(region: string): string {
  return [...`${region.trim()} 코스`.trim()].slice(0, COURSE_TITLE_MAX).join('');
}

/** save_course 인자. 제목이 비면 기본 제목 */
export function saveCourseArgs(
  plan: CoursePlan,
  input: { title: string; region: string; date: string | null; partySize: number | null },
): Record<string, unknown> {
  const title = [...input.title.trim()].slice(0, COURSE_TITLE_MAX).join('') || defaultCourseTitle(input.region);
  const party = input.partySize !== null && Number.isInteger(input.partySize) && input.partySize >= 1 && input.partySize <= PARTY_SIZE_MAX
    ? input.partySize
    : null;
  return {
    p_title: title,
    p_region_label: input.region.trim() || null,
    p_course_date: input.date,
    p_transport: plan.transport,
    p_party_size: party,
    p_stops: plan.stops,
  };
}

// ---- 저장한 코스 ----

const STOP_COLUMNS =
  'id, position, slot, source, place_id, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, leg_distance_m';

/**
 * activated_at 은 코스 활성화 마이그레이션(20261202140000), reviews.body_public 은 공개 코스 마이그레이션(20261202150000) 이후 컬럼
 */
/** 담은 코스의 received_token(20261203030000)은 없는 서버가 있어 코스 열은 모두 읽는다 (본인 행만) */
export const COURSES_SELECT =
  '*, ' +
  `course_stops(${STOP_COLUMNS}, reviews(id, rating, body, body_public, visited_at, updated_at))`;

/** 위 마이그레이션 전 서버용 (1차 컬럼만) */
export const COURSES_SELECT_LEGACY =
  'id, title, region_label, course_date, transport, party_size, status, is_public, total_distance_m, created_at, ' +
  `course_stops(${STOP_COLUMNS}, reviews(id, rating, body, visited_at, updated_at))`;

type SelectResult = { data: unknown; error: { message: string; code?: string } | null };

/** 새 select 로 조회하고, activated_at 컬럼이 없어 실패하면(42703) 예전 select 로 다시 조회한다 */
export async function selectCoursesWithFallback(run: (select: string) => PromiseLike<SelectResult>): Promise<SelectResult> {
  const first = await run(COURSES_SELECT);
  const e = first.error;
  if (!e || !(e.code === '42703' || /activated_at|body_public/.test(e.message))) return first;
  return run(COURSES_SELECT_LEGACY);
}

export interface StopReview {
  rating: number;
  body: string | null;
  visitedAt: string | null;
  /** 글을 공개 코스에 함께 보일지 (별점은 코스가 공개면 항상 보인다). 마이그레이션 전 서버면 false */
  bodyPublic?: boolean;
}

export interface SavedCourseStop extends CourseStop {
  id: string;
  position: number;
  review: StopReview | null;
}

export interface SavedCourse {
  id: string;
  title: string;
  region: string | null;
  date: string | null;
  transport: Transport;
  partySize: number | null;
  status: CourseStatus;
  /** 코스를 시작한 시각 (status active 일 때만). 활성화 마이그레이션 전 서버면 null */
  activatedAt: string | null;
  /** 다른 사람에게 공개 (3차) */
  isPublic: boolean;
  totalDistanceM: number;
  createdAt: string | null;
  /** 링크에서 담은 약속의 token. 내 코스면 null, 담기와 날짜 바꾸기가 없는 서버면 undefined */
  receivedToken?: string | null;
  /** 담은 약속을 보낸 사람이 취소했다 */
  receivedCancelled?: boolean;
  stops: SavedCourseStop[];
}

export function toReview(raw: unknown): StopReview | null {
  const r = Array.isArray(raw) ? raw[0] : raw;
  if (!isObject(r)) return null;
  const rating = num(r.rating);
  if (rating === null || rating < 1 || rating > 5) return null;
  return { rating: Math.round(rating), body: str(r.body), visitedAt: str(r.visited_at), bodyPublic: r.body_public === true };
}

function toSavedStop(raw: unknown): SavedCourseStop | null {
  const base = toCourseStop(raw);
  if (!base || !isObject(raw) || typeof raw.id !== 'string') return null;
  return { ...base, id: raw.id, position: num(raw.position) ?? 0, review: toReview(raw.reviews) };
}

/** courses 행(+course_stops·reviews) → SavedCourse. id·제목이 없으면 null. 칸은 position 순 */
export function toSavedCourse(raw: unknown): SavedCourse | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  const title = str(raw.title);
  if (title === null) return null;
  const stops = (Array.isArray(raw.course_stops) ? raw.course_stops : [])
    .map(toSavedStop)
    .filter((s): s is SavedCourseStop => s !== null)
    .sort((a, b) => a.position - b.position);
  const status = raw.status === 'active' || raw.status === 'done' ? raw.status : 'planned';
  return {
    id: raw.id,
    title,
    region: str(raw.region_label),
    date: str(raw.course_date),
    transport: isTransport(raw.transport) ? raw.transport : 'walk',
    partySize: num(raw.party_size),
    status,
    activatedAt: str(raw.activated_at),
    isPublic: raw.is_public === true,
    totalDistanceM: num(raw.total_distance_m) ?? 0,
    createdAt: str(raw.created_at),
    ...('received_token' in raw ? { receivedToken: str(raw.received_token) } : {}),
    ...(str(raw.received_cancelled_at) ? { receivedCancelled: true } : {}),
    stops,
  };
}

export function toSavedCourses(rows: unknown): SavedCourse[] {
  return Array.isArray(rows) ? rows.map(toSavedCourse).filter((c): c is SavedCourse => c !== null) : [];
}

/**
 * 목록 나누기: 다가오는 코스(다녀왔어요가 아니고 날짜가 오늘 이후이거나 없음) / 지난 코스(다녀왔어요 또는 날짜가 지남).
 * 다가오는 코스는 날짜 빠른 순(날짜 없는 것은 뒤, 최근 만든 순), 지난 코스는 날짜 늦은 순.
 */
export function splitCourses(courses: readonly SavedCourse[], now: Date = new Date()): { upcoming: SavedCourse[]; past: SavedCourse[] } {
  const today = localDateString(now);
  const upcoming: SavedCourse[] = [];
  const past: SavedCourse[] = [];
  for (const c of courses) {
    if (c.status === 'done' || (c.date !== null && c.date < today)) past.push(c);
    else upcoming.push(c);
  }
  const created = (a: SavedCourse, b: SavedCourse) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
  upcoming.sort((a, b) => {
    if (a.date && b.date) return a.date.localeCompare(b.date) || created(a, b);
    if (a.date) return -1;
    if (b.date) return 1;
    return created(a, b);
  });
  past.sort((a, b) => (b.date ?? b.createdAt ?? '').localeCompare(a.date ?? a.createdAt ?? '') || created(a, b));
  return { upcoming, past };
}

/** 후기 남긴 칸 수 / 전체 칸 수 */
/** 화면에 보여 줄 코스 이름. 약속에서 저절로 붙은 "성동구 약속"이고 한 곳뿐이면 장소 이름 */
export const courseName = (c: Pick<SavedCourse, 'title' | 'stops'>): string =>
  c.stops.length === 1 && c.title.endsWith(' 약속') ? c.stops[0].place_name : c.title;

/** 걷는 거리를 보여 줄 만한 코스인지. 한 곳뿐이면 이동이 없다 */
export const hasLegs = (c: Pick<SavedCourse, 'stops'>): boolean => c.stops.length > 1;

export function reviewProgress(course: Pick<SavedCourse, 'stops'>): { done: number; total: number } {
  return { done: course.stops.filter((s) => s.review !== null).length, total: course.stops.length };
}

/** 별점 표시 "★★★★☆" */
export function ratingStars(rating: number): string {
  const n = Math.max(0, Math.min(5, Math.round(rating)));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

export type ReviewCheck = { ok: true; rating: number; body: string | null } | { ok: false; message: string };

/** 후기 입력 검증: 별점 1~5 필수, 글은 앞뒤 공백을 빼고 비면 null, 500자(코드 포인트) 이하 */
export function checkReview(rating: number | null, body: string): ReviewCheck {
  if (rating === null || !Number.isInteger(rating) || rating < 1 || rating > 5) return { ok: false, message: '별점을 골라 주세요.' };
  const t = body.trim();
  if ([...t].length > REVIEW_BODY_MAX) return { ok: false, message: `후기는 ${REVIEW_BODY_MAX}자까지 쓸 수 있어요.` };
  return { ok: true, rating, body: t === '' ? null : t };
}

export type CourseRpcErrorKind = 'unavailable' | 'not_found' | 'bad_request' | 'limit' | 'auth' | 'retry';

const AUTH_ERROR_CODES = new Set(['PGRST301', 'PGRST302', '42501']);

/**
 * 코스 RPC·조회 오류 분류.
 * - unavailable: 서버에 함수·테이블이 아직 없음 (PGRST202, 42883, 42P01, PGRST205) → "곧 쓸 수 있어요"
 * - limit: 사용자당 코스 수 상한 (message LIMIT_EXCEEDED)
 * - not_found: 없거나 내 것이 아님 (P0002 / NOT_FOUND)
 * - bad_request: 입력 형식·길이·check 제약 (22023, 23514 / BAD_REQUEST)
 * - auth: 세션 만료·권한 없음 → 다시 로그인
 * - retry: 그 밖
 */
export function classifyCourseError(error: unknown): CourseRpcErrorKind {
  if (!isObject(error)) return 'retry';
  const code = typeof error.code === 'string' ? error.code : '';
  const message = typeof error.message === 'string' ? error.message : '';
  if (['PGRST202', '42883', '42P01', 'PGRST205'].includes(code) || /could not find the (function|table)/i.test(message)) return 'unavailable';
  if (/\bLIMIT_EXCEEDED\b/.test(message)) return 'limit';
  if (code === 'P0002' || /\bNOT_FOUND\b/.test(message)) return 'not_found';
  if (code === '22023' || code === '23514' || /\bBAD_REQUEST\b/.test(message)) return 'bad_request';
  if (AUTH_ERROR_CODES.has(code) || /\bJWT\b|로그인 필요/i.test(message)) return 'auth';
  return 'retry';
}

export function describeCourseError(kind: CourseRpcErrorKind): { title: string; message: string } {
  switch (kind) {
    case 'unavailable':
      return { title: '코스를 아직 쓸 수 없어요', message: '서버 업데이트가 끝나면 쓸 수 있어요.' };
    case 'limit':
      return { title: '코스는 200개까지 저장할 수 있어요', message: '지난 코스를 지운 뒤 다시 저장해 주세요.' };
    case 'not_found':
      return { title: '코스를 찾을 수 없어요', message: '이미 삭제됐을 수 있어요. 목록을 새로 고쳐 주세요.' };
    case 'bad_request':
      return { title: '입력한 내용을 확인해 주세요', message: '제목·후기 길이를 줄인 뒤 다시 시도해 주세요.' };
    case 'auth':
      return { title: '로그인이 필요해요', message: '내 장소 화면에서 카카오로 다시 로그인해 주세요.' };
    default:
      return { title: '저장하지 못했어요', message: '잠시 후 다시 시도해 주세요.' };
  }
}
