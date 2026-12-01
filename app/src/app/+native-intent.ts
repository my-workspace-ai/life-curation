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
      return '/handle-share';
    }
    return path;
  } catch {
    // 상대 경로 등 URL로 파싱되지 않는 값은 그대로 라우터에 맡긴다
    return path;
  }
}
