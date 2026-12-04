import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Switch, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { OVERLAP_CONSENT } from '@/lib/friendAlerts';
import { checkNickname, describeFriendError, inviteMessage, NICKNAME_MAX, type FriendState, type InviteCandidate } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { prePicked } from '@/lib/onboarding';
import { shareText } from '@/lib/pollShare';
import { readSamplePlaceIds } from '@/lib/samplePlaces';
import { fontSize, fontWeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

import { Field, FieldGroup, Fine, Muted, TextLink } from './FriendUi';
import { PlacePicks } from './PlacePicks';

/** 공유 창을 연다. 닫았으면 false */
export const sendInvite = (code: string): Promise<boolean> => shareText(inviteMessage(code));

/**
 * 초대 보내기 확인: 최근 저장한 곳이 채워져 있고 "보내기" 하나로 초대를 만들어 공유 창을 연다.
 * 공유 창을 닫았으면 보낸 것으로 보지 않고 같은 초대를 다시 보내게 한다.
 * 이름은 정한 적이 없을 때만 묻는다. 초대를 만든 것이 연결에 동의한 것이므로 보이는 범위를 함께 적는다.
 */
export function InviteComposer({ profile, onCreated, onSent, onCancelled }: { profile: FriendState['profile']; onCreated?: (invite: { id: string; code: string }) => void; onSent: () => void; /** 초대는 만들었지만 공유 창을 닫았다 */ onCancelled?: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [candidates, setCandidates] = useState<InviteCandidate[] | null>(null);
  /** 장소를 읽지 못했다. 장소 없이 보낼 수 있다 */
  const [failed, setFailed] = useState(false);
  /** 확인 숫자를 사용하는 서버 */
  const [legacy, setLegacy] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [withPlaces, setWithPlaces] = useState(true);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 만들었지만 보내지 않은 초대. 함께 보낼 곳은 이미 정해졌다 */
  const [unsent, setUnsent] = useState<string | null>(null);
  const running = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setFailed(false);
    const [r, samples] = await Promise.all([friendsApi.inviteCandidates(), readSamplePlaceIds()]);
    if (!alive.current) return;
    setCandidates(r.ok ? r.value : []);
    setPicked(prePicked(r.ok ? r.value.map((c) => c.placeId) : [], samples));
    setLegacy(!r.ok && r.error === 'not_ready');
    setFailed(!r.ok && r.error !== 'not_ready');
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // 카카오 이름은 실명일 수 있어 채우지 않는다
  const nickname = name ?? '';
  const chosen = withPlaces ? (candidates ?? []).filter((c) => picked.has(c.placeId)).map((c) => c.placeId) : [];

  const send = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      if (unsent !== null) {
        if (await sendInvite(unsent)) {
          setUnsent(null);
          onSent();
        } else onCancelled?.();
        return;
      }
      if (profile === null) {
        const mine = checkNickname(nickname);
        if (!mine) return;
        const r = await friendsApi.setProfile(mine, false);
        if (!r.ok) {
          const d = describeFriendError(r.error);
          alertFailure(d.title, d.message);
          return;
        }
      }
      const r = await friendsApi.createInvite(chosen);
      if (!r.ok) {
        const d = describeFriendError(r.error);
        alertFailure(d.title, d.message);
        return;
      }
      haptic('success');
      onCreated?.(r.value);
      // 만든 초대는 남으므로 화면을 떠났으면 공유 창을 열지 않는다
      if (!alive.current) return;
      setUnsent(r.value.code);
      if (await sendInvite(r.value.code)) {
        setUnsent(null);
        onSent();
      } else onCancelled?.();
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  };

  if (unsent !== null && !busy) {
    return (
      <>
        <Muted>초대를 만들었지만 아직 보내지 않았어요.</Muted>
        <Button label="다시 보내기" onPress={() => void send()} accessibilityHint="같은 초대를 카카오톡 같은 앱으로 보내요" />
      </>
    );
  }
  if (candidates === null) return <ActivityIndicator color={colors.accent} accessibilityLabel="함께 보낼 곳 불러오는 중" />;

  return (
    <>
      {candidates.length > 0 ? (
        <>
          <View style={styles.head}>
            <Text style={styles.headText}>내가 찜한 곳 함께 보내기</Text>
            <Switch value={withPlaces} disabled={busy} onValueChange={setWithPlaces} trackColor={{ true: colors.accent, false: colors.surfaceMuted }} accessibilityLabel="내가 찜한 곳 함께 보내기" />
          </View>
          {withPlaces ? (
            <PlacePicks
              items={candidates.map((c) => ({ key: c.placeId, name: c.placeName, detail: c.detail }))}
              picked={picked}
              disabled={busy}
              onToggle={(k) =>
                setPicked((s) => {
                  const next = new Set(s);
                  if (!next.delete(k)) next.add(k);
                  return next;
                })
              }
            />
          ) : null}
        </>
      ) : null}
      {failed ? <TextLink label="함께 보낼 곳 다시 불러오기" disabled={busy} onPress={() => void load()} /> : null}
      <FieldGroup>
        {profile === null ? (
          <>
            <Muted>친구에게 보일 이름</Muted>
            <Field value={nickname} onChangeText={setName} placeholder="예: 성수 탐험가" maxLength={NICKNAME_MAX} accessibilityLabel="친구에게 보일 이름" />
          </>
        ) : null}
        <Button label={busy ? '초대 만드는 중…' : '보내기'} disabled={busy || (profile === null && !checkNickname(nickname))} onPress={() => void send()} accessibilityHint="초대를 만들고 카카오톡 같은 앱으로 보내요" />
      </FieldGroup>
      {profile === null ? <Fine>이름은 한글, 영문, 숫자로 12자까지예요. 나중에 바꿀 수 있어요.</Fine> : null}
      <Muted>
        {legacy
          ? '48시간 동안 한 사람이 쓸 수 있어요. 친구가 수락하면 확인 숫자를 물어보고 연결해요.'
          : `링크를 가진 사람은 48시간 동안 ${chosen.length > 0 ? '이 장소들과 친구용 이름' : '친구용 이름'}을 볼 수 있어요. 먼저 수락한 한 명과 바로 연결되니 여러 명이 있는 방에는 보내지 마세요.`}
      </Muted>
      <Fine>{`연결하면 둘 다 찜한 곳과 서로 정한 이름이 보여요. ${OVERLAP_CONSENT}`}</Fine>
    </>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
    headText: { flex: 1, fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
  });
