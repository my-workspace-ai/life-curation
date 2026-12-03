/** 이미 가져온 공개 코스 → 내 코스 id (순수 함수). 서버에 원본이 없어 이 기기에만 기억한다 */
export const COPIED_COURSES_KEY = 'lifecuration.course.copied.v1';
const MAX = 100;

type Copied = { userId: string; list: Array<[source: string, mine: string]> };

function parse(raw: string | null): Copied | null {
  try {
    const v = JSON.parse(raw ?? 'null') as { userId?: unknown; list?: unknown } | null;
    if (!v || typeof v.userId !== 'string' || !Array.isArray(v.list)) return null;
    const list = v.list.filter((x): x is [string, string] => Array.isArray(x) && x.length === 2 && x.every((s) => typeof s === 'string'));
    return { userId: v.userId, list };
  } catch {
    return null;
  }
}

/** 이 회원이 가져온 코스. 다른 회원의 기록은 보지 않는다 */
export function copiedCourses(raw: string | null, userId: string): Map<string, string> {
  const v = parse(raw);
  return new Map(v && v.userId === userId ? v.list : []);
}

export function withCopied(raw: string | null, userId: string, source: string, mine: string): string {
  const list = [...copiedCourses(raw, userId)].filter(([s]) => s !== source);
  return JSON.stringify({ userId, list: [...list, [source, mine]].slice(-MAX) });
}
