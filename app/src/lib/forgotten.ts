/**
 * "하나 저장하면, 잊은 하나가 돌아온다" — 리마인드 후보 조회 모델과 선정 (순수 함수, Node 테스트용).
 * 규칙: docs/product/forgotten-revive.md 1절.
 *
 * 선정 순서
 *   1. 후보 = 아직 안 간 장소. 방금 저장한 게시물의 장소·같은 이름의 장소·마감이 지난 장소는 뺀다
 *   2. 마감 임박(0~7일 남음): 경과일과 관계없이 후보, 재노출 간격 3일, 남은 날이 적은 순으로 최우선
 *   3. 그 밖: 저장 후 14일 이상, 재노출 간격 14일. 같은 동네 가산 → 오래 잊은 순(180일까지 가산)
 */
import { isSavedPlatform, safeHttpsUrl, type SavedPlatform } from './analyzeClient.ts';
import { normalizePlaceName } from './collections.ts';
import { dayNumberToDate, daysSince, deviceOffsetMinutes, localDayNumber, parseIso } from './localDay.ts';
import { thumbnailPublicUrl } from './myPosts.ts';
import { daysUntil, DEADLINE_URGENT_DAYS, KST_OFFSET_MINUTES, readPlaceDeadline, type EndsReason } from './placeDeadline.ts';
import { regionOf } from './postFilter.ts';

export const REMINDER_RULES = {
  /** 저장 후 이 일수가 지나야 후보 (마감 임박은 예외) */
  minAgeDays: 14,
  /** 같은 장소를 다시 보여 주기까지 */
  cooldownDays: 14,
  /** 마감 임박 장소의 재노출 간격 */
  urgentCooldownDays: 3,
  /** 오래 잊은 정도 가산 상한 (일) */
  maxAgeBonusDays: 180,
  /** 방금 저장한 곳과 같은 동네 가산점 (경과일 가산 상한보다 커서 항상 먼저) */
  sameRegionBonus: 1000,
} as const;

/** 후보 조회 select (places 기준, 게시물과 같은 게시물의 다른 장소 이름을 함께) */
const BASE_COLUMNS = 'id, post_id, place_name, address, category, created_at, visited_at';
const POST_EMBED = 'posts(id, source_url, source_platform, thumbnail_path, thumbnail_source_url, created_at, places(id, place_name))';
export const REMINDER_SELECT = `${BASE_COLUMNS}, ends_on, ends_reason, fade_from, later_at, ${POST_EMBED}`;
/** 서랍 마이그레이션(20261202210000) 전 서버용 */
export const REMINDER_SELECT_NO_DRAWER = `${BASE_COLUMNS}, ends_on, ends_reason, ${POST_EMBED}`;
/** 마감일 마이그레이션(20261202160000) 전 서버용 */
export const REMINDER_SELECT_NO_DEADLINE = `${BASE_COLUMNS}, ${POST_EMBED}`;
/** 한 번에 읽는 후보 상한 (오래된 순). 이 안에 들지 못한 마감 임박 장소는 마감 임박 조회(REMINDER_URGENT_LIMIT)가 따로 읽는다 */
export const REMINDER_FETCH_LIMIT = 500;
/** 마감 임박 조회 상한 (마감이 빠른 순) */
export const REMINDER_URGENT_LIMIT = 100;

export interface ReminderCandidate {
  placeId: string;
  postId: string;
  placeName: string;
  address: string | null;
  category: string | null;
  /** 장소를 저장한 시각 (ISO) */
  savedAt: string;
  /** 서랍에서 꺼내는 등 시듦을 다시 센 시각 (ISO). 없으면 저장 시각부터 센다 */
  fadeFrom?: string | null;
  /** 나중에 갈 곳으로 표시한 시각 (ISO) */
  laterAt?: string | null;
  visitedAt: string | null;
  endsOn: string | null;
  endsReason: EndsReason | null;
  platform: SavedPlatform | null;
  /** 원본 영상 링크 ("영상 다시 보기") */
  sourceUrl: string | null;
  /** 저장해 둔 썸네일 (Storage 공개 URL, 없으면 원본 CDN) */
  thumbnailUrl: string | null;
  /** 같은 게시물에서 같이 저장한 다른 장소 이름 (게시물 안 순서는 보장하지 않음) */
  siblingNames: string[];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** places 행(+ posts 임베드) → 후보. id·이름·저장 시각이 없으면 null */
export function toReminderCandidate(row: unknown, supabaseUrl: string | null | undefined): ReminderCandidate | null {
  if (!isObject(row)) return null;
  const placeId = str(row.id);
  const placeName = str(row.place_name);
  const savedAt = str(row.created_at);
  if (placeId === null || placeName === null || savedAt === null || parseIso(savedAt) === null) return null;
  // PostgREST 다대일 임베드는 객체로 오지만, 배열로 와도 첫 행을 쓴다
  const post = Array.isArray(row.posts) ? row.posts[0] : row.posts;
  const p = isObject(post) ? post : {};
  const postId = str(row.post_id) ?? str(p.id);
  if (postId === null) return null;
  const deadline = readPlaceDeadline(row);
  const siblings = Array.isArray(p.places) ? p.places : [];
  return {
    placeId,
    postId,
    placeName,
    address: str(row.address),
    category: str(row.category),
    savedAt,
    fadeFrom: str(row.fade_from),
    laterAt: str(row.later_at),
    visitedAt: str(row.visited_at),
    endsOn: deadline?.endsOn ?? null,
    endsReason: deadline?.endsReason ?? null,
    platform: isSavedPlatform(p.source_platform) ? p.source_platform : null,
    sourceUrl: safeHttpsUrl(p.source_url),
    thumbnailUrl: thumbnailPublicUrl(supabaseUrl, p.thumbnail_path) ?? safeHttpsUrl(p.thumbnail_source_url),
    siblingNames: siblings
      .filter((s): s is Record<string, unknown> => isObject(s) && s.id !== placeId)
      .map((s) => str(s.place_name))
      .filter((n): n is string => n !== null && normalizePlaceName(n) !== normalizePlaceName(placeName)),
  };
}

export function toReminderCandidates(rows: unknown, supabaseUrl: string | null | undefined): ReminderCandidate[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => toReminderCandidate(r, supabaseUrl)).filter((c): c is ReminderCandidate => c !== null);
}

