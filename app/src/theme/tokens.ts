/**
 * 디자인 토큰 — 화면은 이 파일의 값만 참조한다 (색 하드코딩 금지).
 *
 * 브랜드 컬러는 아직 정하는 중. 지금은 중립 회색 + `accent` 자리표시 하나.
 * 방향: 깔끔하고 미니멀, 차분한 계열. 브랜드 컬러가 정해지면 `accent*` 만 바꾸면 된다.
 */

export const colors = {
  // 배경/표면
  background: '#F7F7F8',
  surface: '#FFFFFF',
  surfaceMuted: '#F0F0F2',
  border: '#E4E4E7',

  // 텍스트
  textPrimary: '#18181B',
  textSecondary: '#52525B',
  textTertiary: '#A1A1AA',
  textOnAccent: '#FFFFFF',

  // 브랜드 자리표시 (TODO: 브랜드 컬러 확정 후 교체)
  accent: '#5B6670',
  accentMuted: '#E9ECEF',

  // 상태
  danger: '#B42318',
  dangerMuted: '#FDECEA',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 6,
  md: 10,
  lg: 16,
  pill: 999,
} as const;

export const fontSize = {
  caption: 12,
  body: 15,
  bodyLarge: 17,
  title: 22,
  display: 28,
} as const;

export const fontWeight = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

export const lineHeight = {
  body: 22,
  title: 30,
} as const;

export const tokens = { colors, spacing, radius, fontSize, fontWeight, lineHeight };
export default tokens;
