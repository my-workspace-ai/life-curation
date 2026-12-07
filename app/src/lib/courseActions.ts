import type { CourseStage } from './courseDone.ts';

/**
 * 코스 상세의 "가기 전 / 다녀온 뒤" 두 상태와, 상태마다 하나만 보이는 주 버튼, 나머지 동작을 담는 더보기 메뉴의 순서.
 * 화면(app/course/[id].tsx)은 이 결과대로 그리기만 한다 (docs/product/ux-simplify.md 7-3절).
 */
export type CoursePhase = 'before' | 'after';

/** next: 또 같이 갈 곳 / done: 다녀왔어요 / activate: 오늘 이 코스로 가요 / send: 친구에게 보내기 */
export type CoursePrimary = 'next' | 'done' | 'activate' | 'send' | null;

export type CourseMenuItem = 'send' | 'date' | 'markDone' | 'undoDone' | 'watch' | 'finish' | 'route' | 'publish' | 'unpublish' | 'delete';

export interface CourseMenuInput {
  stage: CourseStage;
  /** 친구에게 보낼 경로가 있고 아직 다녀오지 않은 코스 */
  canSend: boolean;
  /** 날짜를 바꿀 수 있다 (가기 전 코스) */
  canDate: boolean;
  /** 진행 중인데 도착 알림이 꺼져 있어 다시 켤 수 있다 */
  canWatch: boolean;
  /** 카카오맵 전체 길찾기 링크가 있다 */
  hasRoute: boolean;
  /** 친구에게 받은 코스. 공개를 바꿀 수 없다 */
  received: boolean;
  isPublic: boolean;
}

export const coursePhase = (stage: CourseStage): CoursePhase => (stage === 'done' ? 'after' : 'before');

export function coursePrimary({ stage, canSend }: Pick<CourseMenuInput, 'stage' | 'canSend'>): CoursePrimary {
  switch (stage) {
    case 'done':
      return 'next';
    case 'active':
    case 'reviewed':
    case 'past':
      return 'done';
    case 'start':
      return 'activate';
    default:
      return canSend ? 'send' : null;
  }
}

export function courseMenu(o: CourseMenuInput): CourseMenuItem[] {
  const primary = coursePrimary(o);
  const before = coursePhase(o.stage) === 'before';
  const items: CourseMenuItem[] = [];
  if (o.canSend && before && (o.stage === 'start' || o.stage === 'idle') && primary !== 'send') items.push('send');
  if (o.stage === 'active') {
    if (o.canWatch) items.push('watch');
    items.push('finish');
  }
  if (o.canDate && before) items.push('date');
  if (o.stage === 'start' || o.stage === 'idle') items.push('markDone');
  if (o.stage === 'done') items.push('undoDone');
  if (o.hasRoute) items.push('route');
  if (!o.received) items.push(o.isPublic ? 'unpublish' : 'publish');
  items.push('delete');
  return items;
}
