/**
 * 정한 투표 → 하루 코스 초안 → 친구에게 보내기. 순수 로직 (Node 테스트용)
 * API 문서: docs/api-contract.md "코스 만들기", "투표에 코스 붙이기". 흐름: docs/product/connected-flow.md
 */
import { SLOT_ORDER, type CoursePlan, type CourseSlot, type CourseStop, type Transport } from './course.ts';
import { haversineMeters } from './courseMap.ts';
import type { CourseSaved, PollCourse } from './courseSaver.ts';
import { dateDayNumber, dayNumberToDate, localDayNumber } from './localDay.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import type { CourseAnchor } from './placesClient.ts';
import { classify, kindOfCategory, type StopKind } from './placeKind.ts';
import { regionOf } from './postFilter.ts';
import { slotAt, slotFits } from './planTime.ts';
import { courseStopOf, courseTitleOf, type OwnerPoll, type PollOption, type PollsFailure } from './polls.ts';

// ---- 초안 ----
/** 차로 다니는지 모를 때 초안의 이동수단 */
export const DRAFT_TRANSPORT: Transport = 'walk';
/** 투표 코스 초안의 이동수단. 기기에 기억한 hasCar 가 true 면 자동차, 아니면 걷기 (묻지 않는다) */
export const draftTransport = (hasCar: boolean | null): Transport => (hasCar === true ? 'car' : DRAFT_TRANSPORT);
/** 걷기 코스의 구간 상한. 서버(_shared/course.ts TRANSPORT_RULES.walk)와 같아야 정한 곳이 빠지지 않는다 */
export const DRAFT_RADIUS_M = 1_500;
/** 서버 후보 상한 30곳 중 한 곳은 정한 곳 */
const POOL_MAX = 29;

export { kindOfCategory, type StopKind };
const SLOT_KIND: Record<CourseSlot, StopKind> = { lunch: 'meal', sight: 'sight', cafe: 'cafe', dinner: 'meal' };
/** 초안에 넣을 수 있는 내 장소. manual = 직접 추가하거나 고친 곳 */
export interface DraftPlace {
  kind: StopKind;
  manual: boolean;
  stop: Omit<CourseStop, 'slot'>;
  /** 서버가 이 칸에만 넣을 수 있다고 한 곳. 없으면 같은 종류의 칸 어디나 */
  only?: CourseSlot[];
}

export interface CourseDraft {
  stops: CourseStop[];
  /** 정한 곳의 칸. 뺄 수 없다. 정한 곳이 없는 코스면 null */
  pinned: CourseSlot | null;
  /** 바꿔 넣을 수 있는 곳 */
  pool: DraftPlace[];
  /** 서버가 채우지 못했거나 뺀 칸. 넣을 곳이 있으면 추가할 수 있다 */
  missing: CourseSlot[];
  /** 채우지 못한 이유 */
  notice: string | null;
  /** 코스 짜기가 실패해 나머지를 다시 채울 수 있는지. 저절로 다시 부르지 않는다 */
  retry: boolean;
  /** 이 초안을 짠 이동수단. 없으면 DRAFT_TRANSPORT */
  transport?: Transport;
}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const nameKey = (n: string): string => n.replace(/\s+/g, '').toLowerCase();
const meters = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number =>
  haversineMeters({ latitude: a.lat, longitude: a.lng }, { latitude: b.lat, longitude: b.lng });

export const DRAFT_PLACE_COLUMNS = 'id,place_name,address,category,lat,lng,naver_map_url,kakao_map_url,origin,visited_at,ends_on';

/** 정한 곳 둘레의 좌표 범위 (DB 조회용) */
export function draftBounds(o: { lat: number; lng: number }): { south: number; north: number; west: number; east: number } {
  const dLat = DRAFT_RADIUS_M / 111_000;
  const dLng = dLat / Math.max(0.1, Math.cos((o.lat * Math.PI) / 180));
  return { south: o.lat - dLat, north: o.lat + dLat, west: o.lng - dLng, east: o.lng + dLng };
}

/**
 * 내 장소 행 → 걸어갈 수 있는 안 가 본 곳 (가까운 순). 정한 곳과 이름이 같은 곳,
 * 같은 동네에서 다녀온 곳과 이름이 같은 곳, 약속 날짜(없으면 오늘, 한국) 전에 끝나는 곳은 뺀다
 */
