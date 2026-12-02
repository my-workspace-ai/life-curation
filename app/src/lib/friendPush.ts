/**
 * 저녁 겹침 알림의 기기 등록 (iOS). 상태와 순서는 friendPushCore.ts, 서버는 friend_register_push.
 * - 알림 권한은 설정 스위치를 켤 때만 묻는다
 * - addPushTokenListener 사용 금지. 토큰을 요청할 때마다 이벤트가 와서 등록이 끝없이 반복된다.
 *   바뀐 토큰은 하루 한 번의 새로 고침으로 등록한다
 */
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { uuid } from 'expo';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import { onBeforeSignOut } from './auth';
import { createFriendPush, type PushFailure } from './friendPushCore';
import { friendsApi } from './friendsApi';
import { enableShareNotifications, readNotificationPermission } from './notifications';
import { supabase } from './supabase';

const STATE_KEY = 'lc.friendPush';
const INSTALL_KEY = 'lc.friendPush.installed';
const OFF_KEY = 'lc.friendPush.off';
const KEYCHAIN: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const enabled = () => Platform.OS === 'ios' && supabase !== null;
/** getExpoPushTokenAsync가 켜는 자동 등록을 끈다. 켜 두면 로그아웃한 뒤 앱을 다시 열 때 원격 알림이 다시 등록된다 */
const stopAuto = () => Notifications.setAutoServerRegistrationEnabledAsync(false);

const push = createFriendPush({
  load: () => SecureStore.getItemAsync(STATE_KEY, KEYCHAIN),
  save: (raw) => SecureStore.setItemAsync(STATE_KEY, raw, KEYCHAIN),
  // 무작위 uuid 두 개 (16진수 64자)
  newKey: () => (uuid.v4() + uuid.v4()).replaceAll('-', '').toLowerCase(),
  userId: async () => {
    if (!supabase) return null;
    const { data, error } = await supabase.auth.getSession();
    // 오프라인에서 토큰을 갱신하지 못한 것을 로그아웃으로 보지 않는다
    return data.session?.user.id ?? (error ? undefined : null);
  },
  allowed: async () => (await readNotificationPermission()) === 'granted',
  getToken: async () => {
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
    try {
      return (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : {})).data;
    } finally {
      await stopAuto().catch(() => undefined);
    }
  },
  isOffline: (e) => (e as { code?: string } | null)?.code === 'ERR_NOTIFICATIONS_NETWORK_ERROR',
  stopRemote: async () => {
    await stopAuto().catch(() => undefined);
    await Notifications.unregisterForNotificationsAsync();
  },
  installed: async () => (await AsyncStorage.getItem(INSTALL_KEY)) !== null,
  markInstalled: () => AsyncStorage.setItem(INSTALL_KEY, '1'),
  loadOff: () => AsyncStorage.getItem(OFF_KEY),
  saveOff: (raw) => (raw === null ? AsyncStorage.removeItem(OFF_KEY) : AsyncStorage.setItem(OFF_KEY, raw)),
  register: friendsApi.registerPush,
  registered: friendsApi.pushRegistered,
  release: friendsApi.unregisterPush,
  now: Date.now,
});

/** 토큰이나 키는 로그에 적지 않는다 */
async function quiet<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  if (!enabled()) return fallback;
  try {
    return await work();
  } catch (e) {
    console.log(`[friend-push] error=${(e as { code?: string })?.code ?? 'unknown'}`);
    return fallback;
  }
}

export const isFriendPushOn = () => quiet(push.isOn, false);
export const verifyFriendPush = () => quiet(push.verify, false);
export const isFriendPushWanted = () => quiet(push.isWanted, false);
export const friendPushFailure = (): PushFailure | null => push.lastFailure();

/** 설정에서 켜고 끈다. 켤 때만 알림 권한을 묻거나(아직 묻지 않았을 때) 설정 앱을 연다(거부했을 때) */
export async function setFriendPush(on: boolean): Promise<boolean> {
  if (!on) {
    await quiet(push.turnOff, undefined);
    return isFriendPushOn();
  }
  if ((await enableShareNotifications()) !== 'granted') return false;
  return quiet(push.turnOn, false);
}

/** 앱 시작·복귀 때 남은 해제와 하루 한 번의 새로 고침, 로그아웃·계정 전환이면 해제 */
export function useFriendPushHousekeeping() {
  useEffect(() => {
    if (!enabled() || !supabase) return;
    const housekeep = () => void quiet(push.housekeep, undefined);
    housekeep();
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') housekeep();
    });
    // 콜백 안에서 auth 를 다시 부르면 잠금을 기다리므로 다음 차례로 미룬다
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN') setTimeout(housekeep, 0);
    });
    return () => {
      app.remove();
      data.subscription.unsubscribe();
    };
  }, []);
}

onBeforeSignOut(() => quiet(push.beforeSignOut, undefined));
