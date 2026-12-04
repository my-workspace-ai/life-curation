import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Switch, View } from 'react-native';

import { FriendSection, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { alertFailure } from '@/lib/haptics';
import { friendPushFailure, isFriendPushOn, isFriendPushWanted, setFriendPush, verifyFriendPush } from '@/lib/friendPush';
import type { PushFailure } from '@/lib/friendPushCore';
import { readNotificationPermission } from '@/lib/notifications';
import { spacing } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

export const PUSH_FAILURE: Record<PushFailure, [string, string]> = {
  offline: ['인터넷에 연결하지 못했어요', '연결을 확인하고 다시 켜 주세요.'],
  token: ['이 기기의 알림 주소를 받지 못했어요', '잠시 뒤 다시 켜 주세요.'],
  not_ready: ['아직 알림을 보낼 수 없어요', '준비가 끝난 뒤 다시 켜 주세요. 겹친 곳은 이 화면에서 볼 수 있어요.'],
  other: ['알림을 켜지 못했어요', '잠시 뒤 다시 켜 주세요. 겹친 곳은 이 화면에서 볼 수 있어요.'],
};

/** 약속과 저녁 알림 켜기. 등록과 권한 요청은 스위치를 켤 때만 하고 화면을 열면 서버에 실제로 등록돼 있는지 확인한다 */
export function EveningAlertSetting({ hasFriends }: { hasFriends: boolean }) {
  const { colors } = useTheme();
  const [on, setOn] = useState<boolean | null>(null);
  /** 직접 켰지만 지금은 켜져 있지 않을 수 있다 */
  const [wanted, setWanted] = useState(false);
  const [denied, setDenied] = useState(false);
  /** 켜거나 끄는 중이면 바꾸려는 값 */
  const [target, setTarget] = useState<boolean | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async (read: () => Promise<boolean>) => {
    const value = await read();
    const [want, permission] = [await isFriendPushWanted(), await readNotificationPermission()];
    if (!alive.current) return;
    setOn(value);
    setWanted(want);
    setDenied(permission === 'denied');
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
  // 친구가 없어도 켜 둔 알림은 끌 수 있다
  if (!hasFriends && on !== true && !wanted && target === null) return null;

  const change = async (value: boolean) => {
    setTarget(value);
    let result = false;
    try {
      result = await setFriendPush(value);
    } finally {
      if (alive.current) {
        setOn(result);
        setTarget(null);
      }
    }
    await refresh(async () => result);
    if (!alive.current) return;
    // 권한을 거부했으면 설정 앱이 열린다. 허용했는데도 등록하지 못했을 때만 알린다
    if (value && !result && (await readNotificationPermission()) === 'granted') {
      alertFailure(...PUSH_FAILURE[friendPushFailure() ?? 'other']);
    } else if (!value && result) {
      alertFailure('알림을 끄지 못했어요', '잠시 뒤 다시 꺼 주세요.');
    }
  };

  return (
    <FriendSection title="약속과 저녁 알림">
      <Name>약속과 겹친 곳 알리기</Name>
      <Muted>내가 먼저 저장해 둔 곳을 친구도 저장하면 저녁 7시에 한 번 알려 드려요. 목요일은 8시예요. 친구가 약속이나 투표를 보내면 바로 알려요. 밤 10시부터 아침 8시까지는 보내지 않아요. 잠금 화면에는 친구 이름과 장소 이름이 나오지 않아요.</Muted>
      {denied ? <Muted>휴대폰 설정에서 Life Curation 알림이 꺼져 있어요. 켜려면 설정에서 알림을 허용해 주세요.</Muted> : null}
      {wanted && on === false && target === null && !denied ? <Muted>켜 두었지만 지금은 알림을 보낼 수 없어요. 다시 보낼 수 있게 되면 저절로 켜져요.</Muted> : null}
      <Switch value={target ?? on === true} disabled={target !== null || on === null} onValueChange={(v) => void change(v)} trackColor={{ true: colors.accent, false: colors.surfaceMuted }} accessibilityLabel="약속과 저녁 알림" />
      {target !== null ? (
        <View accessible accessibilityLiveRegion="polite" accessibilityLabel={target ? '켜는 중이에요' : '끄는 중이에요'} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <ActivityIndicator color={colors.accent} />
          <Muted>{target ? '켜는 중이에요' : '끄는 중이에요'}</Muted>
        </View>
      ) : null}
      {wanted && on === false && target === null ? <TextLink label="알림 끄기" onPress={() => void change(false)} /> : null}
    </FriendSection>
  );
}
