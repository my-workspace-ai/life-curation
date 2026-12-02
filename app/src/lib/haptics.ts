import * as Haptics from 'expo-haptics';
import { Alert } from 'react-native';

import { hapticPlan, type HapticIntent } from './motionPolicy.ts';

export type { HapticIntent } from './motionPolicy.ts';

/**
 * 햅틱 한 번. 화면은 의도(HapticIntent)만 고르고 진동 종류는 lib/motionPolicy.ts hapticPlan 이 정한다.
 * 기기가 지원하지 않거나 실패해도 조용히 넘어간다.
 */
export function haptic(intent: HapticIntent): void {
  const plan = hapticPlan(intent);
  let run: Promise<void>;
  switch (plan.type) {
    case 'selection':
      run = Haptics.selectionAsync();
      break;
    case 'impact':
      run = Haptics.impactAsync(plan.style === 'medium' ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light);
      break;
    case 'notification':
      run = Haptics.notificationAsync(
        plan.kind === 'success'
          ? Haptics.NotificationFeedbackType.Success
          : plan.kind === 'warning'
            ? Haptics.NotificationFeedbackType.Warning
            : Haptics.NotificationFeedbackType.Error,
      );
      break;
  }
  void run.catch(() => undefined);
}

/** 버튼 하나짜리 안내 창. 버튼을 주지 않으면 시스템이 기기 언어와 관계없이 OK로 적는다 */
export function alertInfo(title: string, message?: string): void {
  Alert.alert(title, message, [{ text: '확인' }]);
}

/** 사용자가 한 일이 실패했음을 알린다: 오류 햅틱 + 확인 창. 실패 안내는 이 함수로 통일한다 */
export function alertFailure(title: string, message?: string): void {
  haptic('error');
  alertInfo(title, message);
}
