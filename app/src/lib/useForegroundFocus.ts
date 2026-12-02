import { useCallback } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';

/**
 * 화면에 들어올 때와 앱이 앞으로 돌아올 때 load 를 부른다.
 * 친구가 끊거나 숨긴 곳이 다시 열린 화면에 남지 않게 한다. leave 는 화면을 떠날 때 부른다.
 */
export function useForegroundFocus(load: () => void, leave: () => void): void {
  useFocusEffect(
    useCallback(() => {
      load();
      const sub = AppState.addEventListener('change', (s) => {
        if (s === 'active') load();
      });
      return () => {
        sub.remove();
        leave();
      };
    }, [load, leave]),
  );
}
