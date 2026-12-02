/**
 * 모션·햅틱 규칙 (순수 함수). 원칙은 docs/product/motion.md 2절, 값은 theme/tokens.ts.
 * staggerDelay·flyAwayFrame·drawerFrame 은 UI 스레드(worklet)에서도 부른다.
 * 화면은 이 규칙을 직접 부르지 않고 components/PressableScale.tsx · components/Motion.tsx · lib/haptics.ts 를 쓴다.
 */
import { drawerMotion, momentMotion, motion, press } from '../theme/tokens.ts';

/** 누름 피드백 종류 (tokens.press 의 키) */
export type PressFeedback = keyof typeof press.scale;

/** 누르고 있는 동안의 목표 값 */
export interface PressTarget {
  scale: number;
  opacity: number;
}

/**
 * 누르고 있는 동안 줄일 비율과 흐림.
 * '동작 줄이기'면 크기는 그대로 두고 흐림만 쓴다 (원래 흐림이 더 진하면 그 값을 유지).
 */
export function pressedTarget(kind: PressFeedback, reduceMotion: boolean): PressTarget {
  const scale = press.scale[kind];
  const opacity = press.opacity[kind];
  if (!reduceMotion) return { scale, opacity };
  return { scale: 1, opacity: Math.min(opacity, press.reducedOpacity) };
}

/**
 * 햅틱 의도. 화면은 "무슨 일이 일어났는지"만 고르고 실제 진동 종류는 hapticPlan 이 정한다.
 * - selection: 값이 바뀌는 고르기 (칩·세그먼트·별점·필터·묶음 카드)
 * - success: 사용자가 한 일이 끝났다 (저장·다녀옴·코스 저장·후기 저장·복사)
 * - soft: 이미 해 둔 일을 다시 확인했다 (이미 저장한 게시물)
 * - destructive: 지우기가 실제로 시작됐다 (확인 창에서 "삭제"를 누른 뒤)
 * - warning: 할 수 없는 일을 눌렀다 (한도·요금제 잠금)
 * - error: 사용자가 한 일이 실패했다
 */
export type HapticIntent = 'selection' | 'success' | 'soft' | 'destructive' | 'warning' | 'error';

/** expo-haptics 호출 하나로 옮길 수 있는 계획 */
export type HapticPlan =
  | { type: 'selection' }
  | { type: 'impact'; style: 'light' | 'medium' }
  | { type: 'notification'; kind: 'success' | 'warning' | 'error' };

export function hapticPlan(intent: HapticIntent): HapticPlan {
  switch (intent) {
    case 'selection':
      return { type: 'selection' };
    case 'soft':
      return { type: 'impact', style: 'light' };
    case 'destructive':
      return { type: 'impact', style: 'medium' };
    case 'success':
    case 'warning':
    case 'error':
      return { type: 'notification', kind: intent };
  }
}

/**
 * 누름 종류별 기본 햅틱. 고르기(chip)만 selection 을 낸다.
 * 버튼·카드·행·글자 버튼은 누를 때 진동하지 않는다 (결과가 성공이나 실패로 정해질 때 결과에서 낸다).
 */
export function defaultHaptic(kind: PressFeedback): HapticIntent | null {
  return kind === 'chip' ? 'selection' : null;
}

/** 나타남·사라짐의 계획: 투명도는 항상, 이동·크기는 '동작 줄이기'가 아닐 때만 */
export interface TransitionPlan {
  durationMs: number;
  delayMs: number;
  /** 아래에서 올라오는 거리 (pt). 0 이면 제자리 */
  offsetY: number;
  /** 사라질 때 줄어드는 비율. 1 이면 그대로 */
  scale: number;
}

/** 카드가 나타날 때. index 를 주면 결과 장소 카드처럼 차례로 나타난다 */
export function enterPlan(reduceMotion: boolean, index = 0): TransitionPlan {
  return {
    durationMs: motion.enterMs,
    delayMs: staggerDelay(index),
    offsetY: reduceMotion ? 0 : motion.enterOffset,
    scale: 1,
  };
}

/** 카드가 사라질 때 */
export function exitPlan(reduceMotion: boolean): TransitionPlan {
  return { durationMs: motion.exitMs, delayMs: 0, offsetY: 0, scale: reduceMotion ? 1 : motion.exitScale };
}

/** 차례로 나타나는 카드의 지연 (ms). staggerMax 번째 뒤 카드는 같이 나타난다 */
export function staggerDelay(index: number): number {
  'worklet';
  if (!Number.isFinite(index) || index <= 0) return 0;
  return Math.min(Math.floor(index), momentMotion.staggerMax) * momentMotion.staggerMs;
}

/** 날아가는 삭제: 진행률(0~1)에서 카드 모습. '동작 줄이기'면 제자리에서 옅어지기만 한다 */
export function flyAwayFrame(progress: number, screenWidth: number, reduceMotion: boolean) {
  'worklet';
  const p = Math.min(1, Math.max(0, progress));
  if (reduceMotion) return { opacity: 1 - p, translateX: 0, rotateDeg: 0 };
  return {
    opacity: 1 - p,
    translateX: p * screenWidth * motion.flyAwayDistance,
    rotateDeg: p * motion.flyAwayRotateDeg,
  };
}

/** 서랍으로 내려가거나(down) 꺼내지는(up) 진행률(0~1)의 모습. '동작 줄이기'면 제자리에서 옅어지기만 한다 */
export function drawerFrame(progress: number, direction: 'down' | 'up', reduceMotion: boolean) {
  'worklet';
  const p = Math.min(1, Math.max(0, progress));
  const distance = direction === 'down' ? drawerMotion.dropDistance : -drawerMotion.riseDistance;
  return { opacity: 1 - p, translateY: reduceMotion ? 0 : p * distance };
}
