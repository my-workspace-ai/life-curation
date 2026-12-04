import { dateDayNumber } from './localDay';
import type { PollCourse } from './courseSaver';
import { findPollCourse, setCourseDate } from './pollCourseApi';
import { authDeps } from './auth';
import { planDateOf, pollOfCourse, pollsClient, usedByOther, withPollsAuth, type OwnerPoll } from './polls';

/** 취소한 약속에서 만든 내 코스의 날짜를 비운다. before 는 취소하기 전의 약속. 다른 약속에도 붙인 코스는 그대로 둔다. 비우지 못했으면 false */
export async function clearPlanDates(before: OwnerPoll): Promise<boolean> {
  const decided = before.options.find((o) => o.position === before.decided);
  if (!decided) return true;
  const [linked, unsent] = await Promise.all([findPollCourse(before, decided), findPollCourse(before, decided, true)]).catch(() => [undefined, undefined]);
  if (linked === undefined || unsent === undefined) return false;
  const courses = [linked, unsent].filter((c, i, all): c is PollCourse => c !== null && all.findIndex((x) => x?.id === c.id) === i)
    .filter((c) => !c.fixed && dateDayNumber(c.date) !== null && (c.id === before.courseId || c.date === planDateOf(before)));
  if (courses.length === 0) return true;
  const mine = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
  if (!mine.ok) return false;
  const results = await Promise.all(courses.filter((c) => !pollOfCourse(mine.polls, c.id) && !usedByOther(c.id, before.id, mine.polls)).map((c) => setCourseDate(c.id, null)));
  return results.every((r) => r === null);
}
