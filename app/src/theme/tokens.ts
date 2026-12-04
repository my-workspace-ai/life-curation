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

  // 시트 뒤를 가리는 막
  scrim: 'rgba(0, 0, 0, 0.4)',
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

  scrim: 'rgba(0, 0, 0, 0.6)',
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
 * 모션 지속 시간 (ms). 화면·컴포넌트는 이 네 단계만 쓴다 (docs/product/motion.md 2절).
 * - press: 손가락이 닿는 순간의 반응 (누름 축소·흐림)
 * - fast: 사라짐, 작은 안내의 나타남·사라짐, 상태 되돌림
 * - base: 카드·내용의 나타남
 * - slow: 의미 있는 순간 (책갈피 꽂힘·접힘, 날아가는 삭제)
 */
export const duration = {
  press: 90,
  fast: 180,
  base: 260,
  slow: 360,
} as const;

/**
 * 카드 추가·삭제·수정 애니메이션 (components/Motion.tsx).
 * iOS '동작 줄이기'를 켜면 이동·크기 변화는 건너뛰고 투명도만 바뀐다 (lib/motionPolicy.ts).
 */
export const motion = {
  /** 카드가 나타날 때 (ms) */
  enterMs: duration.base,
  /** 카드가 사라질 때 (ms). 짧게 사라지고 남은 카드가 스프링으로 메운다 */
  exitMs: duration.fast,
  /** 나타날 때 아래에서 올라오는 거리 (pt) */
  enterOffset: 12,
  /** 사라질 때 줄어드는 비율 */
  exitScale: 0.94,
  /** 삭제한 카드가 오른쪽으로 날아가는 시간 (ms) */
  flyAwayMs: duration.slow,
  /** 날아가는 거리 (화면 너비 대비 배수) */
  flyAwayDistance: 1.1,
  /** 날아가며 기우는 각도 (deg) */
  flyAwayRotateDeg: 8,
  /** 수정 직후 카드 강조가 사라지는 시간 (ms). 강조는 fast 동안 나타났다가 천천히 빠진다 */
  highlightMs: 900,
  /** 남은 카드가 자리를 옮길 때의 스프링 (살짝 감속, 튕김 없음) */
  spring: { damping: 22, stiffness: 220, mass: 1 },
} as const;

/**
 * 누름 피드백 (components/PressableScale.tsx, 규칙은 lib/motionPolicy.ts pressedTarget).
 * 누르는 동안 줄이고(scale) 흐리게(opacity) 했다가, 떼면 스프링으로 돌아온다.
 * - button: 채운·테두리 버튼 / chip: 칩·세그먼트·별점 / card: 카드·묶음 카드
 * - row: 화면 폭 행(설정·목록 행). 가장자리가 움직이면 어색해 흐림만 쓴다
 * - link: 글자 버튼(수정·삭제·닫기·원본 영상). 흐림만
 * '동작 줄이기'면 크기 변화 없이 reducedOpacity 로 흐리게만 한다.
 */
