import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  prePicked,
  samplePostKey,
  ONBOARDING_DONE_KEY,
  ONBOARDING_SAMPLE_URL,
  ONBOARDING_STEP_KEY,
  ONBOARDING_V1_KEY,
  isLaunchDeepLink,
  isTaskLaunchLink,
  loadOnboardingState,
  loadOnboardingStep,
  parseOnboardingFlag,
  parseOnboardingStep,
  sampleAnalyzePath,
  shouldShowOnboarding,
} from '../onboarding.ts';
import { clearLoginReturn, loginReturnPath, putLoginReturn, putWizardStep, setWizardActive, takeWizardStep } from '../onboardingFlow.ts';

test('플래그: 값이 있으면 완료, 없거나 빈 값이면 아직', () => {
  assert.equal(parseOnboardingFlag('1'), 'done');
  assert.equal(parseOnboardingFlag('true'), 'done');
  for (const raw of [null, undefined, '', '  ', 1, {}]) {
    assert.equal(parseOnboardingFlag(raw), 'pending', `raw=${JSON.stringify(raw)}`);
  }
});

const store = (v: Record<string, string>) => ({ getItem: async (k: string) => v[k] ?? null });
const no = async () => false;
const yes = async () => true;

test('처음 쓰는 사람에게만 띄운다: v1을 마쳤거나 로그인한 회원에게는 다시 띄우지 않는다', async () => {
  assert.equal(await loadOnboardingState(store({}), no), 'pending');
  assert.equal(await loadOnboardingState(store({ [ONBOARDING_V1_KEY]: '1' }), no), 'done');
  assert.equal(await loadOnboardingState(store({}), yes), 'done');
  assert.equal(await loadOnboardingState(store({ [ONBOARDING_DONE_KEY]: '1' }), no), 'done');
  assert.equal(ONBOARDING_V1_KEY, 'onboarding.v1.done');
  assert.equal(ONBOARDING_DONE_KEY, 'onboarding.v2.done');
});

test('중간에 닫았으면 로그인했어도 그 단계부터 잇고, 마친 뒤 다시 보기는 처음부터다', async () => {
  const mid = store({ [ONBOARDING_STEP_KEY]: '1' });
  assert.equal(await loadOnboardingState(mid, yes), 'pending');
  assert.equal(await loadOnboardingStep(mid), 1);
  const done = store({ [ONBOARDING_STEP_KEY]: '2', [ONBOARDING_DONE_KEY]: '1' });
  assert.equal(await loadOnboardingState(done, no), 'done');
  assert.equal(await loadOnboardingStep(done), 0);
  for (const raw of [null, '', '3', '-1', 'x', '01', 1]) assert.equal(parseOnboardingStep(raw), null, String(raw));
});

test('읽지 못하면 건너뛴다', async () => {
  const broken = { getItem: async () => { throw new Error('storage broken'); } };
  const state = await loadOnboardingState(broken, no);
  assert.equal(state, 'unknown');
  assert.equal(await loadOnboardingState(store({}), async () => { throw new Error('session'); }), 'unknown');
  assert.equal(await loadOnboardingStep(broken), 0);
  assert.equal(shouldShowOnboarding({ state, initialUrl: null, pathname: '/' }), false);
});

test('초대 링크로 처음 열면 마법사가 가리지 않는다', () => {
  assert.equal(shouldShowOnboarding({ state: 'pending', initialUrl: 'lifecuration://friends/join?code=0A1B2C3D4E5F6G7H', pathname: '/' }), false);
});

test('로그인 뒤에는 하던 화면으로 돌아간다', () => {
  assert.equal(loginReturnPath(), '/my');
  setWizardActive(true);
  assert.equal(loginReturnPath(), '/onboarding');
  putLoginReturn('/friends/join?code=A');
  assert.equal(loginReturnPath(), '/friends/join?code=A');
  clearLoginReturn('/friends/join?code=B');
  assert.equal(loginReturnPath(), '/friends/join?code=A');
  clearLoginReturn('/friends/join?code=A');
  putWizardStep(2);
  assert.equal(takeWizardStep(), 2);
  assert.equal(takeWizardStep(), null);
  setWizardActive(false);
  assert.equal(loginReturnPath(), '/my');
});

