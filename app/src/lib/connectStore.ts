import AsyncStorage from '@react-native-async-storage/async-storage';

import { createConnectOffers } from './connect';
import { sessionFollower } from './sessionState';
import { readStoredSession, supabase } from './supabase';

/** 이 기기의 연결 권유 */
export const connectOffers = createConnectOffers(AsyncStorage);

// 로그아웃하거나 다른 계정으로 로그인하면 앞 회원의 기록을 지운다
let currentUserId: string | null | undefined;
supabase?.auth.onAuthStateChange(sessionFollower(readStoredSession, (event, session) => {
  const userId = session?.user.id ?? null;
  if (event !== 'SIGNED_OUT' && userId === currentUserId) return;
  currentUserId = userId;
  void connectOffers.keepOnly(userId);
}));
