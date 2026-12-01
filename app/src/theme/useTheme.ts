import { useMemo } from 'react';
import { useColorScheme } from 'react-native';

import { getColors, type ColorScheme, type Colors } from './tokens';

export interface Theme {
  scheme: ColorScheme;
  colors: Colors;
}

/** 시스템 라이트/다크 설정에 맞는 색 세트. 설정을 알 수 없으면 라이트. */
export function useTheme(): Theme {
  const system = useColorScheme();
  const scheme: ColorScheme = system === 'dark' ? 'dark' : 'light';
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
