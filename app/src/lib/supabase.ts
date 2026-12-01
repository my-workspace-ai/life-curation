/**
 * Supabase 클라이언트 (로그인·My Page 전용). analyze 호출은 analyzeClient.ts 가 fetch 로 직접 한다.
 * EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY 가 없으면 null → 로그인 기능만 꺼진다.
 *
 * URL 폴리필(react-native-url-polyfill)은 넣지 않는다: Expo SDK 50+ 는 expo 패키지의 winter 런타임이
 * 표준 URL·URLSearchParams 를 전역에 설치한다 (node_modules/expo/src/winter/runtime.native.ts).
 */
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, processLock, type SupabaseClient } from '@supabase/supabase-js';

// EXPO_PUBLIC_* 는 빌드 시 인라인되므로 process.env.X 형태로 직접 접근해야 한다.
export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? null;
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? null;

export const supabase: SupabaseClient | null =
  SUPABASE_URL && SUPABASE_ANON_KEY
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          storage: AsyncStorage,
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: false,
          flowType: 'pkce',
          lock: processLock,
        },
      })
    : null;

export const authAvailable = supabase !== null;

// 앱이 포그라운드일 때만 토큰을 자동 갱신한다 (백그라운드에서는 타이머가 멈춰 갱신이 꼬일 수 있음)
if (supabase && Platform.OS !== 'web') {
  const client = supabase;
  if (AppState.currentState === 'active') client.auth.startAutoRefresh();
  AppState.addEventListener('change', (state) => {
    if (state === 'active') client.auth.startAutoRefresh();
    else client.auth.stopAutoRefresh();
  });
}