type SelectResult = { data: unknown; error: { message: string; code?: string } | null };

/** select 실패가 마감일 컬럼 없음(마이그레이션 전 서버) 때문인지 */
export function isMissingDeadlineColumn(error: unknown): boolean {
  if (!isObject(error)) return false;
  const message = typeof error.message === 'string' ? error.message : '';
  return error.code === '42703' || (/\bends_(on|reason)\b/.test(message) && /does not exist|could not find/i.test(message));
}

/** 서랍 컬럼이 없는 서버인지. 컬럼 이름이 없는 42703 도 한 단계씩 줄여 다시 조회한다 */
function isMissingDrawerColumn(error: unknown): boolean {
  if (!isObject(error)) return false;
  const message = typeof error.message === 'string' ? error.message : '';
  if (/\bends_(on|reason)\b/.test(message)) return false;
  return error.code === '42703' || (/\b(fade_from|later_at)\b/.test(message) && /does not exist|could not find/i.test(message));
}

/** 서랍·마감일 컬럼으로 조회하고, 컬럼이 없으면 빼고 다시 조회한다. `run` 은 select 문을 받아 쿼리를 실행 */
export async function selectReminderRows(run: (select: string) => PromiseLike<SelectResult>): Promise<SelectResult> {
  return (await selectReminderRowsWith(run)).result;
}

/** 조회에 성공한 select 문도 함께 돌려준다 (이어지는 조회에서 같은 문을 사용한다) */
async function selectReminderRowsWith(run: (select: string) => PromiseLike<SelectResult>): Promise<{ select: string; result: SelectResult }> {
  let select = REMINDER_SELECT;
  let result = await run(select);
  if (result.error && isMissingDrawerColumn(result.error)) {
    select = REMINDER_SELECT_NO_DRAWER;
    result = await run(select);
  }
  if (result.error && isMissingDeadlineColumn(result.error)) {
    select = REMINDER_SELECT_NO_DEADLINE;
    result = await run(select);
  }
  return { select, result };
}

/** 마감 임박 조회 범위: 오늘(한국 날짜)부터 7일 뒤까지 'YYYY-MM-DD' (양 끝 포함) */
export function urgentDeadlineWindow(now: Date): { from: string; to: string } {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  return { from: dayNumberToDate(today), to: dayNumberToDate(today + DEADLINE_URGENT_DAYS) };
}

/** 두 조회 결과를 합친다 (같은 id 는 앞의 행을 쓴다, 순서 유지) */
export function mergeReminderRows(first: unknown, second: unknown): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const rows of [first, second]) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const id = isObject(row) ? str(row.id) : null;
      if (id !== null) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      out.push(row);
    }
  }
  return out;
}

export type ReminderQueryScope = 'oldest' | 'urgent';

/**
 * 후보 조회: 오래된 순 상한(REMINDER_FETCH_LIMIT) 조회 + 마감 임박 조회를 합친다.
 * 저장이 상한보다 많으면 최근에 저장한 마감 임박 장소가 오래된 순 조회에서 빠지므로 따로 읽는다 (QA P2).
 * 마감일 컬럼이 없는 서버(마이그레이션 전)면 마감 임박 조회는 하지 않는다. 마감 임박 조회만 실패하면 오래된 순 결과만 쓴다.
 * `run` 은 select 문과 조회 종류를 받아 쿼리를 실행한다 (urgent 면 ends_on 범위를 건다: urgentDeadlineWindow).
 */
export async function selectReminderCandidateRows(
  run: (select: string, scope: ReminderQueryScope) => PromiseLike<SelectResult>,
): Promise<SelectResult> {
  const { select, result: first } = await selectReminderRowsWith((s) => run(s, 'oldest'));
  if (first.error || select === REMINDER_SELECT_NO_DEADLINE) return first;
  const urgent = await run(select, 'urgent');
  if (urgent.error) return first;
  return { data: mergeReminderRows(first.data, urgent.data), error: null };
}

