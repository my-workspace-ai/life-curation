/**
 * 첫 실행 안내 완료 플래그 저장 (AsyncStorage). 판정 로직은 onboarding.ts (순수 함수).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { ONBOARDING_DONE_KEY, ONBOARDING_DONE_VALUE, loadOnboardingState, type OnboardingState } from './onboarding';

export function readOnboardingState(): Promise<OnboardingState> {
  return loadOnboardingState(AsyncStorage);
}

/** 안내를 마쳤다고 저장한다. 실패해도 앱 사용은 막지 않는다 (다음 실행에 한 번 더 보일 뿐) */
export async function markOnboardingDone(): Promise<void> {
  try {
    await AsyncStorage.setItem(ONBOARDING_DONE_KEY, ONBOARDING_DONE_VALUE);
  } catch (e) {
    console.log(`[onboarding] save failed: ${String(e)}`);
  }
}
