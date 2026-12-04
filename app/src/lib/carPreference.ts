/**
 * 차로 다니는지 (기기에 기억). 코스 만들기에서 한 번 묻고, 기본 이동수단과 투표 코스 초안의 이동수단을 정한다.
 * 순수 로직 + 저장소 주입 (Node 테스트용). AsyncStorage 연결은 carPreferenceStore.ts.
 * 흐름: docs/product/connected-flow.md "차로 다니는 코스와 주차장".
 */
import type { Transport } from './course.ts';

/** AsyncStorage 키. 값은 "true" | "false", 없으면 아직 묻지 않음 */
export const HAS_CAR_KEY = 'lc.hasCar';

/** true = 차로 다님, false = 차 없이 다님, null = 아직 모름 */
export type HasCar = boolean | null;

export function parseHasCar(raw: unknown): HasCar {
  return raw === 'true' ? true : raw === 'false' ? false : null;
}

/** 차가 있으면 자동차, 없거나 모르면 걷기 */
export const defaultTransport = (hasCar: HasCar): Transport => (hasCar === true ? 'car' : 'walk');

/** 칩으로 고른 이동수단 → 기억할 값. 자동차만 true */
export const hasCarOfTransport = (t: Transport): boolean => t === 'car';

/** 처음 보여 줄 이동수단. 이어서 보는 초안이 있으면 그 값을 따른다 */
export const initialTransport = (kept: Transport | undefined, hasCar: HasCar): Transport => kept ?? defaultTransport(hasCar);

/** "차로 다니세요?"를 물을지. 아직 답이 없고 이어서 보는 초안이 없을 때만 묻는다 */
export const shouldAskHasCar = (hasCar: HasCar, resumed: boolean): boolean => hasCar === null && !resumed;

export interface HasCarStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** 기억한 값을 읽고 쓴다. 저장소가 실패해도 던지지 않고, 앱이 켜져 있는 동안은 마지막 답을 따른다 */
export function createHasCarStore(storage: HasCarStorage) {
  /** undefined = 아직 읽지 않음 */
  let value: HasCar | undefined;
  let loading: Promise<HasCar> | null = null;
  const listeners = new Set<(v: HasCar) => void>();

  return {
    peek(): HasCar | undefined {
      return value;
    },
    load(): Promise<HasCar> {
      if (value !== undefined) return Promise.resolve(value);
      loading ??= storage
        .getItem(HAS_CAR_KEY)
        .then(parseHasCar, () => null)
        .then((read) => {
          // 읽는 동안 답했으면 그 답을 따른다
          if (value === undefined) value = read;
          return value;
        });
      return loading;
    },
    async set(next: boolean): Promise<void> {
      if (value === next) return;
      value = next;
      for (const fn of listeners) fn(next);
      try {
        await storage.setItem(HAS_CAR_KEY, next ? 'true' : 'false');
      } catch {
        console.log('[car] save failed');
      }
    },
    subscribe(fn: (v: HasCar) => void): () => void {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}

export type HasCarStore = ReturnType<typeof createHasCarStore>;
