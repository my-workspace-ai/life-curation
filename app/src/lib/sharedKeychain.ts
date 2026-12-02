/**
 * 공유 확장과 나눠 쓰는 키체인 (iOS App Group). 네이티브 연결부라 Node 테스트 대상이 아니다.
 * 순수 로직은 sharedSession.ts, 확장 쪽은 plugins/share-extension/ShareIntoViewController.swift (SharedKeychain).
 * 상수는 plugins/share-extension/constants.json 하나에서 읽는다 (확장 Info.plist 도 같은 파일에서 만든다).
 */
import * as SecureStore from 'expo-secure-store';

import shareConstants from '../../plugins/share-extension/constants.json';
import type { ShareConfig, SessionStorage } from './sharedSession';

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: shareConstants.keychainService,
  accessGroup: shareConstants.appGroupId,
  // 공유 확장은 잠금이 풀린 상태에서만 뜨지만, 첫 잠금 해제 뒤면 읽히게 둔다
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

export const sharedKeychain: SessionStorage = {
  getItem: (key) => SecureStore.getItemAsync(key, OPTIONS),
  setItem: (key, value) => SecureStore.setItemAsync(key, value, OPTIONS),
  removeItem: (key) => SecureStore.deleteItemAsync(key, OPTIONS),
};

/** 확장이 analyze 를 부를 때 쓸 주소·공개 키·세션 키. 앱이 켜질 때마다 같은 값으로 덮어쓴다 */
export async function publishShareConfig(config: ShareConfig): Promise<void> {
  try {
    await SecureStore.setItemAsync(shareConstants.configKey, JSON.stringify(config), OPTIONS);
  } catch (e) {
    console.log(`[shared-session] config write error=${e instanceof Error ? e.message : String(e)}`);
  }
}
