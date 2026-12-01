import { useMemo } from 'react';
import { useColorScheme } from 'react-native';

import { resolveColorScheme } from '@/lib/colorSchemePreference';

import { useColorSchemePreference } from './appearance';
import { getColors, type ColorScheme, type Colors } from './tokens';

export interface Theme {
  scheme: ColorScheme;
  colors: Colors;
}

/**
 * 현재 화면 모드에 맞는 색 세트.
 * 설정 탭에서 라이트·다크를 고르면 그 값, "시스템 설정 따름"이면 OS 설정. 알 수 없으면 라이트.
 * (선호값을 직접 보므로 Appearance 변경 이벤트가 늦게 와도 앱 화면은 바로 바뀐다)
 */
export function useTheme(): Theme {
  const system = useColorScheme();
  const pref = useColorSchemePreference();
  const scheme: ColorScheme = resolveColorScheme(pref, system);
  return useMemo(() => ({ scheme, colors: getColors(scheme) }), [scheme]);
}

/**
 * 테마 색으로 스타일을 만든다. `factory`는 모듈 최상위에 정의해 참조가 고정되도록 할 것.
 *   const makeStyles = (c: Colors) => StyleSheet.create({...});
 *   const styles = useThemedStyles(makeStyles);
 */
export function useThemedStyles<T>(factory: (colors: Colors) => T): T {
  const { colors } = useTheme();
  return useMemo(() => factory(colors), [factory, colors]);
}
