import { useCallback } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';

import { supabase } from './supabase';

/**
 * 화면에 들어올 때와 앱이 앞으로 돌아올 때 load 를 부른다.
 * 오프라인에서 갱신하지 못한 토큰을 갱신했을 때도 부른다.
 * 친구가 끊거나 숨긴 곳이 다시 열린 화면에 남지 않게 한다. leave 는 화면을 떠날 때 부른다.
 */
export function useForegroundFocus(load: () => void, leave: () => void): void {
  useFocusEffect(
    useCallback(() => {
      load();
      const sub = AppState.addEventListener('change', (s) => {
        if (s === 'active') load();
      });
      // 콜백 안에서 세션을 읽으면 auth 잠금을 기다리므로 끝난 뒤에 부른다
      let timer: ReturnType<typeof setTimeout> | null = null;
      const auth = supabase?.auth.onAuthStateChange((event) => {
        if (event === 'TOKEN_REFRESHED') timer = setTimeout(load, 0);
      });
      return () => {
        sub.remove();
        auth?.data.subscription.unsubscribe();
        if (timer) clearTimeout(timer);
        leave();
      };
    }, [load, leave]),
  );
}
