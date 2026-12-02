/**
 * 저녁 겹침 알림의 푸시 토큰 등록·해제 (iOS). 판단은 friendAlerts.ts, 서버는 friend_register_push.
 * - 권한은 여기서 묻지 않는다. 이미 허용했을 때만 등록하고, 설정에서 켤 때만 기존 권한 흐름(enableShareNotifications)을 쓴다
 * - 기기 키는 서버가 처음 등록할 때 만들어 준 값으로 키체인에 둔다. 토큰만으로는 다른 회원이 옮길 수 없다
 * - 로그아웃 전에 서버에서 지우고, 지우지 못하면 이 기기의 원격 알림 등록을 푼다 (Expo 가 DeviceNotRegistered 로 정리한다)
 */
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import { onBeforeSignOut } from './auth';
import { EMPTY_PUSH_RECORD, hasStalePush, parsePushRecord, shouldRefreshPush, type PushRecord } from './friendAlerts';
import { friendsApi } from './friendsApi';
import { enableShareNotifications, readNotificationPermission } from './notifications';
import { supabase } from './supabase';

const RECORD_KEY = 'lc.friendPush';
const DEVICE_KEY = 'lc.friendPushDevice';
const KEYCHAIN: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const enabled = () => Platform.OS === 'ios' && supabase !== null;

async function read(): Promise<PushRecord> {
  return parsePushRecord(await AsyncStorage.getItem(RECORD_KEY).catch(() => null));
}

const write = (r: PushRecord) => AsyncStorage.setItem(RECORD_KEY, JSON.stringify(r)).catch(() => undefined);

async function currentUserId(): Promise<string | null> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.user.id ?? null;
}

/** 등록과 해제가 엇갈리지 않게 한 줄로 실행한다 */
let chain: Promise<unknown> = Promise.resolve();
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);
  chain = next.catch(() => undefined);
  return next;
}

/** 이미 알림을 허용했고 끄지 않았으면 이 기기를 등록한다. 서버나 빌드가 준비되지 않았으면 조용히 false */
export function registerFriendPush(): Promise<boolean> {
  return inOrder(async () => {
    if (!enabled()) return false;
    try {
      const record = await read();
      const userId = await currentUserId();
      if (!userId || record.off || (await readNotificationPermission()) !== 'granted') return false;
      const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
      const token = (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : {})).data;
      const r = await friendsApi.registerPush(token, await SecureStore.getItemAsync(DEVICE_KEY, KEYCHAIN));
      if (!r.ok) return false;
      // 기다리는 동안 계정이 바뀌었으면 남기지 않는다
      if ((await currentUserId()) !== userId) return false;
      await SecureStore.setItemAsync(DEVICE_KEY, r.value, KEYCHAIN);
      await write({ userId, token, at: Date.now(), off: false });
      return true;
    } catch (e) {
      // 토큰이나 키는 로그에 적지 않는다
      console.log(`[friend-push] register error=${(e as { code?: string })?.code ?? 'unknown'}`);
      return false;
    }
  });
}

/** 서버에서 이 기기를 지운다. 지우지 못하면 이 기기의 원격 알림 등록을 푼다 */
function unregister(off: boolean): Promise<void> {
  return inOrder(async () => {
    if (!enabled()) return;
    const record = await read();
    if (record.userId !== null) {
      const key = await SecureStore.getItemAsync(DEVICE_KEY, KEYCHAIN).catch(() => null);
      const r = key && (await currentUserId()) === record.userId ? await friendsApi.unregisterPush(key) : null;
      if (!r?.ok) await Notifications.unregisterForNotificationsAsync().catch(() => undefined);
    }
    await write({ ...EMPTY_PUSH_RECORD, off });
  });
}

export async function isFriendPushOn(): Promise<boolean> {
  if (!enabled()) return false;
  const [record, userId, permission] = await Promise.all([read(), currentUserId(), readNotificationPermission()]);
  return permission === 'granted' && !record.off && record.userId !== null && record.userId === userId;
}

/** 설정에서 켜고 끈다. 켤 때만 알림 권한을 묻거나(아직 묻지 않았을 때) 설정 앱을 연다(거부했을 때) */
export async function setFriendPush(on: boolean): Promise<boolean> {
  if (!on) {
    await unregister(true);
    return false;
  }
  if ((await enableShareNotifications()) !== 'granted') return false;
  await inOrder(async () => write({ ...(await read()), off: false }));
  return registerFriendPush();
}

async function housekeep(): Promise<void> {
  const [record, userId] = await Promise.all([read(), currentUserId()]);
  if (hasStalePush(record, userId)) await unregister(record.off);
  else if (shouldRefreshPush(record, userId, Date.now())) await registerFriendPush();
}

/** 앱 시작·복귀 때 등록을 새로 고치고, 로그아웃·계정 전환이면 해제한다 */
export function useFriendPushHousekeeping() {
  useEffect(() => {
    if (!enabled() || !supabase) return;
    void housekeep().catch(() => undefined);
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') void housekeep().catch(() => undefined);
    });
    // 콜백 안에서 auth 를 다시 부르면 잠금을 기다리므로 다음 차례로 미룬다
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN') setTimeout(() => void housekeep().catch(() => undefined), 0);
    });
    const token = Notifications.addPushTokenListener(() => {
      void read().then((r) => (r.userId && !r.off ? registerFriendPush() : false));
    });
    return () => {
      app.remove();
      data.subscription.unsubscribe();
      token.remove();
    };
  }, []);
}

// 세션이 유효할 때 서버에서 지운다 (auth.signOut 이 부른다)
onBeforeSignOut(async () => {
  const record = await read();
  if (record.userId) await unregister(record.off);
});
