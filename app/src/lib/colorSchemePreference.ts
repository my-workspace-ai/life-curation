/**
 * 화면 모드 선호값 (설정 탭의 "시스템 설정 따름 / 라이트 / 다크").
 * 저장·적용(AsyncStorage, Appearance)은 theme/appearance.ts 가 하고, 여기는 읽기·검증·변환만 한다 (순수 함수).
 */

export type ColorSchemePreference = 'system' | 'light' | 'dark';

/** AsyncStorage 키 */
export const COLOR_SCHEME_PREFERENCE_KEY = 'settings.colorScheme';

export const DEFAULT_COLOR_SCHEME_PREFERENCE: ColorSchemePreference = 'system';

/** 설정 화면에 보이는 순서와 문구 */
export const COLOR_SCHEME_OPTIONS: readonly { value: ColorSchemePreference; label: string }[] = [
  { value: 'system', label: '시스템' },
  { value: 'light', label: '라이트' },
  { value: 'dark', label: '다크' },
];

export function isColorSchemePreference(value: unknown): value is ColorSchemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** 저장된 문자열을 선호값으로. 없거나 알 수 없는 값이면 시스템 설정 따름 */
export function parseColorSchemePreference(raw: unknown): ColorSchemePreference {
  if (typeof raw !== 'string') return DEFAULT_COLOR_SCHEME_PREFERENCE;
  const value = raw.trim().toLowerCase();
  return isColorSchemePreference(value) ? value : DEFAULT_COLOR_SCHEME_PREFERENCE;
}

/** react-native `Appearance.setColorScheme` 에 넘길 값. 시스템 따름은 앱 단위 지정을 지운다 */
export function toAppearanceOverride(pref: ColorSchemePreference): 'light' | 'dark' | 'unspecified' {
  return pref === 'system' ? 'unspecified' : pref;
}

/**
 * 실제로 그릴 모드. 사용자가 고른 값이 있으면 그 값, 시스템 따름이면 OS 값.
 * OS 값을 알 수 없으면(null 등) 라이트.
 */
export function resolveColorScheme(pref: ColorSchemePreference, system: string | null | undefined): 'light' | 'dark' {
  if (pref !== 'system') return pref;
  return system === 'dark' ? 'dark' : 'light';
}

export interface PreferenceStorage {
  getItem(key: string): Promise<string | null>;
}

/** 저장된 선호값을 읽는다. 읽다가 실패하면 시스템 설정 따름 */
export async function loadColorSchemePreference(storage: PreferenceStorage): Promise<ColorSchemePreference> {
  try {
    return parseColorSchemePreference(await storage.getItem(COLOR_SCHEME_PREFERENCE_KEY));
  } catch {
    return DEFAULT_COLOR_SCHEME_PREFERENCE;
  }
}
