import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { createHasCarStore, type HasCar } from './carPreference';

/** 기기에 기억하는 "차로 다니는지" (lc.hasCar) */
export const hasCarStore = createHasCarStore(AsyncStorage);

/** 기억한 값. undefined = 읽는 중 */
export function useHasCar(): HasCar | undefined {
  const [value, setValue] = useState<HasCar | undefined>(hasCarStore.peek());
  useEffect(() => {
    let live = true;
    const off = hasCarStore.subscribe((v) => setValue(v));
    void hasCarStore.load().then((v) => {
      if (live) setValue(v);
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return value;
}