export function draftPool(rows: unknown, o: PollOption, date: string | null = null, now: Date = new Date()): DraftPlace[] {
  if (o.lat === null || o.lng === null) return [];
  const center = { lat: o.lat, lng: o.lng };
  const day = date ?? dayNumberToDate(localDayNumber(now, KST_OFFSET_MINUTES));
  // 행은 정한 곳 둘레에서만 읽으므로 주소를 모르는 같은 이름도 같은 동네로 본다
  const visited = (Array.isArray(rows) ? rows : []).flatMap((r) => {
    const name = isObject(r) && str(r.visited_at) ? str(r.place_name) : null;
    return isObject(r) && name ? [{ key: nameKey(name), region: regionOf(str(r.address)) }] : [];
  });
  const wentTo = (key: string, region: string | null) => visited.some((v) => v.key === key && (v.region === null || region === null || v.region === region));
  const out: Array<DraftPlace & { far: number }> = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isObject(r) || str(r.visited_at)) continue;
    const id = str(r.id);
    const place_name = str(r.place_name);
    const category = str(r.category);
    const lat = num(r.lat);
    const lng = num(r.lng);
    const kind = kindOfCategory(category);
    if (!id || !place_name || lat === null || lng === null || kind === null || id === o.place_id) continue;
    const ends = str(r.ends_on);
    if ((ends !== null && dateDayNumber(ends) !== null && ends.slice(0, 10) < day) || wentTo(nameKey(place_name), regionOf(str(r.address)))) continue;
    const far = meters(center, { lat, lng });
    if (far > DRAFT_RADIUS_M) continue;
    const q = encodeURIComponent(place_name);
    out.push({
      far, kind, manual: r.origin === 'user',
      stop: {
        source: 'saved', place_id: id, place_name, address: str(r.address), category, lat, lng, leg_distance_m: null,
        naver_map_url: str(r.naver_map_url) ?? `https://map.naver.com/p/search/${q}`, kakao_map_url: str(r.kakao_map_url) ?? `https://map.kakao.com/link/search/${q}`,
      },
    });
  }
  const seen = new Set([nameKey(o.place_name)]);
  return out
    .sort((a, b) => a.far - b.far)
    .filter((c) => !seen.has(nameKey(c.stop.place_name)) && Boolean(seen.add(nameKey(c.stop.place_name))))
    .map(({ far: _far, ...c }) => c);
}

/** 정한 곳의 지금 종류. 내 장소 행이 있으면 그 값을 따른다 (서버도 저장 장소의 지금 종류를 본다) */
export function decidedCategory(rows: unknown, o: PollOption): string | null {
  const row = Array.isArray(rows) ? rows.find((r) => isObject(r) && o.place_id !== null && r.id === o.place_id) : null;
  return isObject(row) ? str(row.category) : o.category;
}

/** 종류를 모르는 곳은 투표에서 고른 종류로 부른다. 서버가 그 칸에 놓는다 */
const KIND_CATEGORY: Record<NonNullable<OwnerPoll['kind']>, string> = { meal: '음식점', cafe: '카페', sight: '관광명소', bar: '술집' };
const isBar = (category: string | null): boolean => classify(category ?? '') === 'bar';
/** 만날 시각. 시간을 정하지 않았으면 오늘 가는 약속만 지금 시각 (한국) */
function startTime(date: string | null, time: string | null | undefined, now: Date): string | null {
  if (date !== null && time) return time;
  const kst = new Date(now.getTime() + 9 * 3_600_000).toISOString();
  return date === kst.slice(0, 10) ? kst.slice(11, 16) : null;
}
/** 이 시각의 약속은 저녁부터다. 짤 칸이 저녁뿐이다 */
const isLate = (time: string): boolean => !slotFits('cafe', time);

type PlanWhen = Pick<OwnerPoll, 'kind'> & Partial<Pick<OwnerPoll, 'planDate' | 'planTime'>>;
/** date 의 약속 시간. 날짜를 바꾸면 앞 날짜의 시간을 따르지 않는다 */
const timeOf = (p: PlanWhen, date: string | null): string | null => (date !== null && date === (p.planDate ?? null) ? p.planTime ?? null : null);

/** 저녁 약속이 분명한지: 술집이거나 오후 3시 뒤에 만나는 약속 */
export function isEveningPlan(p: PlanWhen, category: string | null, date: string | null, now: Date = new Date()): boolean {
  const start = startTime(date, timeOf(p, date), now);
  return isBar(category) || ((category ?? '').trim() === '' && p.kind === 'bar') || (start !== null && !slotFits('lunch', start));
}

