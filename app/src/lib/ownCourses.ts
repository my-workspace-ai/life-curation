/**
 * 내 약속에서 저장한 코스의 기억 (투표 id → 코스 id). 짝을 기록하지 않는 서버용이다(OwnerPoll.linked_course_id 가 없는 서버).
 * 짝을 기록하지 않는 서버는 링크에 붙인 코스만 알려 주므로(OwnerPoll.course_id)
 * 저장만 하고 아직 보내지 않은 코스는 이 기기가 기억한다. 저장은 ownCoursesStore.ts.
 */
const MAX = 60;
const made = new Map<string, string>();

export const ownCourseId = (pollId: string): string | null => made.get(pollId) ?? null;
/** 이 코스를 저장한 투표 */
export const pollIdOfOwnCourse = (courseId: string): string | null => [...made].find(([, c]) => c === courseId)?.[0] ?? null;

/** 코스 하나는 약속 하나의 것이다. 다른 약속이 기억하던 짝은 지운다 */
export function setOwnCourse(pollId: string, courseId: string): void {
  for (const [p, c] of made) if (c === courseId) made.delete(p);
  made.delete(pollId);
  made.set(pollId, courseId);
  for (const p of [...made.keys()].slice(0, Math.max(0, made.size - MAX))) made.delete(p);
}

export const clearOwnCourses = (): void => made.clear();

export const writeOwnCourses = (): string => JSON.stringify([...made]);

/** 기기에 저장한 값. 먼저 기억한 짝은 덮어쓰지 않는다 */
export function readOwnCourses(raw: string | null): void {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    for (const x of Array.isArray(v) ? v : []) {
      if (Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string' && !made.has(x[0]) && pollIdOfOwnCourse(x[1]) === null) made.set(x[0], x[1]);
    }
  } catch {
    // 읽을 수 없으면 기억이 없는 것과 같다
  }
}
