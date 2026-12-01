/**
 * 공유(Share Extension / Android intent)로 앱이 열리면 expo-sharing 이
 * `<scheme>://expo-sharing...` 딥링크로 앱을 띄운다. 그걸 /handle-share 로 보낸다.
 * 참고: https://docs.expo.dev/versions/latest/sdk/sharing/ (Expo Router 예제)
 */
export async function redirectSystemPath({
  path,
}: {
  path: string;
  initial: boolean;
}): Promise<string> {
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