test('하던 일을 잇는 링크: 공유·단축어·로그인 콜백·분석 화면', () => {
  for (const url of [
    'lifecuration://expo-sharing?dataUrl=lifecurationShareKey',
    'lifecuration://analyze?url=https%3A%2F%2Fyoutu.be%2Fabc',
    'lifecuration://auth-callback?code=xyz',
    '/handle-share?url=https%3A%2F%2Fyoutu.be%2Fabc',
    'lifecuration:///handle-share?shareAt=1',
  ]) {
    assert.equal(isTaskLaunchLink(url), true, url);
  }
});

test('아이콘 실행·개발 빌드 실행 링크는 하던 일이 아니다', () => {
  for (const url of [
    null,
    undefined,
    '',
    '  ',
    'lifecuration://',
    'exp+lifecuration://expo-development-client/?url=http%3A%2F%2F192.168.0.2%3A8081',
    'lifecuration://my',
  ]) {
    assert.equal(isTaskLaunchLink(url), false, String(url));
  }
});

test('첫 실행 + 아이콘으로 열고 홈이면 안내를 띄운다', () => {
  assert.equal(shouldShowOnboarding({ state: 'pending', initialUrl: null, pathname: '/' }), true);
  assert.equal(shouldShowOnboarding({ state: 'pending', initialUrl: null, pathname: null }), true);
});

test('이미 봤으면 띄우지 않는다', () => {
  assert.equal(shouldShowOnboarding({ state: 'done', initialUrl: null, pathname: '/' }), false);
});

test('공유·단축어로 처음 열렸으면 이번엔 띄우지 않는다 (다음 실행에)', () => {
  assert.equal(
    shouldShowOnboarding({ state: 'pending', initialUrl: 'lifecuration://expo-sharing?x=1', pathname: '/' }),
    false,
  );
  assert.equal(
    shouldShowOnboarding({
      state: 'pending',
      initialUrl: 'lifecuration://analyze?url=https://youtu.be/abc',
      pathname: '/handle-share',
    }),
    false,
  );
});

test('게시물·내 장소 같은 다른 딥링크로 처음 열려도 그 화면을 가리지 않는다 (pathname 이 아직 / 여도)', () => {
  for (const url of [
    'lifecuration://post/abc',
    'lifecuration://my',
    'lifecuration://settings',
    'lifecuration:///post/abc?add=1',
    'lifecuration://',
  ]) {
    assert.equal(isLaunchDeepLink(url), true, url);
    assert.equal(shouldShowOnboarding({ state: 'pending', initialUrl: url, pathname: '/' }), false, url);
  }
});

test('아이콘 실행·개발 빌드 실행 링크는 딥링크로 보지 않는다', () => {
  for (const url of [null, undefined, '', '  ', 'exp+lifecuration://expo-development-client/?url=http%3A%2F%2F192.168.0.2%3A8081']) {
    assert.equal(isLaunchDeepLink(url), false, String(url));
    assert.equal(shouldShowOnboarding({ state: 'pending', initialUrl: url, pathname: '/' }), true, String(url));
  }
});

test('링크를 못 읽어도 이미 다른 화면이면 띄우지 않는다', () => {
  assert.equal(shouldShowOnboarding({ state: 'pending', initialUrl: null, pathname: '/handle-share' }), false);
  assert.equal(shouldShowOnboarding({ state: 'pending', initialUrl: null, pathname: '/my' }), false);
});

test('예시 링크 경로: 분석 화면에 인코딩해 넘긴다', () => {
  const path = sampleAnalyzePath();
  assert.equal(path, `/handle-share?url=${encodeURIComponent(ONBOARDING_SAMPLE_URL)}`);
  assert.equal(new URLSearchParams(path.split('?')[1]).get('url'), ONBOARDING_SAMPLE_URL);
});

test('예시 게시물: 서버와 같은 키로 찾고 그 장소는 초대에 미리 고르지 않는다', () => {
  assert.equal(samplePostKey(), 'instagram:Des4beYB3_V');
  assert.equal(samplePostKey('https://www.instagram.com/p/Ab-1_/?img_index=2'), 'instagram:Ab-1_');
  assert.equal(samplePostKey('https://youtu.be/x'), null);
  assert.deepEqual([...prePicked(['a', 'b', 'c'], new Set(['b']))], ['a', 'c']);
  assert.deepEqual([...prePicked(['a'], new Set())], ['a']);
});
