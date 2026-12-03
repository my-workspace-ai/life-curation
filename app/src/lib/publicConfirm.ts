import { Alert } from 'react-native';

/** 직접 추가하거나 고친 곳은 집 주소일 수 있어 이름을 보여 주고 묻는다 */
export function confirmPublic(names: readonly string[]): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      '이 장소를 공개해도 될까요?',
      `직접 추가하거나 고친 곳: ${names.join(', ')}\n\n링크를 가진 사람은 이름과 주소를 볼 수 있으니 집이나 회사 주소라면 빼 주세요.`,
      [{ text: '돌아가기', style: 'cancel', onPress: () => resolve(false) }, { text: '공개하고 보내기', onPress: () => resolve(true) }],
      { onDismiss: () => resolve(false) },
    ),
  );
}