/** 방금 저장한 게시물 (결과 화면·완료 알림에서 넘긴다) */
export interface JustSaved {
  /** 저장된 게시물 id. 비로그인·저장 실패면 null */
  postId: string | null;
  places: ReadonlyArray<{ place_name: string | null; address: string | null }>;
}

export type ReminderReason = 'deadline' | 'region' | 'forgotten';

export interface ReminderPick {
  candidate: ReminderCandidate;
  reason: ReminderReason;
  /** 저장 후 지난 달력 일수 */
  daysSinceSaved: number;
  /** 마감까지 남은 날 (마감이 없으면 null) */
  daysLeft: number | null;
  /** 방금 저장한 곳과 같은 동네면 그 동네 ('서울 성동구'), 아니면 null */
  sharedRegion: string | null;
}

/** 장소 id → 마지막으로 리마인드를 보여 준 시각 (ISO). reminderLog.ts */
export type ReminderLog = Readonly<Record<string, string>>;

interface Scored {
  pick: ReminderPick;
  urgent: boolean;
  score: number;
}

/**
 * 잊은 장소 한 곳을 고른다. 고를 곳이 없으면 null.
 * 같은 입력이면 늘 같은 결과 (동점이면 오래 저장한 순, 그다음 placeId 순).
 */
export function pickForgottenPlace(
  candidates: readonly ReminderCandidate[],
  justSaved: JustSaved,
  log: ReminderLog,
  now: Date,
  offsetMinutes: number = deviceOffsetMinutes(now),
): ReminderPick | null {
  return rankForgottenPlaces(candidates, justSaved, log, now, offsetMinutes)[0] ?? null;
}

/**
 * 리마인드할 수 있는 장소 전부를 우선순위대로 (pickForgottenPlace 는 이 목록의 첫 장소).
 * 공유 확장 완료 알림용 후보를 여러 개 미리 써 둘 때 쓴다 (shareReminder.ts).
 */
export function rankForgottenPlaces(
  candidates: readonly ReminderCandidate[],
  justSaved: JustSaved,
  log: ReminderLog,
  now: Date,
  offsetMinutes: number = deviceOffsetMinutes(now),
): ReminderPick[] {
  const savedNames = new Set(justSaved.places.map((p) => normalizePlaceName(p.place_name)).filter((n) => n !== ''));
  const savedRegions = new Set(justSaved.places.map((p) => regionOf(p.address)).filter((r): r is string => r !== null));
  const scored: Scored[] = [];

  for (const c of candidates) {
    // 나중에 갈 곳은 리마인드하지 않는다 (조회에서도 뺀다)
    if (c.visitedAt || c.laterAt) continue;
    if (justSaved.postId !== null && c.postId === justSaved.postId) continue;
    if (savedNames.has(normalizePlaceName(c.placeName))) continue;
    const age = daysSince(c.savedAt, now, offsetMinutes);
    if (age === null) continue;
    // 다시 꺼낸 곳은 꺼낸 날부터 센다. 문구의 "N주 전 저장"은 저장한 날 그대로다
    const idle = Math.min(age, daysSince(c.fadeFrom, now, offsetMinutes) ?? age);
    // 마감 남은 날은 기기 시간대가 아니라 한국 날짜 기준 (ends_on이 한국 달력 날짜)
    const daysLeft = c.endsOn ? daysUntil(c.endsOn, now) : null;
    if (daysLeft !== null && daysLeft < 0) continue; // 이미 끝남
    const urgent = daysLeft !== null && daysLeft <= DEADLINE_URGENT_DAYS;
    if (!urgent && idle < REMINDER_RULES.minAgeDays) continue;
    const lastShown = daysSince(log[c.placeId], now, offsetMinutes);
    const cooldown = urgent ? REMINDER_RULES.urgentCooldownDays : REMINDER_RULES.cooldownDays;
    if (lastShown !== null && lastShown < cooldown) continue;

    const region = regionOf(c.address);
    const sharedRegion = region !== null && savedRegions.has(region) ? region : null;
    const reason: ReminderReason = urgent ? 'deadline' : sharedRegion !== null ? 'region' : 'forgotten';
    const score = urgent
      ? -(daysLeft ?? 0) // 남은 날이 적을수록 높게
      : (sharedRegion !== null ? REMINDER_RULES.sameRegionBonus : 0) + Math.min(idle, REMINDER_RULES.maxAgeBonusDays);
    scored.push({ pick: { candidate: c, reason, daysSinceSaved: age, daysLeft, sharedRegion }, urgent, score });
  }

  scored.sort(
    (a, b) =>
      Number(b.urgent) - Number(a.urgent) ||
      b.score - a.score ||
      Date.parse(a.pick.candidate.savedAt) - Date.parse(b.pick.candidate.savedAt) ||
      (a.pick.candidate.placeId < b.pick.candidate.placeId ? -1 : a.pick.candidate.placeId > b.pick.candidate.placeId ? 1 : 0),
  );
  return scored.map((s) => s.pick);
}
