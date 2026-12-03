import { useCallback, useEffect, useRef } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';

import { WATCH_MAX, WATCH_MS, type FriendState } from './friends';
import { friendsApi } from './friendsApi';

/**
 * 연결을 기다리는 화면을 보고 있는 동안 친구 상태를 다시 묻는다 (5초마다, 5분까지).
 * 앱이 뒤로 가면 쉬고, 다시 보면 처음부터 센다. 읽지 못한 것은 알리지 않고 다음에 다시 묻는다.
 * turn: 화면의 요청 번호. 묻는 동안 바뀌었으면 늦은 결과라 버린다 (끊거나 거절한 사람이 다시 나타나지 않게).
 */
export function useFriendWatch(active: boolean, turn: { readonly current: number }, onState: (next: FriendState) => void): void {
  const latest = useRef(onState);
  useEffect(() => {
    latest.current = onState;
  });
  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      let alive = true;
      let left = WATCH_MAX;
      let timer: ReturnType<typeof setTimeout> | undefined;
      /** 다시 시작하면 앞 반복을 멈춘다 */
      let run = 0;
      const tick = async (mine: number) => {
        if (AppState.currentState === 'active') {
          left -= 1;
          const asked = turn.current;
          const r = await friendsApi.state();
          if (!alive || mine !== run) return;
          if (r.ok && asked === turn.current) latest.current(r.value);
        }
        if (left > 0) timer = setTimeout(() => void tick(mine), WATCH_MS);
      };
      const restart = () => {
        clearTimeout(timer);
        left = WATCH_MAX;
        const mine = ++run;
        timer = setTimeout(() => void tick(mine), WATCH_MS);
      };
      restart();
      const sub = AppState.addEventListener('change', (s) => {
        if (s === 'active') restart();
        else clearTimeout(timer);
      });
      return () => {
        alive = false;
        clearTimeout(timer);
        sub.remove();
      };
    }, [active, turn]),
  );
}