export const press = {
  scale: { button: 0.97, chip: 0.95, card: 0.98, row: 1, link: 1 },
  opacity: { button: 0.85, chip: 0.85, card: 0.9, row: 0.6, link: 0.5 },
  reducedOpacity: 0.6,
  /** 손을 떼면 돌아오는 스프링 (빠르게, 거의 튕김 없음) */
  releaseSpring: { damping: 20, stiffness: 420, mass: 0.6 },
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

export const tokens = { palettes, getColors, spacing, size, radius, fontSize, fontWeight, lineHeight, skeletonWidth, timing, duration, motion, press };
export default tokens;

/** 내 장소 상단 묶음 카드 줄 (components/CollectionRow.tsx) */
export const collectionCard = {
  /** 카드 너비. 다음 카드가 살짝 보여 가로로 넘길 수 있음을 알린다 */
  width: 168,
  /** 카드 최소 높이 */
  minHeight: 84,
} as const;

/** 고정폭 글꼴 (설정 탭의 딥링크 주소처럼 그대로 옮겨 적는 글자). 플랫폼별로 Platform.select 로 고른다 */
export const monoFontFamily = {
  ios: 'Menlo',
  android: 'monospace',
} as const;

/** 짧은 확인 표시 시간 (ms). 예: "복사했어요" */
export const feedbackTiming = {
  copiedMs: 2000,
} as const;

/**
 * 책갈피 표시 (components/Bookmark.tsx). 색은 accent(새로 저장·다녀옴) / accentMuted(이미 저장)를 쓴다.
 * - visit: 게시물 상세의 다녀온 장소 카드 오른쪽 위
 * - save: 분석 결과 요약 카드 오른쪽 위 (저장 순간)
 */
export const bookmark = {
  visit: { width: 14, height: 22, notch: 5 },
  save: { width: 18, height: 28, notch: 6 },
} as const;

/**
 * 와우 모먼트 모션 (저장 순간·가 봤어요). 0.5초 안에 끝낸다.
 * iOS '동작 줄이기'를 켜면 이동·접힘은 건너뛰고 투명도만 바뀐다 (lib/motionPolicy.ts).
 */
export const momentMotion = {
  /** 책갈피가 위에서 꽂히는 시간 (ms) */
  dropMs: duration.slow,
  /** 꽂히기 전 위로 떠 있는 거리 (pt) */
  dropOffset: 28,
  /** 이미 저장한 게시물: 제자리에서 옅게 나타나는 시간 (ms) */
  fadeMs: duration.fast,
  /** "기억해 둘게요" 문구가 책갈피 뒤에 나타나기까지 (ms) */
  phraseDelayMs: 200,
  /** 다녀옴 책갈피가 접히듯 내려오는 시간 (ms). 앞 60% 동안 살짝 길게 내려왔다가 제자리로 */
  foldMs: duration.slow,
  /** 접힐 때 살짝 더 내려오는 비율 */
  foldOvershoot: 1.15,
  /** 결과 장소 카드가 차례로 떠오르는 간격 (ms) */
  staggerMs: 70,
  /** 간격을 더하는 최대 카드 수 (그 뒤 카드는 같이 나타난다) */
  staggerMax: 5,
} as const;

/** 한 줄 기록 입력칸 최소 높이 */
export const visitNoteInput = {
  minHeight: 44,
} as const;

/**
 * 첫 실행 안내 (app/onboarding.tsx). 그림은 이미지 없이 면과 책갈피로 그린다.
 * 등장 모션은 iOS '동작 줄이기'를 켜면 건너뛰고 끝 상태만 보인다.
 */
export const onboarding = {
  /** 그림 영역 높이 */
  illustrationHeight: 200,
  /** 글자 배율이 이보다 크면 그림을 빼고 글과 버튼을 먼저 보인다 */
  illustrationMaxFontScale: 1.4,
  /** 피드 카드(세로 영상) 크기. 가운데 카드만 크게 */
  feedCard: { width: 64, height: 112 },
  feedCardFocus: { width: 88, height: 152 },
  /** 공유 시트 그림의 손잡이 */
  sheetHandle: { width: 40, height: 4 },
  /** 공유 시트 그림의 앱 아이콘 지름 */
  shareIcon: 44,
  /** 공유 시트 그림 너비 */
  sheetWidth: 240,
  /** 그림 속 책갈피 */
  ribbon: { width: 16, height: 26, notch: 6 },
  /** 진행 점 지름 / 현재 장 점 너비 */
  dot: 8,
  dotActiveWidth: 20,
  /** 등장 시간 (ms), 아래에서 올라오는 거리 (pt), 요소 사이 지연 (ms) */
  revealMs: duration.base,
  revealOffset: 16,
  revealStaggerMs: 90,
  /** 책갈피가 위에서 꽂히는 거리 (pt) */
  ribbonDrop: 20,
} as const;

/**
 * 장소 행 (components/PlaceCard.tsx PlaceRow). 접힌 한 줄 요약 → 눌러서 상세를 펼친다.
 * 게시물(1단) 안 장소(2단)는 연한 회색 묶음(PlaceGroup) 위에 행으로 놓아 계층을 나눈다.
 */
export const placeRow = {
  /** 행 최소 높이 (이름 + 요약 두 줄, 터치 영역 44pt 이상) */
  minHeight: 56,
  /** 배지 위아래 여백 (요약 줄 글자 높이에 맞춘 작은 배지) */
  badgePaddingVertical: 2,
  /** 펼침 꺾쇠 자리 */
  chevronBox: 24,
} as const;

/** 내 장소 게시물 카드 (components/PostCard.tsx). 썸네일은 목록을 훑기 좋게 결과 화면보다 작게 (9:16에 가까운 세로형) */
export const postCard = {
  thumbWidth: 54,
  thumbHeight: 72,
  /** 제목(캡션 첫 줄) 최대 줄 수 */
  titleLines: 2,
} as const;

/**
 * 시들어가는 책갈피 (lib/fading.ts 단계, components/FadingBookmark.tsx). 색은 accent 하나를 투명도로 바랜다.
 * 규칙: docs/product/forgotten-revive.md 4절. visited 는 VisitBookmark(선명)를 쓰므로 여기 값은 쓰지 않는다.
 */
export const fade = {
  /** 책갈피 투명도 */
  bookmarkOpacity: { fresh: 1, fading: 0.55, forgotten: 0.3, drawer: 0.15, visited: 1 },
  /** 장소 행 왼쪽 강조 띠 투명도 (components/PlaceCard.tsx PlaceRow). 다녀온 곳은 띠 없음 */
  accentOpacity: { fresh: 1, fading: 0.5, forgotten: 0.2, drawer: 0, visited: 0 },
  /** 장소 행 왼쪽 강조 띠 너비 */
  stripeWidth: 3,
  /** 곧 잊힐 곳: 책갈피가 살짝 기울어 빠져나가려는 모양 (deg) */
  forgottenTiltDeg: -8,
  /** 책갈피 크기 (게시물 상세 다녀옴 책갈피와 같은 크기) */
  bookmark: { width: 14, height: 22, notch: 5 },
} as const;

/** 리마인드 카드 (components/ForgottenReminderCard.tsx) */
export const reminderCard = {
  /** 메모 줄 글자 기울임 (과거의 나에게서 온 메모 톤) */
  memoFontStyle: 'italic',
} as const;

/**
 * 코스 지도 (components/CourseMap.ios.tsx·CourseSheet.tsx·CourseTimelineRow.tsx). 설계: docs/product/course-map.md
 */
export const courseMap = {
  /** 핀 알약 높이 / 고른 핀 높이 / 아래 꼬리 높이 (좌표는 꼬리 끝) */
  pinHeight: 28,
  pinSelectedHeight: 36,
  pinTail: 6,
  pinBorder: 2,
  /** 고른 핀 이름 최대 너비 */
  pinNameMaxWidth: 160,
  /** 코스를 잇는 선: 굵기, 아래 깔리는 테두리 굵기, 점선 간격 */
  lineWidth: 3,
  lineCasingWidth: 6,
  lineDash: [8, 6],
  /** 같은 자리에 겹친 핀을 벌리는 간격 (번호 핀 너비 + 틈) */
  pinSpread: 32,
  /** 핀·번호 배지·화살표 글자의 확대 상한 (크기가 정해진 동그라미라 더 커지면 잘린다) */
  badgeMaxFontScale: 1.2,
  /** 방향 화살표 원 지름 */
  arrow: 20,
  /** 핀이 화면 가장자리·시트에 붙지 않게 두는 여백. 위는 "전체 보기" 버튼(12 + 44) 아래에 고른 핀(36 + 6)까지 들어오는 높이 */
  edge: { top: 104, side: 48, bottom: 28 },
  /** 작은 지도 미리보기 높이와 안쪽 여백 */
  previewHeight: 200,
  previewEdge: { top: 48, side: 48, bottom: 24 },
  /** 카메라 이동 시간 (ms) */
  cameraMs: duration.slow,
  /** 핀을 누른 뒤 이 시간 안의 지도 누름은 같은 누름으로 본다 (ms, 두 번 누르기 판정 대기 포함) */
  pinPressGuardMs: 600,
  /** 하단 시트: 접었을 때 보이는 높이, 다 펼쳤을 때 위 여백, 처음 높이 비율 */
  sheet: { peek: 104, topGap: 12, halfRatio: 0.52, handleWidth: 40, handleHeight: 4 },
  /** 시트 위 그림자 (지도와 구분) */
  shadow: { opacity: 0.12, radius: 12, offsetY: -2 },
  /** 타임라인 세로줄 굵기 */
  railWidth: 2,
} as const;

/** 내 장소 지도 (components/SavedMap.ios.tsx): 이름표 핀의 절반이 들어오는 옆 여백, 아래 여백, 이름 최대 너비 */
export const savedMap = { side: 60, bottom: 24, nameMaxWidth: 84, cardMaxRatio: 0.55, chipsMaxHeight: 184 } as const;

/** 서랍 (components/DrawerEntry.tsx·DrawerRow.tsx). 설계: docs/product/bookmark-drawer.md 8절 */
export const drawerMotion = {
  ms: duration.slow,
  /** 책갈피가 서랍 안으로 내려가는 거리 */
  dropDistance: 26,
  /** 꺼낸 카드가 올라가는 거리 */
  riseDistance: 32,
} as const;

/** 서랍 그림: 바깥 크기와 앞판 높이 */
export const drawerIcon = { width: 36, height: 30, front: 14, handleWidth: 12, handleHeight: 3 } as const;

/**
 * 옆으로 밀어 하단 탭 이동 (components/TabSwipe.tsx, 규칙은 lib/tabSwipe.ts, docs/product/motion.md 2-6절).
 * 거리는 pt, 속도는 pt/ms, 비율은 화면 너비 대비.
 */
export const tabSwipe = {
  /** 이만큼 움직인 뒤에 방향을 판단한다 (가로 목록의 시스템 인식 거리 10pt 보다 길게) */
  slop: 16,
  /** 가로 이동이 세로 이동의 이 배수를 넘어야 탭 밀기로 본다 */
  axisRatio: 1.8,
  /** 양쪽 끝 시스템 제스처 영역. 여기서 시작하면 탭 밀기를 쓰지 않는다 */
  edgeGuard: 20,
  /** 손가락을 댄 채 이보다 오래 머물다 움직이면 밀기가 아니다 (길게 누르기·글자 선택, ms) */
  maxHoldMs: 350,
  /** 손가락 이동 중 화면이 따라가는 비율 */
  follow: 0.4,
  /** 첫·마지막 탭 끝에서 따라가는 비율 (저항) */
  resist: 0.12,
  /** 따라가는 최대 거리 (화면 너비 비율) */
  maxShift: 0.25,
  /** 이 거리를 넘기면 다음 탭으로 (화면 너비 비율) */
  distance: 0.28,
  /** 이 속도를 넘기면 짧아도 다음 탭으로. 반대 방향으로 이 속도를 넘기면 취소 */
  velocity: 0.4,
  /** 마지막으로 움직인 뒤 이보다 오래 멈췄다 떼면 속도를 0으로 본다 (ms) */
  restMs: 80,
  /** 빠르게 밀 때의 최소 거리 */
  minFlick: 32,
  /** 새 탭 화면이 들어오는 시작 거리 */
  enterOffset: 56,
} as const;

/** 키보드가 올라왔을 때 입력칸 묶음과 키보드 사이 여백 (components/KeyboardForm.tsx) */
export const keyboardReveal = {
  margin: spacing.md,
} as const;

/** 설정 화면의 선택 칸(코스·화면 모드). 글자 배율이 stackFontScale 이상이면 칸을 세로로 쌓는다 */
export const segmentControl = {
  /** iOS 접근성 큰 글씨(xxxLarge 1.35 이상)부터 한 줄에 둘~셋을 나란히 두면 단어가 끊긴다 */
  stackFontScale: 1.35,
} as const;
