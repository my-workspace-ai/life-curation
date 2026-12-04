import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { alertOfferKey, canOfferAlerts, parseAlertOffer, planOfferKey } from '@/lib/alertOffer';
import { friendPushFailure, isFriendPushOn, isFriendPushWanted, setFriendPush } from '@/lib/friendPush';
import { alertFailure, haptic } from '@/lib/haptics';
import { readNotificationPermission } from '@/lib/notifications';
import { refreshPlanReminders } from '@/lib/planReminderSync';
import { radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

import { PUSH_FAILURE } from './EveningAlertSetting';
import { Fine, LinkRow, Name, TextLink } from './FriendUi';

/** 앱이 켜져 있는 동안 먼저 권한 화면 (회원별). 답하지 않았어도 다른 화면에서 또 권하지 않는다 */
const offeredAt = new Map<string, string>();

/** 약속과 투표 알림을 권한다. 보기만 한 것은 권한 것으로 치지 않고, 닫거나 허용하지 않으면 이 기기에서 다시 권하지 않는다. key 에 회원 id 를 넣는다 */
export function AlertOffer({ userId, place, plan = false }: { userId: string; /** 권하는 화면 */ place: string; /** 날짜를 정한 약속의 화면. 약속 알림의 이유를 함께 적고, 아직 권한을 묻지 않았으면 앞서 닫았어도 한 번 권한다 */ plan?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);

  const remember = useCallback(async () => {
    try {
      await AsyncStorage.setItem(alertOfferKey(userId), JSON.stringify({ no: true }));
      if (plan) await AsyncStorage.setItem(planOfferKey(userId), JSON.stringify({ no: true }));
    } catch {
      // 저장하지 못하면 다음에 다시 권할 수 있다
    }
  }, [userId, plan]);

  useEffect(() => {
    alive.current = true;
    let sub: { remove: () => void } | null = null;
    if (Platform.OS === 'ios') {
      // 약속을 담은 뒤의 권한 창이나 휴대폰 설정에서 거부했으면 바로 감춘다
      sub = AppState.addEventListener('change', (s) => {
        if (s === 'active') void readNotificationPermission().then((p) => { if (alive.current && p === 'denied') setShow(false); }).catch(() => undefined);
      });
      void (async () => {
        const [raw, rawPlan, on, wanted, permission] = await Promise.all([AsyncStorage.getItem(alertOfferKey(userId)), AsyncStorage.getItem(planOfferKey(userId)), isFriendPushOn(), isFriendPushWanted(), readNotificationPermission()]);
        const asked = plan && permission === 'undetermined' && !parseAlertOffer(rawPlan).no;
        if ((offeredAt.get(userId) ?? place) !== place) return;
        if (!alive.current || !(asked || canOfferAlerts(parseAlertOffer(raw), { ios: true, on, wanted, denied: permission === 'denied' }))) return;
        offeredAt.set(userId, place);
        setShow(true);
      })().catch(() => undefined);
    }
    return () => {
      alive.current = false;
      sub?.remove();
    };
  }, [userId, place, plan]);

  if (!show) return null;

  const close = () => {
    setShow(false);
    void remember();
  };
  const turnOn = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const on = await setFriendPush(true);
      const permission = await readNotificationPermission();
      if (permission === 'granted') refreshPlanReminders();
      // 친구 알림을 등록하지 못해도 이 기기의 약속 알림은 켜졌다
      if (on || (plan && permission === 'granted')) {
        haptic('success');
        if (alive.current) setShow(false);
        return;
      }
      if (permission === 'denied') {
        await remember();
        if (alive.current) setShow(false);
      } else if (alive.current) {
        alertFailure(...PUSH_FAILURE[friendPushFailure() ?? 'other']);
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  };

  return (
    <View style={styles.box}>
      <Name>{plan ? '약속 전날과 당일에 알려 드릴까요?' : '약속과 투표를 받으면 알려 드릴까요?'}</Name>
      <Fine>{plan ? '친구가 보낸 약속과 투표, 겹친 곳을 알려 주는 저녁 알림도 함께 켜져요.' : '친구와 겹친 곳을 알려 주는 저녁 알림도 함께 켜져요.'}</Fine>
      <Button label={busy ? '켜는 중…' : '알림 켜기'} variant="secondary" onPress={() => void turnOn()} disabled={busy} />
      <LinkRow>
        <TextLink label="닫기" accessibilityLabel="알림 안내 닫기" disabled={busy} onPress={close} />
      </LinkRow>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    box: { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.lg, gap: spacing.sm },
  });
