/** 서랍 화면의 기기 기록 (AsyncStorage): 첫 안내를 닫았는지, 내려간 곳을 마지막으로 본 날. 회원별로 둔다 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const introKey = (userId: string) => `lifecuration.drawer.introDismissed.v1.${userId}`;
const seenKey = (userId: string) => `lifecuration.drawer.lastSeen.v1.${userId}`;

async function read(key: string): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

async function write(key: string, value: string): Promise<void> {
  await AsyncStorage.setItem(key, value).catch((e) => console.log(`[drawer] storage error=${String(e)}`));
}

export const readIntroDismissed = async (userId: string): Promise<boolean> => (await read(introKey(userId))) === '1';
export const dismissIntro = (userId: string): Promise<void> => write(introKey(userId), '1');
/** 'YYYY-MM-DD' (한국 날짜) */
export const readLastSeen = (userId: string): Promise<string | null> => read(seenKey(userId));
export const writeLastSeen = (userId: string, date: string): Promise<void> => write(seenKey(userId), date);
