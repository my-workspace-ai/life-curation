/**
 * 다른 사람의 코스 (3차) — 순수 함수 (Node 테스트용)
 * 계약: docs/api-contract.md "공개 코스". 사용자 결정 1·3·5 (docs/product/course-and-review.md 11절):
 * 무료는 동네별 최신 3개 미리보기, 프리미엄은 전체 열람·내 코스로 가져오기 (결제는 구현하지 않고 잠금 안내만),
 * 작성자는 익명 닉네임, 후기는 별점만 공개하고 글은 작성자가 고를 때만.
 */
import { SLOT_ORDER, TRANSPORTS, type CourseSlot, type Transport } from './course.ts';

export const PUBLIC_COURSE_REGIONS_RPC = 'public_course_regions';
export const PUBLIC_COURSES_RPC = 'public_courses';
export const COPY_PUBLIC_COURSE_RPC = 'copy_public_course';
export const REPORT_COURSE_RPC = 'report_course';
export const SET_COURSE_PUBLIC_RPC = 'set_course_public';
export const SET_REVIEW_BODY_PUBLIC_RPC = 'set_review_body_public';
// 공개 코스 관리 (마이그레이션 20261202170000_course_moderation.sql)
export const BLOCK_COURSE_AUTHOR_RPC = 'block_course_author';
export const CLEAR_COURSE_AUTHOR_BLOCKS_RPC = 'clear_course_author_blocks';
export const ACCEPT_COURSE_TERMS_RPC = 'accept_course_terms';
export const COURSE_TERMS_ACCEPTED_RPC = 'course_terms_accepted_at';

export type Plan = 'free' | 'premium';

export interface PublicStop {
  slot: CourseSlot;
  place_name: string;
  category: string | null;
  address: string | null;
  lat: number;
  lng: number;
  naver_map_url: string;
  kakao_map_url: string;
  leg_distance_m: number | null;
  source: 'saved' | 'suggested';
  rating: number | null;
  reviewBody: string | null;
}

export interface PublicCourse {
  id: string;
  title: string;
  region: string | null;
  transport: Transport;
  totalDistanceM: number;
  publishedAt: string | null;
  nickname: string;
  mine: boolean;
  stops: PublicStop[];
}

export interface PublicCoursePage {
  plan: Plan;
  total: number;
  locked: number;
  /** 내가 숨긴 작성자 수 (마이그레이션 전 서버면 0) */
  blockedAuthors: number;
  courses: PublicCourse[];
}

export interface PublicRegion {
  region: string;
  count: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function toPublicStop(raw: unknown): PublicStop | null {
  if (!isObject(raw)) return null;
  const slot = raw.slot;
  const place_name = str(raw.place_name);
  const lat = num(raw.lat);
  const lng = num(raw.lng);
  const naver = typeof raw.naver_map_url === 'string' && raw.naver_map_url.startsWith('https://map.naver.com/') ? raw.naver_map_url : null;
  const kakao = typeof raw.kakao_map_url === 'string' && raw.kakao_map_url.startsWith('https://map.kakao.com/') ? raw.kakao_map_url : null;
  if (typeof slot !== 'string' || !(SLOT_ORDER as readonly string[]).includes(slot) || !place_name || lat === null || lng === null || !naver || !kakao) {
    return null;
  }
  const rating = num(raw.rating);
  const leg = num(raw.leg_distance_m);
  return {
    slot: slot as CourseSlot,
    place_name,
    category: str(raw.category),
    address: str(raw.address),
    lat,
    lng,
    naver_map_url: naver,
    kakao_map_url: kakao,
    leg_distance_m: leg !== null && leg >= 0 ? Math.round(leg) : null,
    source: raw.source === 'saved' ? 'saved' : 'suggested',
    rating: rating !== null && rating >= 1 && rating <= 5 ? Math.round(rating) : null,
    reviewBody: str(raw.review_body),
  };
}

function toPublicCourse(raw: unknown): PublicCourse | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  const title = str(raw.title);
  if (!title) return null;
  return {
    id: raw.id,
    title,
    region: str(raw.region),
    transport: typeof raw.transport === 'string' && (TRANSPORTS as readonly string[]).includes(raw.transport) ? (raw.transport as Transport) : 'walk',
    totalDistanceM: num(raw.total_distance_m) ?? 0,
    publishedAt: str(raw.published_at),
    nickname: str(raw.nickname) ?? '익명',
    mine: raw.mine === true,
    stops: (Array.isArray(raw.stops) ? raw.stops : []).map(toPublicStop).filter((s): s is PublicStop => s !== null),
  };
}