/** 약속 시간에 짤 칸. 지난 시간대의 칸은 짜지 않는다 */
function planSlots(p: PlanWhen, category: string | null, date: string | null, now: Date): CourseSlot[] {
  const start = startTime(date, timeOf(p, date), now);
  const evening = isEveningPlan(p, category, date, now);
  return SLOT_ORDER.filter((s) => !(evening && s === 'lunch') && slotFits(s, start));
}

/** 이곳에서 만난 뒤에 더 넣을 칸이 있는지. 저녁에 식당에서 만나면 저녁 한 칸뿐이라 짤 것이 없다 */
export function worthPlanning(p: PlanWhen, o: Pick<PollOption, 'category'>, date: string | null): boolean {
  const time = timeOf(p, date);
  if (time === null || !isLate(time)) return true;
  const kind = str(o.category) === null ? (p.kind === 'cafe' || p.kind === 'sight' ? p.kind : 'meal') : kindOfCategory(o.category);
  return kind === 'cafe' || kind === 'sight';
}

/**
 * 정한 곳 주변에서 짜는 요청 (계약 "약속 장소 주변"). 저장한 후보가 없어도 부른다. 위치를 모르면 null.
 * 직접 추가하거나 고친 곳은 집 주소일 수 있어 저절로 넣지 않는다.
 */
export function anchorRequest(p: PlanWhen, o: PollOption, category: string | null, pool: readonly DraftPlace[], date: string | null = null, now: Date = new Date()): { placeIds: string[]; slots: CourseSlot[]; anchor: CourseAnchor } | null {
  if (o.lat === null || o.lng === null) return null;
  // 종류를 모르는 곳은 서버가 점심 칸에 두므로 시간이 있으면 식사로 보내 그 시간의 칸에 둔다
  // 숙소처럼 칸을 알 수 없는 종류도 투표에서 고른 종류를 따른다
  const own = (classify(category ?? '') !== null ? str(category) : null) ?? (p.kind !== null ? KIND_CATEGORY[p.kind] : timeOf(p, date) !== null ? KIND_CATEGORY.meal : str(category));
  return {
    placeIds: pool.filter((c) => !c.manual).slice(0, POOL_MAX + 1).map((c) => c.stop.place_id as string),
    slots: planSlots(p, category, date, now),
    anchor: { place_id: o.place_id, place_name: o.place_name, address: o.address, category: own, lat: o.lat, lng: o.lng },
  };
}

/**
 * 정한 곳 주변에서 짤 수 없는 서버에 보내는 코스 짜기 요청. 짤 후보가 없으면 null.
 * 정한 곳이 저장 장소이고 종류를 알면 같은 종류의 다른 후보를 빼서 서버가 그 칸에 정한 곳을 넣게 한다.
 * 아니면 정한 곳의 칸을 빼고 나머지만 짠 뒤 mergeDraft 가 합친다.
 * 직접 추가하거나 고친 곳은 집 주소일 수 있어 저절로 넣지 않는다.
 */
export function draftRequest(p: PlanWhen, o: PollOption, category: string | null, pool: readonly DraftPlace[], date: string | null = null, now: Date = new Date()): { placeIds: string[]; slots: CourseSlot[] } | null {
  const own = courseStopOf(p, o);
  if (!own) return null;
  const auto = pool.filter((c) => !c.manual);
  const ids = (list: readonly DraftPlace[]) => list.slice(0, POOL_MAX).map((c) => c.stop.place_id as string);
  const kind = o.place_id === null ? null : kindOfCategory(category);
  if (o.place_id !== null && kind !== null) return { placeIds: [o.place_id, ...ids(auto.filter((c) => c.kind !== kind))], slots: timeOf(p, date) === null ? [...SLOT_ORDER] : planSlots(p, category, date, now) };
  const placeIds = [...(o.place_id === null ? [] : [o.place_id]), ...ids(auto)];
  const slots = SLOT_ORDER.filter((s) => s !== own.slot && slotFits(s, timeOf(p, date)));
  return placeIds.length > 0 && slots.length > 0 ? { placeIds, slots } : null;
}

/** 칸 순서로 놓고 앞 칸에서 직선 거리를 다시 잰다 */
export function withLegs(stops: readonly CourseStop[]): CourseStop[] {
  const sorted = [...stops].sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot));
  return sorted.map((s, i) => ({ ...s, leg_distance_m: i === 0 ? null : Math.round(meters(sorted[i - 1], s)) }));
}

