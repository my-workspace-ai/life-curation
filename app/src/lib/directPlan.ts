/**
 * 바로 약속 — 순수 로직 (Node 테스트용). 화면은 app/poll/plan.tsx.
 * API 문서: docs/api-contract.md "바로 약속, 약속 시간, 약속 취소"
 */
import { isLost } from './receivedPlans.ts';
import type { OwnerPoll, PlanTarget, PollsFailure } from './polls.ts';

/** 바로 약속 화면. friendId 는 먼저 골라 둘 친구의 연결 id */
export function planRoute(target: PlanTarget, friendId: string | null = null): string {
  const key = 'placeId' in target ? `place=${target.placeId}` : `course=${target.courseId}`;
  return `/poll/plan?${key}${friendId ? `&with=${friendId}` : ''}`;
}

/** 투표와 약속 화면. friendId 는 먼저 골라 둘 친구의 연결 id */
export const pollRoute = (pollId: string, friendId: string | null = null): string => `/poll/${pollId}${friendId ? `?with=${friendId}` : ''}`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidParam = (v: unknown): string | null => (typeof v === 'string' && UUID_RE.test(v) ? v : null);

/** 바로 약속을 모르는 서버 */
export const planUnsupported = (f: PollsFailure): boolean =>
  f.error.code === 'CONFIG_MISSING' || f.error.code === 'NOT_DEPLOYED' || (f.error.code === 'BAD_REQUEST' && f.error.message.includes('알 수 없는 action'));

type Made = { ok: true; poll: OwnerPoll } | PollsFailure;
export type PlanMade =
  | { kind: 'made'; poll: OwnerPoll; /** 앞서 만든 약속의 날짜를 지금 고른 날짜로 바꾸지 못했다 */ dateFailed: boolean }
  | { kind: 'own'; pollId: string | null }
  | { kind: 'unsupported' }
  | { kind: 'declined' }
  | { kind: 'lost' | 'failed'; failure: PollsFailure };

/**
 * 약속을 만든다. 응답을 잃으면 같은 요청 id로 한 번 더 보낸다. 그사이 고친 장소가 있으면 한 번 더 묻는다.
 * 앞서 잃은 요청이 다른 날짜로 만든 약속이면 지금 고른 날짜로 바꾼다.
 */
export async function makePlan(deps: {
  when: { date: string | null; time: string | null };
  /** 날짜를 고르지 않으면 코스의 날짜를 따른다 */
  followsCourse: boolean;
  confirmed: readonly string[];
  plan: (confirmed: readonly string[]) => Promise<Made>;
  /** 공개를 확인받는다. null = 돌아갔다 */
  ask: () => Promise<readonly string[] | null>;
  setWhen: (pollId: string) => Promise<Made>;
}): Promise<PlanMade> {
  const call = async (ids: readonly string[]) => {
    const r = await deps.plan(ids);
    return !r.ok && isLost(r) ? deps.plan(ids) : r;
  };
  let r = await call(deps.confirmed);
  if (!r.ok && r.error.code === 'CONFIRM_REQUIRED') {
    const ids = await deps.ask();
    if (ids === null) return { kind: 'declined' };
    r = await call(ids);
  }
  if (!r.ok) {
    if (r.error.code === 'OWN_POLL') return { kind: 'own', pollId: r.error.pollId ?? null };
    if (planUnsupported(r)) return { kind: 'unsupported' };
    return { kind: isLost(r) ? 'lost' : 'failed', failure: r };
  }
  const { date, time } = deps.when;
  const poll = r.poll;
  const same = (date === null && deps.followsCourse) || ((poll.planDate ?? null) === date && (poll.planTime ?? null) === (date === null ? null : time));
  if (same) return { kind: 'made', poll, dateFailed: false };
  const fixed = await deps.setWhen(poll.id);
  return fixed.ok ? { kind: 'made', poll: fixed.poll, dateFailed: false } : { kind: 'made', poll, dateFailed: true };
}
