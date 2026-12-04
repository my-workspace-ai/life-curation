/**
 * 장소 삭제나 수정으로 끝난 약속의 내 코스 찾기 — 순수 함수 (Node 테스트용). 저장은 planReminderSync.ts.
 * 서버는 끝난 투표를 지우거나 코스를 떼고 내 코스의 날짜는 남긴다. 코스만 보면 혼자 정한 날짜와 구분할 수 없어
 * 앞에서 본 약속과 코스의 짝을 기기에 기억했다가 약속이 사라지면 그 코스의 날짜를 비운다.
 */
import { dateDayNumber, localDayNumber } from './localDay.ts';
import { KST_OFFSET_MINUTES } from './placeDeadline.ts';
import type { PlanCourse } from './planReminder.ts';
import { isCancelled, planDateOf, type OwnerPoll } from './polls.ts';

export interface PlanLink {
  pollId: string;
  courseId: string;
  date: string;
}

type LinkPoll = Pick<OwnerPoll, 'id' | 'courseId' | 'decided' | 'hidden' | 'planTime' | 'planDate' | 'date' | 'cancelledAt'>;

/** 기억할 짝: 정해서 보이는 날짜가 있는 약속. 신고로 숨긴 것과 취소를 모르는 서버의 것은 넣지 않는다 */
export function planLinks(polls: readonly LinkPoll[]): PlanLink[] {
  return polls.flatMap((p) => {
    const date = planDateOf(p);
    return p.courseId && p.decided !== null && !p.hidden && !isCancelled(p) && p.planTime !== undefined && date ? [{ pollId: p.id, courseId: p.courseId, date }] : [];
  });
}

export function parseLinks(raw: string | null): PlanLink[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return (Array.isArray(v) ? v : []).flatMap((x: Partial<PlanLink> | null) => (x && typeof x.pollId === 'string' && typeof x.courseId === 'string' && typeof x.date === 'string' ? [{ pollId: x.pollId, courseId: x.courseId, date: x.date }] : []));
  } catch {
    return [];
  }
}

/** 약속이 끝나 날짜를 비울 코스. 투표가 남아 있어도 정한 곳이 비었으면 끝난 것이다. 공유만 멈췄거나, 다른 약속에 붙였거나, 날짜를 따로 바꿨거나, 시작했거나, 지난 코스는 그대로 둔다 */
export function endedCourses(before: readonly PlanLink[], polls: readonly LinkPoll[], courses: readonly PlanCourse[], now: Date): string[] {
  const today = localDayNumber(now, KST_OFFSET_MINUTES);
  return [...new Set(before.flatMap((l) => {
    const poll = polls.find((p) => p.id === l.pollId);
    const over = poll === undefined || isCancelled(poll) || (poll.decided === null && !poll.hidden && !poll.courseId);
    if (!over || polls.some((p) => p.courseId === l.courseId)) return [];
    const course = courses.find((c) => c.id === l.courseId);
    return course && course.status === 'planned' && course.date === l.date && (dateDayNumber(l.date) ?? -1) >= today ? [l.courseId] : [];
  }))];
}
