/** 약속 조회가 실패했을 때 화면에 사용할 마지막 결과 (AsyncStorage). 회원이 다르면 읽지 않고 로그아웃하면 지운다 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'lifecuration.drawer.holds.v1';

/** 저장한 결과가 없거나 다른 회원이면 null */
export async function readHoldRows(userId: string): Promise<unknown[] | null> {
  try {
    const v = JSON.parse((await AsyncStorage.getItem(KEY)) ?? 'null') as { userId?: unknown; rows?: unknown } | null;
    return v && v.userId === userId && Array.isArray(v.rows) ? v.rows : null;
  } catch {
    return null;
  }
}

export async function writeHoldRows(userId: string, rows: unknown): Promise<void> {
  if (Array.isArray(rows)) await AsyncStorage.setItem(KEY, JSON.stringify({ userId, rows }));
}

export async function clearHoldRows(): Promise<void> {
  await AsyncStorage.removeItem(KEY);
}
