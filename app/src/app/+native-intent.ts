/**
 * 공유(Share Extension / Android intent)로 앱이 열리면 expo-sharing 이
 * `<scheme>://expo-sharing...` 딥링크로 앱을 띄운다. 그걸 /handle-share 로 보낸다.
 * 참고: https://docs.expo.dev/versions/latest/sdk/sharing/ (Expo Router 예제)
 *
 * 카카오 로그인 콜백 `lifecuration://auth-callback?code=...` 은 openAuthSessionAsync 가 직접 받아 처리한다.
 * 같은 딥링크가 라우터로도 들어오면(Android 등) 없는 화면(+not-found)으로 가지 않게 하던 화면(초대, 처음 안내)이나 /my 로 보낸다.
 * code 는 넘기지 않는다 (세션 교환은 auth.ts 한 곳에서만).
 *
 * 단축어용 `lifecuration://analyze?url=<인코딩된 URL>` 은 분석 화면(/handle-share?url=&source=link)으로 보내고,
 * 분석 화면이 확인 카드를 누른 뒤에 분석한다. 링크가 비었거나 잘못됐거나 지원 플랫폼이 아니면 홈으로 (lib/analyzeDeepLink.ts).
 */
import { analyzeDeepLinkTarget } from '@/lib/analyzeDeepLink';
import { isAuthCallbackPath } from '@/lib/authCallback';
import { loginReturnPath } from '@/lib/onboardingFlow';

export async function redirectSystemPath({
  path,
}: {
  path: string;
  initial: boolean;
}): Promise<string> {
  if (isAuthCallbackPath(path)) return loginReturnPath();
  const analyzeTarget = analyzeDeepLinkTarget(path);
  // 같은 링크를 다시 열어도 분석 화면이 알 수 있게 매번 다른 파라미터를 붙인다
  if (analyzeTarget) return analyzeTarget === '/' ? analyzeTarget : `${analyzeTarget}&linkAt=${Date.now()}`;
  try {
    if (new URL(path).hostname === 'expo-sharing') {
      // 매번 다른 파라미터를 붙여, handle-share 가 이미 떠 있어도 새 공유가 들어왔음을 알 수 있게 한다
      return `/handle-share?shareAt=${Date.now()}`;
    }
    return path;
  } catch {
    // 문서 예제와 동일: 파싱할 수 없는 경로는 홈으로
    return '/';
  }
}
