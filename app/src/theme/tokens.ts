/**
 * 디자인 토큰 — 화면은 이 파일의 값만 참조한다 (색 하드코딩 금지).
 *
 * 시그니처 컬러: Coral (결정 로그 ADR-017, 2026-12-01 확정)
 *   - 라이트 #FF6B57 / 다크 #FF8574 (다크는 한 단계 밝힌 짝꿍 색)
 *   - 코랄은 흰 글자와 대비가 부족하므로, 코랄로 채운 버튼·배지의 글자는 같은 계열의 진한 색(textOnAccent)을 쓴다.
 *   - 코랄을 글자색으로 쓸 때(링크, 토글)는 대비를 맞춘 accentText를 쓴다.
 * 무드: 깔끔하고 미니멀 (ADR-016)
 * 연한 회색(chrome, surfaceMuted): 메뉴바·헤더·칩·배지 등 보조 영역 (ADR-018). 코랄은 주 버튼과 진행 표시에만.
 *
 * 화면에서는 `useTheme()` / `useThemedStyles(makeStyles)` (theme/useTheme.ts)로 현재 모드의 색을 받는다.
 */

export type ColorScheme = 'light' | 'dark';

const light = {
  // 배경/표면
  background: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceMuted: '#F2F2F5', // 연한 회색: 칩, 입력창, 보조 영역
  border: '#E4E4E7',

  // 크롬(메뉴바·헤더·탭바) — 연한 회색 (ADR-018)
  chrome: '#F2F2F5',
  chromeBorder: '#E6E6EA',

  // 텍스트
  textPrimary: '#18181B',
  textSecondary: '#52525B',
  textTertiary: '#6B6B73', // 흰 배경 5.3:1, surfaceMuted 위 4.7:1 (WCAG AA)

  // 시그니처 (Coral)
  accent: '#FF6B57', // 채움: 버튼, 상단 띠, 인디케이터
  accentMuted: '#FFE7E3', // 연한 채움: 칩, 배지 배경
  accentText: '#C2412E', // 흰 배경 위 코랄 글자 (대비 4.5:1 이상)
  accentOnMuted: '#8C2414', // accentMuted 위 글자
  textOnAccent: '#4A1209', // accent 채움 위 글자

  // 상태
  danger: '#B42318',
  dangerMuted: '#FDECEA',

  // 상태: 성공 (저장 완료 안내)
  success: '#1F7A3E',
  successMuted: '#E6F4EA',

  // 카카오 로그인 버튼 (카카오 브랜드 가이드: 배경 #FEE500, 글자 #191919 85%). 라이트·다크 동일
  kakao: '#FEE500',
  textOnKakao: '#191919',
} as const;

const dark = {
  background: '#0F1012',
  surface: '#17181C',
  surfaceMuted: '#222329',
  border: '#2C2D33',

  chrome: '#1A1B1F',
  chromeBorder: '#2C2D33',

  textPrimary: '#F2F2F3',
  textSecondary: '#A8A8B0',
  textTertiary: '#8E8E98', // surface 5.5:1, surfaceMuted 위 4.8:1

  accent: '#FF8574',
  accentMuted: 'rgba(255, 133, 116, 0.18)',
  accentText: '#FFB0A5',
  accentOnMuted: '#FFB0A5',
  textOnAccent: '#3F0F07',

  danger: '#FF8A80',
  dangerMuted: 'rgba(255, 138, 128, 0.15)',

  success: '#7DD99A',
  successMuted: 'rgba(125, 217, 154, 0.15)',

  kakao: '#FEE500',
  textOnKakao: '#191919',
} as const;

export type Colors = { [K in keyof typeof light]: string };

export const palettes: Record<ColorScheme, Colors> = { light, dark };

/** 시스템 설정(라이트/다크)에 맞는 색 세트. null/undefined는 라이트로 처리. */
export function getColors(scheme: ColorScheme | null | undefined): Colors {
  return scheme === 'dark' ? palettes.dark : palettes.light;
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

/** 고정 크기 (화면 요소) */
export const size = {
  /** 결과 화면 게시물 썸네일: 쇼츠·릴스 비율(9:16)에 가까운 세로형 */
  thumbWidth: 72,
  thumbHeight: 96,
  /** 장소 번호 배지 지름 */
  indexBadge: 24,
  /** 오류·상태 아이콘 원 지름 */
  statusIcon: 20,
  /** 버튼 최소 높이 (터치 영역 44pt 이상) */
  minTouch: 44,
  /** 홈 링크 입력창 최소 높이 */
  inputMinHeight: 72,
  /** My Page 필터 칩 높이 */
  chipHeight: 36,
  /** 분석 대기 스켈레톤: 글자 줄 높이 */
  skeletonLine: 12,
  /** 분석 대기 단계 표시 점 지름 */
  stepDot: 8,
  /** 수정 직후 카드 강조 테두리 두께 */
  highlightBorder: 2,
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

/** 분석 대기 스켈레톤 줄 너비 (카드 폭 대비 비율) */
export const skeletonWidth = {
  long: '80%',
  medium: '55%',
  short: '35%',
} as const;

/** 분석 대기 단계 문구를 넘기는 간격 (ms). 실제 서버 단계와 무관한 안내용 */
export const timing = {
  analyzeStepMs: 2500,
} as const;

/**
 * 카드 추가·삭제·수정 애니메이션 (components/Motion.tsx).
 * iOS '동작 줄이기' 설정을 사용하면 Reanimated 가 애니메이션을 건너뛴다.
 */
export const motion = {
  /** 카드가 나타날 때 (ms) */
  enterMs: 260,
  /** 카드가 사라질 때 (ms). 짧게 사라지고 남은 카드가 스프링으로 메운다 */
  exitMs: 180,
  /** 나타날 때 아래에서 올라오는 거리 (pt) */
  enterOffset: 12,
  /** 사라질 때 줄어드는 비율 */
  exitScale: 0.94,
  /** 수정 직후 카드 강조가 사라지는 시간 (ms) */
  highlightMs: 900,
  /** 남은 카드가 자리를 옮길 때의 스프링 (살짝 감속, 튕김 없음) */
  spring: { damping: 22, stiffness: 220, mass: 1 },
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
  display: 36,
} as const;

export const tokens = { palettes, getColors, spacing, size, radius, fontSize, fontWeight, lineHeight, skeletonWidth, timing, motion };
export default tokens;
