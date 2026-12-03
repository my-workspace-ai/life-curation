import type { CourseRpcErrorKind } from './course.ts';

/** 투표에서 만든 코스 */
export interface PollCourse {
  id: string;
  date: string | null;
  /** 장소 이름(순서대로) */
  places?: string[];
  /** 시작했거나 다녀온 코스라 날짜를 바꿀 수 없다 */
  fixed?: boolean;
}

export interface CourseJob {
  /** 이미 만든 코스. null = 없음, undefined = 확인하지 못함 */
  find: () => Promise<PollCourse | null | undefined>;
  /** 'retry' 는 저장됐는지 알 수 없는 실패 */
  save: () => Promise<{ id: string } | { error: CourseRpcErrorKind }>;
  /** 누른 회원이 그대로인지 */
  same: () => Promise<boolean>;
  date: string | null;
  places?: string[];
}

export type CourseSaved = { kind: 'saved'; course: PollCourse } | { kind: 'failed'; error: CourseRpcErrorKind } | { kind: 'unsure' } | { kind: 'stale' };

/** 응답을 잃은 저장이 서버에서 끝났다고 볼 시간. DB 제한(8초)보다 조금 길다 */
export const SETTLE_MS = 10_000;

/**
 * 투표의 코스 저장. 화면을 나갔다 와도 진행 중인 요청을 함께 기다리고, 저장하기 전에는 항상 서버에서 먼저 찾는다.
 * 응답을 잃은 저장은 서버에서 끝났을 시간이 지난 뒤에도 없을 때만 다시 저장한다. key 에는 회원 id 를 넣는다.
 */
export function createCourseSaver(now: () => number = Date.now) {
  const running = new Map<string, Promise<CourseSaved>>();
  const lost = new Map<string, number>();

  /** 서버에서 찾은 결과로 저장할 수 있는지. 아직 처리 중일 수 있으면 undefined */
  const checked = (key: string, found: PollCourse | null | undefined): PollCourse | null | undefined => {
    if (found === undefined) return undefined;
    const at = lost.get(key);
    if (found === null && at !== undefined && now() - at < SETTLE_MS) return undefined;
    lost.delete(key);
    return found;
  };
  const look = async (key: string, job: CourseJob) => checked(key, await job.find().catch(() => undefined));

  const work = async (key: string, job: CourseJob): Promise<CourseSaved> => {
    const found = await look(key, job);
    if (!(await job.same())) return { kind: 'stale' };
    if (found === undefined) return { kind: 'unsure' };
    if (found) return { kind: 'saved', course: found };
    const r = await job.save().catch(() => ({ error: 'retry' as const }));
    let course: PollCourse | null | undefined;
    if ('id' in r) {
      course = { id: r.id, date: job.date, ...(job.places ? { places: job.places } : {}) };
    } else {
      if (r.error !== 'retry') return { kind: 'failed', error: r.error };
      lost.set(key, now());
      course = await look(key, job);
    }
    if (!(await job.same())) return { kind: 'stale' };
    return course ? { kind: 'saved', course } : { kind: 'unsure' };
  };

  return {
    checked,
    pending: (key: string): Promise<CourseSaved> | null => running.get(key) ?? null,
    run(key: string, job: CourseJob): Promise<CourseSaved> {
      const already = running.get(key);
      if (already) return already;
      const p = work(key, job).catch((): CourseSaved => ({ kind: 'unsure' })).finally(() => running.delete(key));
      running.set(key, p);
      return p;
    },
  };
}

export const courseSaver = createCourseSaver();