/** 서버가 준 바꿔 넣을 곳을 앞에, 나머지 내 장소를 뒤에 둔다. 같은 곳은 한 번만 */
export function mergePool(pool: readonly DraftPlace[], alternatives: CoursePlan['alternatives'] = {}): DraftPlace[] {
  const out = new Map<string, DraftPlace>();
  for (const slot of SLOT_ORDER) {
    for (const { slot: _slot, ...stop } of alternatives[slot] ?? []) {
      const key = nameKey(stop.place_name);
      const seen = out.get(key);
      const mine = pool.find((c) => c.stop.place_id !== null && c.stop.place_id === stop.place_id);
      if (mine) out.set(key, mine);
      else out.set(key, { kind: SLOT_KIND[slot], manual: false, stop, only: [...new Set([...(seen?.only ?? []), slot])] });
    }
  }
  for (const c of pool) if (!out.has(nameKey(c.stop.place_name))) out.set(nameKey(c.stop.place_name), c);
  return [...out.values()];
}

/** 정한 곳이 반드시 들어간 초안. stops null = 짜지 못함(정한 곳 한 칸) */
export function mergeDraft(p: PlanWhen, o: PollOption, stops: readonly CourseStop[] | null, pool: readonly DraftPlace[], failed: string | null = null, plan: Pick<CoursePlan, 'anchorSlot' | 'alternatives' | 'missing'> | null = null): CourseDraft | null {
  const own = courseStopOf(p, o);
  if (!own) return null;
  const planned = stops?.find((s) => o.place_id !== null && s.place_id === o.place_id);
  const placed = plan?.anchorSlot ?? planned?.slot ?? own.slot;
  // 만날 곳이 약속 시간의 칸에 오게 하고 그 칸에 있던 식사는 만날 곳이 있던 칸으로 옮긴다
  const pinned = slotAt(placed, p.planTime);
  // 친구가 고른 이름과 주소를 그대로 사용한다
  const rest = (stops ?? [])
    .filter((s) => s.slot !== placed && nameKey(s.place_name) !== nameKey(own.place_name))
    .map((s) => (s.slot === pinned ? { ...s, slot: placed } : s))
    .filter((s) => slotFits(s.slot, p.planTime));
  return { stops: withLegs([...rest, { ...own, slot: pinned }]), pinned, pool: plan?.anchorSlot ? mergePool(pool, plan.alternatives) : [...pool], missing: plan?.anchorSlot ? plan.missing.filter((m) => m !== pinned) : [], notice: failed ?? (rest.length === 0 ? DRAFT_ALONE : null), retry: failed !== null };
}

export const DRAFT_ALONE = '가까이에 넣을 곳을 찾지 못해 이곳만 담았어요. 이대로 보내도 돼요.';

/** 칸을 뺀다. 뺀 곳은 그 칸의 첫 후보가 되어 '추가'로 되살릴 수 있다. 정한 곳은 그대로 */
export function dropStop(d: CourseDraft, slot: CourseSlot): CourseDraft {
  const old = d.stops.find((s) => s.slot === slot);
  if (!old || slot === d.pinned) return d;
  const { slot: _slot, ...stop } = old;
  const seen = d.pool.find((c) => nameKey(c.stop.place_name) === nameKey(old.place_name));
  const fits = seen && (seen.only ? seen.only.includes(slot) : seen.kind === SLOT_KIND[slot]);
  const back: DraftPlace = !seen ? { kind: SLOT_KIND[slot], manual: false, stop, only: [slot] }
    : fits ? seen
    : { ...seen, only: [...(seen.only ?? SLOT_ORDER.filter((s) => SLOT_KIND[s] === seen.kind)), slot] };
  return {
    ...d,
    stops: withLegs(d.stops.filter((s) => s.slot !== slot)),
    pool: [back, ...d.pool.filter((c) => c !== seen)],
    missing: SLOT_ORDER.filter((s) => s === slot || d.missing.includes(s)),
  };
}

const candidates = (d: CourseDraft, slot: CourseSlot): DraftPlace[] => {
  const used = new Set(d.stops.map((s) => nameKey(s.place_name)));
  return slot === d.pinned ? [] : d.pool.filter((c) => (c.only ? c.only.includes(slot) : c.kind === SLOT_KIND[slot]) && !used.has(nameKey(c.stop.place_name)));
};
export const canSwap = (d: CourseDraft, slot: CourseSlot): boolean => candidates(d, slot).length > 0;

