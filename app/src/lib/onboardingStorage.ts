/**
 * 첫 실행 마법사의 완료와 진행 단계 저장 (AsyncStorage). 판정 로직은 onboarding.ts (순수 함수).
 * 저장에 실패해도 앱 사용은 막지 않는다 (다음 실행에 한 번 더 보일 뿐).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { ONBOARDING_DONE_KEY, ONBOARDING_DONE_VALUE, ONBOARDING_STEP_KEY, loadOnboardingState, loadOnboardingStep, type OnboardingState } from './onboarding';
import { supabase } from './supabase';

export function readOnboardingState(): Promise<OnboardingState> {
  return loadOnboardingState(AsyncStorage, async () => Boolean(supabase && (await supabase.auth.getSession()).data.session));
}

export function readOnboardingStep(): Promise<number> {
  return loadOnboardingStep(AsyncStorage);
}

/** 중간에 앱을 닫아도 이어지게 단계를 남긴다 */
export async function saveOnboardingStep(step: number): Promise<void> {
  try {
    await AsyncStorage.setItem(ONBOARDING_STEP_KEY, String(step));
  } catch (e) {
    console.log(`[onboarding] step save failed: ${String(e)}`);
  }
}

/** 마법사를 마쳤다고 저장한다 */
export async function markOnboardingDone(): Promise<void> {
  try {
    await AsyncStorage.setItem(ONBOARDING_DONE_KEY, ONBOARDING_DONE_VALUE);
    await AsyncStorage.removeItem(ONBOARDING_STEP_KEY);
  } catch (e) {
    console.log(`[onboarding] save failed: ${String(e)}`);
  }
}
