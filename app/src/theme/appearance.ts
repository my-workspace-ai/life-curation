/**
 * 화면 모드 선호값 저장·적용.
 * - 선호값(system | light | dark)은 AsyncStorage 에 둔다.
 * - 적용은 `Appearance.setColorScheme` 으로 한다. 그러면 useColorScheme 과 네이티브 UI(상태 바, Alert, 탭 바, 키보드)가 함께 바뀐다.
 * - 앱 시작 때(이 모듈을 처음 불러올 때) 저장값을 읽어 적용한다. 루트 레이아웃은 읽기가 끝날 때까지(최대 LOAD_TIMEOUT_MS)
 *   그리지 않아 첫 화면이 다른 모드로 잠깐 보이는 것을 줄인다. 읽기에 실패하면 시스템 설정을 따른다.
 */
import { useSyncExternalStore } from 'react';
import { Appearance } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  COLOR_SCHEME_PREFERENCE_KEY,
  DEFAULT_COLOR_SCHEME_PREFERENCE,
  loadColorSchemePreference,
  toAppearanceOverride,
  type ColorSchemePreference,
} from '@/lib/colorSchemePreference';

/** 저장값 읽기가 늦어도 이 시간이 지나면 시스템 설정으로 먼저 그린다 (ms) */
const LOAD_TIMEOUT_MS = 500;

type State = { pref: ColorSchemePreference; ready: boolean };

let state: State = { pref: DEFAULT_COLOR_SCHEME_PREFERENCE, ready: false };
const listeners = new Set<() => void>();

function setState(next: State) {
  if (next.pref === state.pref && next.ready === state.ready) return;
  state = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function apply(pref: ColorSchemePreference) {
  try {
    Appearance.setColorScheme(toAppearanceOverride(pref));
  } catch (e) {
    console.log(`[appearance] apply failed: ${String(e)}`);
  }
}

let started = false;
let userChanged = false;

/** 저장값을 읽어 적용한다. 여러 번 불러도 한 번만 읽는다 */
export function initColorSchemePreference(): void {
  if (started) return;
  started = true;
  const timer = setTimeout(() => setState({ ...state, ready: true }), LOAD_TIMEOUT_MS);
  void loadColorSchemePreference(AsyncStorage).then((pref) => {
    clearTimeout(timer);
    // 읽는 사이 사용자가 이미 바꿨으면 그 값을 둔다
    if (userChanged) {
      setState({ ...state, ready: true });
      return;
    }
    if (pref !== 'system') apply(pref);
    setState({ pref, ready: true });
  });
}

/** 선호값을 바꾸고 바로 적용한 뒤 저장한다 (저장 실패는 로그만, 이번 실행에는 적용됨) */
export async function setColorSchemePreference(pref: ColorSchemePreference): Promise<void> {
  userChanged = true;
  apply(pref);
  setState({ pref, ready: true });
  try {
    await AsyncStorage.setItem(COLOR_SCHEME_PREFERENCE_KEY, pref);
  } catch (e) {
    console.log(`[appearance] save failed: ${String(e)}`);
  }
}

/** 현재 화면 모드 선호값 */
export function useColorSchemePreference(): ColorSchemePreference {
  return useSyncExternalStore(subscribe, () => state.pref);
}

/** 저장값 읽기가 끝났는지 (또는 시간이 다 됐는지) */
export function useColorSchemePreferenceReady(): boolean {
  return useSyncExternalStore(subscribe, () => state.ready);
}

initColorSchemePreference();
