/**
 * 내비게이션(헤더·탭 바·화면 전환 배경) 공통 스타일. 색은 tokens 의 현재 모드 값만 쓴다.
 */
import { useMemo } from 'react';
import { DarkTheme, DefaultTheme, type Theme as NavigationTheme } from 'expo-router';

import { fontWeight } from './tokens';
import { useTheme } from './useTheme';

/** 루트 Stack 과 탭 안 Stack 이 함께 쓰는 헤더 옵션 */
export function useStackScreenOptions() {
  const { colors } = useTheme();
  return useMemo(
    () => ({
      headerStyle: { backgroundColor: colors.chrome },
      headerTintColor: colors.textPrimary,
      headerTitleStyle: { fontWeight: fontWeight.semibold, color: colors.textPrimary },
      headerShadowVisible: false,
      // 뒤로가기는 화살표만 (이전 화면 제목을 붙이지 않는다)
      headerBackButtonDisplayMode: 'minimal' as const,
      contentStyle: { backgroundColor: colors.background },
    }),
    [colors],
  );
}

/** 화면 전환·탭 전환 때 비치는 배경을 현재 모드 색으로 (iOS 26 탭 전환 시 흰 배경 깜빡임 방지) */
export function useNavigationTheme(): NavigationTheme {
  const { scheme, colors } = useTheme();
  return useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.accentText,
        background: colors.background,
        card: colors.chrome,
        text: colors.textPrimary,
        border: colors.chromeBorder,
        notification: colors.accent,
      },
    };
  }, [scheme, colors]);
}