/** 같은 종류의 다음 내 장소로 바꾼다. 바꾼 곳은 다음에 다시 나오도록 맨 뒤로 보낸다 */
export function swapStop(d: CourseDraft, slot: CourseSlot): CourseDraft {
  const [next] = candidates(d, slot);
  const old = d.stops.find((s) => s.slot === slot);
  if (!next || !old) return d;
  const { slot: _slot, ...rest } = old;
  const back = d.pool.find((c) => nameKey(c.stop.place_name) === nameKey(old.place_name)) ?? { kind: SLOT_KIND[slot], manual: false, stop: rest };
  return {
    ...d,
    stops: withLegs(d.stops.map((s) => (s.slot === slot ? { ...next.stop, slot } : s))),
    pool: [...d.pool.filter((c) => c !== back), back],
  };
}

/** 서버가 채우지 못했거나 뺀 칸 중 넣을 곳이 있는 칸 */
export const openSlots = (d: CourseDraft): CourseSlot[] => d.missing.filter((m) => !d.stops.some((s) => s.slot === m) && canSwap(d, m));

/** 빈 칸에 첫 후보를 넣는다 */
export function addStop(d: CourseDraft, slot: CourseSlot): CourseDraft {
  const [next] = candidates(d, slot);
  if (!next || d.stops.some((s) => s.slot === slot)) return d;
  return { ...d, stops: withLegs([...d.stops, { ...next.stop, slot }]), pool: [...d.pool.filter((c) => c !== next), next] };
}

/** 초안에서 바꿔 넣은 곳 중 직접 추가하거나 고친 곳. 저장하기 전에 공개해도 되는지 묻는다 */
export function manualStops(d: CourseDraft): Array<{ id: string; name: string }> {
  return d.stops.flatMap((s) => (s.place_id !== null && s.slot !== d.pinned && d.pool.some((c) => c.manual && c.stop.place_id === s.place_id) ? [{ id: s.place_id, name: s.place_name }] : []));
}

/** save_course 인자 */
export function pollCourseArgs(p: Pick<OwnerPoll, 'region'>, stops: readonly CourseStop[], date: string | null, transport: Transport = DRAFT_TRANSPORT): Obj {
  return { p_title: courseTitleOf(p), p_region_label: p.region, p_course_date: date, p_transport: transport, p_party_size: null, p_stops: stops };
}

// ---- 초안 기억 ----
/** 화면을 나갔다 와도 코스 짜기(시간 10회)를 다시 부르지 않게 앱이 켜져 있는 동안 기억한다 */
export const COURSE_DRAFT_TTL_MS = 30 * 60_000;
const drafts = new Map<string, { draft: CourseDraft; at: number }>();
export const keepCourseDraft = (key: string, draft: CourseDraft, now: number = Date.now()): void => void drafts.set(key, { draft, at: now });
export const clearCourseDraft = (key: string): void => void drafts.delete(key);

const planning = new Map<string, Promise<CourseDraft | null>>();
/** 짜는 동안 화면을 나갔다 와도 한 번만 부르고 결과를 기억한다 */
export function planDraft(key: string, run: () => Promise<CourseDraft | null>): Promise<CourseDraft | null> {
  const already = planning.get(key);
  if (already) return already;
  const p = run()
    .then((d) => {
      if (d) keepCourseDraft(key, d);
      return d;
    })
    .finally(() => planning.delete(key));
  planning.set(key, p);
  return p;
}
export const draftPlanning = (key: string): Promise<CourseDraft | null> | null => planning.get(key) ?? null;
export function readCourseDraft(key: string, now: number = Date.now()): CourseDraft | null {
  const d = drafts.get(key);
  return d && now - d.at < COURSE_DRAFT_TTL_MS ? d.draft : null;
}

// ---- 친구에게 보내기 ----
type Linked = { ok: true; poll: OwnerPoll } | PollsFailure;
export type LinkOutcome = { kind: 'linked'; poll: OwnerPoll } | { kind: 'declined' } | { kind: 'failed'; failure: PollsFailure };

/**
 * 투표 링크에 코스를 붙인다. 서버가 요구할 때만(직접 추가하거나 고친 장소) 한 번 묻는다.
 * ask 는 확인받은 장소 id를 돌려준다. null = 사용자가 돌아감, [] = 어떤 장소인지 읽지 못함
 */
