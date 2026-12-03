/**
 * 진행 중인 마법사와 로그인 뒤 돌아갈 화면 (앱 메모리에만 둔다).
 * 카카오 로그인 콜백이 라우터로도 들어오면(Android) 하던 화면으로 돌아가게 한다. 초대 코드는 저장하지 않는다.
 */
let active = false;
let step: number | null = null;
let returnPath: string | null = null;

/** 마법사 화면이 쌓여 있는지 (그 위에 분석 결과나 초대 화면이 있을 수 있다) */
export const wizardActive = (): boolean => active;

export function setWizardActive(on: boolean): void {
  active = on;
  if (!on) step = null;
}

/** 다른 화면이 정한 다음 단계. 마법사로 돌아오면 한 번 읽고 비운다 */
export function putWizardStep(next: number): void {
  step = next;
}

export function takeWizardStep(): number | null {
  const v = step;
  step = null;
  return v;
}

export function putLoginReturn(path: string): void {
  returnPath = path;
}

export function clearLoginReturn(path: string): void {
  if (returnPath === path) returnPath = null;
}

/** 로그인 콜백 뒤에 열 화면 */
export function loginReturnPath(): string {
  return returnPath ?? (active ? '/onboarding' : '/my');
}
