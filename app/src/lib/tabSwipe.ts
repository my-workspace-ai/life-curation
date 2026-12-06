/**
 * 옆으로 밀어 하단 탭을 옮기는 규칙 (순수 함수). 값은 theme/tokens.ts tabSwipe, 원칙은 docs/product/motion.md 2-6절.
 * 화면은 components/TabSwipe.tsx 로 감싸기만 한다.
 */
import { tabSwipe } from '../theme/tokens.ts';

/** 하단 탭 순서. 탭 바(`(tabs)/_layout.tsx`)와 밀기가 함께 쓴다 */
export const TAB_ORDER = [
  { name: '(home)', href: '/', label: '홈' },
  { name: 'my', href: '/my', label: '내 장소' },
  { name: 'course', href: '/course', label: '같이 가기' },
  { name: 'settings', href: '/settings', label: '설정' },
] as const;

export type TabName = (typeof TAB_ORDER)[number]['name'];

export function tabIndexOf(name: TabName): number {
  return TAB_ORDER.findIndex((t) => t.name === name);
}

export interface SwipeMove {
  dx: number;
  dy: number;
  /** 손가락을 댄 x (화면 기준) */
  startX: number;
  width: number;
  /** 손가락을 댄 뒤 지난 시간 */
  elapsedMs: number;
  touches: number;
  /** 가로 목록 위에서 시작했거나 키보드가 올라와 있다 */
  blocked: boolean;
}

/** wait: 아직 모른다 / claim: 탭 밀기 시작 / reject: 손을 뗄 때까지 탭 밀기가 아니다 */
export type SwipeDecision = 'wait' | 'claim' | 'reject';

export function swipeDecision(m: SwipeMove): SwipeDecision {
  if (m.blocked || m.touches !== 1) return 'reject';
  if (m.startX < tabSwipe.edgeGuard || m.startX > m.width - tabSwipe.edgeGuard) return 'reject';
  const ax = Math.abs(m.dx);
  const ay = Math.abs(m.dy);
  if (ax < tabSwipe.slop && ay < tabSwipe.slop) return 'wait';
  if (m.elapsedMs > tabSwipe.maxHoldMs) return 'reject';
  return ax > ay * tabSwipe.axisRatio ? 'claim' : 'reject';
}

/**
 * 탭 밀기가 아니라고 판단한 손가락이 옆으로 움직였으면 누름만 취소한다 (탭은 옮기지 않는다).
 * 세로로 움직인 손가락은 스크롤이 스스로 누름을 취소한다.
 */
export function cancelsPress({ dx, dy, touches }: Pick<SwipeMove, 'dx' | 'dy' | 'touches'>): boolean {
  return touches === 1 && Math.abs(dx) >= tabSwipe.slop && Math.abs(dx) > Math.abs(dy);
}

/** 손을 뗄 때의 속도. 마지막으로 움직인 뒤 멈춰 있었으면 0 (PanResponder 는 마지막 속도를 남겨 둔다) */
export function releaseVelocity(vx: number, sinceMoveMs: number): number {
  return sinceMoveMs > tabSwipe.restMs ? 0 : vx;
}

/** 그 방향의 이웃 탭. 왼쪽으로 밀면(dx < 0) 오른쪽 탭. 없으면 null */
function neighbor(index: number, dx: number): number | null {
  const next = index + (dx < 0 ? 1 : -1);
  return next >= 0 && next < TAB_ORDER.length ? next : null;
}

/** 손을 뗄 때 옮길 탭. null 이면 제자리로. dx 는 손가락을 댄 곳부터 잰다 */
export function swipeTarget({ index, dx, vx, width }: { index: number; dx: number; vx: number; width: number }): number | null {
  const distance = Math.abs(dx);
  // 민 방향으로의 속도 (되돌리면 음수)
  const speed = vx * Math.sign(dx);
  if (speed <= -tabSwipe.velocity) return null;
  const far = distance >= width * tabSwipe.distance;
  const fast = distance >= tabSwipe.minFlick && speed >= tabSwipe.velocity;
  return far || fast ? neighbor(index, dx) : null;
}

/** 손가락을 따라 화면이 움직인 거리. dx 는 손가락을 댄 곳부터 잰다 */
export function shiftFor({ index, dx, width, reduceMotion }: { index: number; dx: number; width: number; reduceMotion: boolean }): number {
  if (reduceMotion) return 0;
  const moved = Math.max(0, Math.abs(dx) - tabSwipe.slop);
  const ratio = neighbor(index, dx) === null ? tabSwipe.resist : tabSwipe.follow;
  return Math.sign(dx) * Math.min(moved * ratio, width * tabSwipe.maxShift);
}

/** 새 탭 화면이 들어오기 시작하는 위치 */
export function enterShift(from: number, to: number, reduceMotion: boolean): number {
  if (reduceMotion || from === to) return 0;
  return to > from ? tabSwipe.enterOffset : -tabSwipe.enterOffset;
}