export async function linkCourse(link: (confirmed: string[]) => Promise<Linked>, ask: () => Promise<string[] | null>, confirmed: readonly string[] = []): Promise<LinkOutcome> {
  const first = await link([...confirmed]);
  if (first.ok) return { kind: 'linked', poll: first.poll };
  if (first.error.code !== 'CONFIRM_REQUIRED') return { kind: 'failed', failure: first };
  const ids = await ask();
  if (ids === null) return { kind: 'declined' };
  if (ids.length === 0) return { kind: 'failed', failure: first };
  const second = await link([...new Set([...confirmed, ...ids])]);
  return second.ok ? { kind: 'linked', poll: second.poll } : { kind: 'failed', failure: second };
}

export type SendOutcome =
  | { kind: 'linked'; course: PollCourse; poll: OwnerPoll }
  /** 저장만 했다. 링크에 붙일 수 없는 서버이면 정한 곳 알림 글을 보낸다 */
  | { kind: 'saved'; course: PollCourse; why: 'unsupported' | 'declined' | 'left' }
  /** 저장은 했다. 다시 보내면 붙이기부터 한다 */
  | { kind: 'link_failed'; course: PollCourse; failure: PollsFailure }
  | { kind: 'not_saved'; result: Exclude<CourseSaved, { kind: 'saved' }> };

/** 저장 → 투표 링크에 붙이기. here 는 같은 회원이 화면을 보고 있는지. 떠났으면 묻지도 공개하지도 않는다 */
export async function sendCourse(d: {
  save: () => Promise<CourseSaved>;
  canLink: boolean;
  link: (course: PollCourse, confirmed: string[]) => Promise<Linked>;
  ask: (course: PollCourse) => Promise<string[] | null>;
  here: () => boolean;
  /** 저장하기 전에 이미 확인받은 장소 */
  confirmed?: readonly string[];
}): Promise<SendOutcome> {
  const r = await d.save();
  if (r.kind !== 'saved') return { kind: 'not_saved', result: r };
  const { course } = r;
  if (!d.canLink) return { kind: 'saved', course, why: 'unsupported' };
  if (!d.here()) return { kind: 'saved', course, why: 'left' };
  const l = await linkCourse((ids) => d.link(course, ids), async () => (d.here() ? d.ask(course) : null), d.confirmed);
  if (l.kind === 'linked') return { kind: 'linked', course, poll: l.poll };
  if (l.kind === 'declined') return { kind: 'saved', course, why: 'declined' };
  const code = l.failure.error.code;
  return code === 'CONFIG_MISSING' || code === 'NOT_DEPLOYED' ? { kind: 'saved', course, why: 'unsupported' } : { kind: 'link_failed', course, failure: l.failure };
}

/** 링크에 코스를 붙일 수 있는 투표인지 */
export const canLinkCourse = (p: Pick<OwnerPoll, 'courseId' | 'hidden' | 'shareUrl' | 'decided'>): boolean =>
  p.courseId !== undefined && !p.hidden && p.shareUrl !== null && p.decided !== null;

/** 공개해도 되는지 물어볼 장소. 이 투표의 후보로 이미 공개한 곳은 묻지 않는다 (서버 set_poll_course 와 같은 기준) */
export function unconfirmedPlaces(
  stops: ReadonlyArray<{ place_id: string | null; place_name: string; address: string | null }>,
  originRows: unknown,
  options: readonly Pick<PollOption, 'place_id' | 'place_name' | 'address'>[],
): Array<{ id: string; name: string }> {
  const manual = new Set((Array.isArray(originRows) ? originRows : []).flatMap((r) => (isObject(r) && r.origin === 'user' && str(r.id) ? [r.id as string] : [])));
  return stops.flatMap((s) =>
    s.place_id !== null && manual.has(s.place_id) && !options.some((o) => o.place_id === s.place_id && o.place_name === s.place_name && o.address === s.address)
      ? [{ id: s.place_id, name: s.place_name }]
      : [],
  );
}

// ---- 화면 ----
export type NextAction = 'draft' | 'announce' | 'send' | 'open' | 'check';

/** 정한 뒤 지금 할 일 하나 */
export function nextAction(p: Pick<OwnerPoll, 'courseId' | 'hidden' | 'shareUrl' | 'decided'>, o: Pick<PollOption, 'lat'>, course: PollCourse | null | undefined): NextAction {
  if (course && p.courseId === course.id) return 'open';
  if (o.lat === null || !canLinkCourse(p)) return 'announce';
  if (course === undefined) return 'check';
  return course ? 'send' : 'draft';
}
