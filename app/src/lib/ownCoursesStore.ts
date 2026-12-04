import AsyncStorage from '@react-native-async-storage/async-storage';

import { clearOwnCourses, ownCourseId, pollIdOfOwnCourse, readOwnCourses, setOwnCourse, writeOwnCourses } from './ownCourses';
import { sessionFollower } from './sessionState';
import { readStoredSession, supabase } from './supabase';

const KEY = 'ownCourses.v1';
let ready: Promise<void> | null = null;

/** 기억한 짝을 읽는다. 읽지 못하면 기억이 없는 것으로 본다 */
export const ownCoursesReady = (): Promise<void> => (ready ??= AsyncStorage.getItem(KEY).then(readOwnCourses).catch(() => undefined));

/** 이 약속에서 저장한 코스를 기억한다 */
export async function rememberOwnCourse(pollId: string, courseId: string): Promise<void> {
  await ownCoursesReady();
  setOwnCourse(pollId, courseId);
  await AsyncStorage.setItem(KEY, writeOwnCourses()).catch(() => console.log('[course] own course not kept'));
}

/** 붙인 코스를 함께 기억해, 짝을 기록하지 않는 서버가 코스를 뗀 뒤에도 이 약속의 코스로 본다 */
export async function learnOwnCourses(polls: ReadonlyArray<{ id: string; courseId?: string | null; linkedCourseId?: string | null }>): Promise<void> {
  await ownCoursesReady();
  for (const p of polls) if (p.linkedCourseId === undefined && p.courseId && ownCourseId(p.id) === null && pollIdOfOwnCourse(p.courseId) === null) await rememberOwnCourse(p.id, p.courseId);
}

/** 읽던 중이면 끝난 뒤에 지운다 */
function forgetOwnCourses(): void {
  ready = ownCoursesReady().then(async () => {
    clearOwnCourses();
    await AsyncStorage.removeItem(KEY).catch(() => console.log('[course] own courses not cleared'));
  });
}

// 로그아웃, 앱을 열었을 때 세션이 끝나 있는 경우, 다른 계정으로 로그인한 경우
let currentUserId: string | null | undefined;
supabase?.auth.onAuthStateChange(sessionFollower(readStoredSession, (event, session) => {
  const userId = session?.user.id ?? null;
  if (event !== 'SIGNED_OUT' && userId === currentUserId) return;
  const switched = currentUserId !== undefined;
  currentUserId = userId;
  if (userId === null || switched) forgetOwnCourses();
}));
