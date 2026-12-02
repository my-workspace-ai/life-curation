import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, Switch } from 'react-native';

import { FriendSection, Muted, Name } from '@/components/friends/FriendUi';
import { alertFailure } from '@/lib/haptics';
import { isFriendPushOn, setFriendPush, verifyFriendPush } from '@/lib/friendPush';
import { readNotificationPermission } from '@/lib/notifications';
import { useTheme } from '@/theme/useTheme';

/** 저녁 알림 켜기. 등록과 권한 요청은 스위치를 켤 때만 하고 화면을 열면 서버에 실제로 등록돼 있는지 확인한다 */
export function EveningAlertSetting() {
  const { colors } = useTheme();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const refresh = useCallback(async (read: () => Promise<boolean>) => {
    const value = await read();
    if (alive.current) setOn(value);
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh(verifyFriendPush);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void refresh(isFriendPushOn);
    });
    return () => {
      alive.current = false;
      sub.remove();
    };
  }, [refresh]);

  if (Platform.OS !== 'ios') return null;

  const change = async (value: boolean) => {
    setBusy(true);
    let result = false;
    try {
      result = await setFriendPush(value);
    } finally {
      if (alive.current) {
        setOn(result);
        setBusy(false);
      }
    }
    if (!alive.current) return;
    // 권한을 거부했으면 설정 앱이 열린다. 허용했는데도 등록하지 못했을 때만 알린다
    if (value && !result && (await readNotificationPermission()) === 'granted') {
      alertFailure('지금은 켤 수 없어요', '서버나 앱 업데이트가 끝나면 쓸 수 있어요. 겹친 곳은 이 화면에서 볼 수 있어요.');
    }
  };

  return (
    <FriendSection title="저녁 알림">
      <Name>겹친 곳을 저녁에 모아 알리기</Name>
      <Muted>내가 먼저 저장해 둔 곳을 친구도 저장하면 저녁 7시에 한 번 알려 드려요. 목요일은 8시예요. 잠금 화면에는 친구 이름과 장소 이름이 나오지 않아요.</Muted>
      <Switch value={on === true} disabled={busy || on === null} onValueChange={(v) => void change(v)} trackColor={{ true: colors.accent, false: colors.surfaceMuted }} accessibilityLabel="겹친 곳 저녁 알림" />
    </FriendSection>
  );
}