/** rpc/public_courses 결과 → 화면 모델. 모양이 다르면 null */
export function parsePublicCoursePage(raw: unknown): PublicCoursePage | null {
  if (!isObject(raw) || !Array.isArray(raw.courses)) return null;
  return {
    plan: raw.plan === 'premium' ? 'premium' : 'free',
    total: Math.max(0, num(raw.total) ?? 0),
    locked: Math.max(0, num(raw.locked) ?? 0),
    blockedAuthors: Math.max(0, num(raw.blocked_authors) ?? 0),
    courses: raw.courses.map(toPublicCourse).filter((c): c is PublicCourse => c !== null),
  };
}

/** rpc/public_course_regions 결과 → 동네 목록 */
export function parsePublicRegions(raw: unknown): PublicRegion[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r) => (isObject(r) && str(r.region) ? { region: r.region as string, count: Math.max(0, num(r.course_count) ?? 0) } : null))
    .filter((r): r is PublicRegion => r !== null && r.count > 0);
}

/** 무료 플랜 잠금 안내. 잠긴 코스가 없으면 null (결제는 아직 없으므로 "준비 중"으로 안내한다) */
export function lockMessage(page: Pick<PublicCoursePage, 'plan' | 'locked'>): { title: string; message: string } | null {
  if (page.plan === 'premium' || page.locked <= 0) return null;
  return {
    title: `이 동네 코스 ${page.locked}개가 더 있어요`,
    message: '무료로는 동네마다 최신 코스 3개를 미리 볼 수 있어요. 전체 코스와 "내 코스로 가져오기"는 프리미엄에서 열려요. 프리미엄은 준비 중이에요.',
  };
}

export type ReportReason = 'spam' | 'inappropriate' | 'privacy' | 'other';
export const REPORT_REASONS: ReadonlyArray<{ value: ReportReason; label: string }> = [
  { value: 'spam', label: '광고·도배' },
  { value: 'inappropriate', label: '부적절한 내용' },
  { value: 'privacy', label: '개인정보 노출' },
  { value: 'other', label: '기타' },
];

/** 공개 코스 RPC 오류 분류: plan = 무료 플랜이라 가져올 수 없음 */
export function isPlanRequired(error: unknown): boolean {
  return isObject(error) && typeof error.message === 'string' && /\bPLAN_REQUIRED\b/.test(error.message);
}

/** 공개 RPC 오류: 이용 규칙 동의가 필요함 (set_course_public 22023 TERMS_REQUIRED) */
export function isTermsRequired(error: unknown): boolean {
  return isObject(error) && typeof error.message === 'string' && /\bTERMS_REQUIRED\b/.test(error.message);
}

/** 공개 코스 이용 규칙 (App Store 가이드라인 1.2). 처음 공개할 때 동의를 받는다 */
export const COURSE_TERMS_TEXT =
  '공개 코스 이용 규칙: 불쾌하거나 남을 해치는 내용, 광고, 다른 사람의 개인정보를 올리지 않아요. 규칙을 어긴 코스는 알리지 않고 숨기거나 지울 수 있어요.';

/**
 * 공개 전환 확인 문구. 노출 항목(장소 이름·주소·좌표·공개 시각)을 알리고,
 * 직접 추가하거나 고친 장소(places.origin = 'user')가 있으면 이름을 들어 경고한다. 동의 전이면 이용 규칙을 붙인다.
 */
export function publishConfirm(input: {
  stops: ReadonlyArray<{ place_name: string; place_id: string | null }>;
  userAddedPlaceIds: ReadonlySet<string>;
  termsAccepted: boolean;
}): { title: string; message: string; confirmLabel: string } {
  const parts = [
    '다른 로그인 사용자에게 익명 닉네임과 함께 아래 내용이 보여요.',
    '· 코스 이름·동네·이동수단·총 거리·공개한 시각\n· 장소마다 이름·주소·좌표(지도 위치)·카테고리·별점',
    '날짜·인원은 보이지 않고, 후기 글은 장소마다 따로 공개할 때만 보여요. 프리미엄 회원이 내 코스로 가져간 사본은 공개를 해제해도 남아요.',
  ];
  const added = input.stops.filter((s) => s.place_id !== null && input.userAddedPlaceIds.has(s.place_id)).map((s) => s.place_name);
  if (added.length > 0) {
    parts.push(`직접 추가하거나 고친 장소가 있어요: ${added.join(', ')}. 집·회사처럼 나만 아는 곳이면 공개하지 마세요.`);
  }
  if (!input.termsAccepted) parts.push(`${COURSE_TERMS_TEXT} 공개하면 이 규칙에 동의하게 돼요.`);
  return {
    title: '이 코스를 공개할까요?',
    message: parts.join('\n\n'),
    confirmLabel: input.termsAccepted ? '공개하기' : '규칙에 동의하고 공개',
  };
}
