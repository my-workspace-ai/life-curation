import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import type { Session } from '@supabase/supabase-js';
import { AccessibilityInfo, Keyboard, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { displayNameOf } from '@/lib/auth';
import { connectName, describeConnectFailure, noConnect } from '@/lib/connect';
import { memberDeps } from '@/lib/connectApi';
import { connectOffers } from '@/lib/connectStore';
import { NICKNAME_MAX, suggestNickname, type FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { pollsClient, withPollsAuth } from '@/lib/polls';
import { againIfLost } from '@/lib/receivedPlans';
import { radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

import { Field, FieldGroup, Fine, LinkRow, Muted, Name, TextLink } from './FriendUi';

/** 링크로 담은 뒤 한 번, 약속을 보낸 사람과 연결할지 묻는다. 누를 때만 요청한다. key 에 회원 id 와 token 을 넣는다 */
export function ConnectOffer({ session, token, round, onFocus }: { session: Session; token: string; /** 다시 담을 때마다 올린다 */ round: number; onFocus: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const userId = session.user.id;
  const [step, setStep] = useState<'hidden' | 'ask' | 'sent'>('hidden');
  const [profile, setProfile] = useState<FriendState['profile']>(null);
  const [typed, setTyped] = useState(() => suggestNickname(displayNameOf(session)));
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  const visible = useRef(true);
  useFocusEffect(useCallback(() => {
    visible.current = true;
    return () => { visible.current = false; };
  }, []));

  useEffect(() => {
    alive.current = true;
    void (async () => {
      if (!(await connectOffers.has(userId, token))) return;
      const s = await friendsApi.state();
      // 이름을 정했는지 모르면 묻지 않는다. 다음에 열 때 다시 읽는다
      if (!alive.current || !s.ok) return;
      setProfile(s.value.profile);
      setStep('ask');
      void connectOffers.shown(userId, token);
    })();
    return () => { alive.current = false; };
  }, [userId, token, round]);

  if (step === 'hidden') return null;

  const nickname = connectName(profile, typed);
  const close = () => {
    connectOffers.done(userId, token);
    setStep('hidden');
  };
  const request = async () => {
    if (running.current || nickname === null) return;
    running.current = true;
    setBusy(true);
    // 다른 기기에서 정하거나 바꾼 이름을 화면의 이름으로 덮어쓰지 않는다
    const s = await friendsApi.state();
    const name = s.ok ? connectName(s.value.profile, typed) : null;
    if (name === null) {
      running.current = false;
      if (!alive.current) return;
      setBusy(false);
      if (visible.current) alertFailure('요청하지 못했어요', '인터넷 연결을 확인하고 다시 눌러 주세요.');
      return;
    }
    if (alive.current && s.ok) setProfile(s.value.profile);
    const r = await againIfLost(() => withPollsAuth((t) => pollsClient.connectRequest(token, name, t), memberDeps(userId)));
    running.current = false;
    if (r.ok) connectOffers.done(userId, token);
    if (!alive.current) return;
    setBusy(false);
    if (r.ok) {
      Keyboard.dismiss();
      setStep('sent');
      if (visible.current) {
        haptic('success');
        AccessibilityInfo.announceForAccessibility(SENT);
      }
      return;
    }
    if (r.error.code === 'NOT_FOUND' || (r.error.code !== 'BAD_REQUEST' && noConnect(r))) close();
    if (!visible.current) return;
    const d = describeConnectFailure(r, 'request');
    alertFailure(d.title, d.message);
  };

  return (
    <View style={styles.box}>
      {step === 'sent' ? <Muted>{SENT}</Muted> : (
        <>
          <Name>약속을 보낸 사람과 연결할까요?</Name>
          <Muted>상대가 수락하면 둘 다 찜한 곳이 서로 보여요.</Muted>
          <FieldGroup>
            {profile ? <Fine>{`친구에게 보일 이름: ${profile.nickname}`}</Fine> : (
              <>
                <Fine>친구에게 보일 이름이에요. 한글, 영문, 숫자로 12자까지 쓸 수 있어요.</Fine>
                <Field value={typed} onChangeText={setTyped} onFocus={onFocus} placeholder="예: 성수 탐험가" maxLength={NICKNAME_MAX} editable={!busy} accessibilityLabel="친구에게 보일 이름" />
              </>
            )}
            <Button label={busy ? '요청하는 중…' : '연결 요청'} variant="secondary" disabled={busy || nickname === null} accessibilityHint="약속을 보낸 사람에게 연결을 요청해요" onPress={() => void request()} />
          </FieldGroup>
          <LinkRow><TextLink label="괜찮아요" accessibilityLabel="괜찮아요, 연결을 요청하지 않기" disabled={busy} onPress={close} /></LinkRow>
        </>
      )}
    </View>
  );
}

const SENT = '요청했어요. 상대가 수락하면 친구로 보여요.';

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    box: { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.lg, gap: spacing.sm },
  });
