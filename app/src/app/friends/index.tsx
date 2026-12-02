import { useCallback, useRef, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, Alert, Share, Switch } from 'react-native';

import { Button } from '@/components/Button';
import { EveningAlertSetting } from '@/components/friends/EveningAlertSetting';
import { CheckCode, Divider, Field, FieldGroup, FriendRow, FriendScreen, FriendSection, LinkRow, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { Message } from '@/components/Message';
import { checkNickname, describeFriendError, inviteMessage, mondayLabel, mutualLabel, NICKNAME_MAX, nextRevealLabel, refreshOrClear, type FriendError, type FriendState } from '@/lib/friends';
import { OVERLAP_CONSENT } from '@/lib/friendAlerts';
import { friendsApi, type FriendResult } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { useTheme } from '@/theme/useTheme';

/**
 * 친구 (/friends): 이름 정하기 → 초대 보내기·코드 입력 → 받은 수락 확정 → 친구 목록.
 * 상대가 끊거나 막은 사실은 알리지 않는다. 목록에서 보이지 않을 뿐이다.
 */
export default function FriendsScreen() {
  return (
    <FriendScreen title="친구">
      <Friends />
    </FriendScreen>
  );
}

function Friends() {
  const { colors } = useTheme();
  const [state, setState] = useState<FriendState | null>(null);
  const [error, setError] = useState<FriendError | null>(null);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);
  // busy 가 다시 그려지기 전의 두 번 누름까지 막는다
  const running = useRef(false);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    const r = await refreshOrClear(friendsApi.state(), () => {
      if (mine !== turn.current) return;
      setState(null);
      setError(null);
    });
    if (mine !== turn.current) return;
    if (r.ok) {
      setState(r.value);
      setError(null);
    } else {
      setError(r.error);
      // 확인하지 못한 목록을 남기지 않는다 (해제된 친구가 계속 보이지 않게)
      setState(null);
    }
  }, []);

  const leaveScreen = useCallback(() => {
    turn.current += 1;
  }, []);
  useForegroundFocus(load, leaveScreen);

  const run = async <T,>(action: () => Promise<FriendResult<T>>, onOk?: (value: T) => void) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const r = await action();
      if (r.ok) {
        onOk?.(r.value);
      } else {
        const d = describeFriendError(r.error);
        alertFailure(d.title, d.message);
      }
      await load();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const saveName = (paused: boolean) => {
    const nickname = checkNickname(name);
    if (!nickname) {
      const d = describeFriendError('bad_request');
      alertFailure(d.title, d.message);
      return;
    }
    void run(
      () => friendsApi.setProfile(nickname, paused),
      () => setRenaming(false),
    );
  };

  const invite = () => {
    Alert.alert('친구를 초대할까요?', '연결하면 두 사람의 저장한 곳을 비교하고 둘 다 찜한 곳만 서로 보여 줘요. 한쪽만 저장한 곳은 보이지 않아요. ' + OVERLAP_CONSENT, [
      { text: '취소', style: 'cancel' },
      {
        text: '초대 만들기',
        onPress: () =>
          void run(friendsApi.createInvite, (v) => {
            Share.share({ message: inviteMessage(v.code) }).catch(() => undefined);
          }),
      },
    ]);
  };

  const confirm = (id: string) =>
    void run(
      () => friendsApi.confirmInvite(id, (checks[id] ?? '').trim()),
      (r) => {
        if (r.kind === 'connected') {
          haptic('success');
          router.push(`/friends/${r.pairId}`);
        } else {
          alertFailure('숫자가 달라요', r.attemptsLeft > 0 ? `친구 화면의 숫자를 다시 확인해 주세요. ${r.attemptsLeft}번 더 입력할 수 있어요.` : '안전을 위해 이 초대를 끝냈어요. 새 초대를 보내 주세요.');
        }
      },
    );

  const block = (target: { pairId: string } | { inviteId: string }, nickname: string) =>
    Alert.alert(`${nickname}님을 차단할까요?`, '서로 초대를 쓸 수 없어요. 상대에게 알리지 않아요.', [
      { text: '취소', style: 'cancel' },
      { text: '차단', style: 'destructive', onPress: () => void run(() => friendsApi.block(target)) },
    ]);

  // 지금 보이지 않는 친구가 나중에 다시 보일 수 있다(계정 정지 해제). 이유를 구분하지 않고 완전히 끊을 수 있게 한다
  const endPast = (pairId: string, nickname: string) =>
    Alert.alert(`${nickname}님과 완전히 끊을까요?`, '상대가 돌아와도 다시 연결되지 않아요. 이미 끊긴 연결이면 달라지는 것이 없어요.', [
      { text: '취소', style: 'cancel' },
      { text: '끊기', style: 'destructive', onPress: () => void run(() => friendsApi.disconnect(pairId), () => haptic('destructive')) },
    ]);

  if (error) {
    const d = describeFriendError(error);
    return (
      <Message tone="error" title={d.title} body={d.message}>
        <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
      </Message>
    );
  }
  if (!state) return <ActivityIndicator color={colors.accent} accessibilityLabel="친구 불러오는 중" />;

  const profile = state.profile;
  const nextLabel = nextRevealLabel(state.nextBatchAt);
  const resume = mondayLabel(profile?.hiddenUntil ?? null);
  const nameForm = (
    <FieldGroup>
      <Field value={name} onChangeText={setName} placeholder="예: 성수 탐험가" maxLength={NICKNAME_MAX} accessibilityLabel="친구에게 보일 이름" />
      <Muted>한글, 영문, 숫자로 12자까지 쓸 수 있어요. 카카오 이름은 보이지 않아요.</Muted>
      <Button label="이름 저장" disabled={busy || !checkNickname(name)} onPress={() => saveName(profile?.paused ?? false)} />
    </FieldGroup>
  );

  return (
    <>
      <Muted>서로 동의한 친구와 둘 다 찜한 곳만 보여요. 각자의 나머지 목록은 보이지 않아요.</Muted>

      {profile === null ? <FriendSection title="친구에게 보일 이름">{nameForm}</FriendSection> : null}

      {state.requests.map((r) => (
        <FriendSection key={r.id} title="초대를 수락했어요">
          <Name>{r.nickname}</Name>
          <Muted>내가 초대한 친구가 맞는지 확인해 주세요. 친구 화면에 보이는 숫자 네 자리를 직접 물어보고 입력하면 연결돼요.</Muted>
          <FieldGroup>
            <Field
              value={checks[r.id] ?? ''}
              onChangeText={(t) => setChecks((c) => ({ ...c, [r.id]: t.replace(/[^0-9]/g, '') }))}
              placeholder="숫자 네 자리"
              keyboardType="number-pad"
              maxLength={4}
              accessibilityLabel={`${r.nickname} 확인 숫자`}
            />
            <Button label="연결하기" disabled={busy || (checks[r.id] ?? '').length !== 4} onPress={() => confirm(r.id)} accessibilityLabel={`${r.nickname}님과 연결하기`} />
          </FieldGroup>
          <LinkRow>
            <TextLink disabled={busy} label="모르는 사람이에요" accessibilityLabel={`${r.nickname}, 모르는 사람이에요. 수락 거절`} onPress={() => void run(() => friendsApi.cancelInvite(r.id))} />
            <TextLink disabled={busy} label="차단" danger accessibilityLabel={`${r.nickname} 차단`} onPress={() => block({ inviteId: r.id }, r.nickname)} />
          </LinkRow>
        </FriendSection>
      ))}

      {state.waiting.map((w) => (
        <FriendSection key={w.id} title="친구의 확인을 기다려요">
          <Name>{w.nickname}</Name>
          <Muted>이 숫자를 친구에게 알려 주세요. 친구가 입력하면 연결돼요.</Muted>
          <CheckCode code={w.checkCode} />
          <LinkRow>
            <TextLink disabled={busy} label="수락 취소" accessibilityLabel={`${w.nickname} 초대 수락 취소`} onPress={() => void run(() => friendsApi.cancelInvite(w.id))} />
            <TextLink disabled={busy} label="차단" danger accessibilityLabel={`${w.nickname} 차단`} onPress={() => block({ inviteId: w.id }, w.nickname)} />
          </LinkRow>
        </FriendSection>
      ))}

      {state.friends.length > 0 ? (
        <FriendSection title="둘 다 찜한 곳">
          {state.friends.map((f, i) => (
            <FriendList key={f.id} first={i === 0}>
              <FriendRow label={f.nickname} value={mutualLabel(f.overlapCount)} onPress={() => router.push(`/friends/${f.id}`)} />
            </FriendList>
          ))}
        </FriendSection>
      ) : null}

      <EveningAlertSetting hasFriends={state.friends.length > 0} />

      {profile ? (
        <FriendSection title="친구 연결">
          <Button label="친구 초대하기" disabled={busy} onPress={invite} />
          {state.invites.map((i, n) => (
            <TextLink disabled={busy} key={i.id} label={`열어 둔 초대 ${n + 1} 취소`} onPress={() => void run(() => friendsApi.cancelInvite(i.id))} />
          ))}
          <Divider />
          <FriendRow label="초대 코드 입력" value="친구에게 받은 초대를 붙여 넣어요" onPress={() => router.push('/friends/join')} />
        </FriendSection>
      ) : (
        <FriendSection title="초대를 받았나요?">
          <FriendRow label="초대 코드 입력" value="친구에게 받은 초대를 붙여 넣어요" onPress={() => router.push('/friends/join')} />
        </FriendSection>
      )}

      <FriendSection title="보이는 범위">
        <FriendRow label="비교할 내 장소" value="보이고 싶지 않은 곳을 뺄 수 있어요" onPress={() => router.push('/friends/places')} />
        {profile ? (
          <>
            <Divider />
            {renaming ? (
              <>
                {nameForm}
                <TextLink label="이름 바꾸기 취소" disabled={busy} onPress={() => setRenaming(false)} />
              </>
            ) : (
              <FriendRow
                label="내 이름"
                value={profile.nickname}
                hint="친구에게 보이는 이름을 바꿔요"
                onPress={() => {
                  setName(profile.nickname);
                  setRenaming(true);
                }}
              />
            )}
            <Divider />
            <Name>둘 다 찜한 곳 잠시 숨기기</Name>
            <Muted>켜면 모든 친구와 서로 찜한 곳이 보이지 않아요. 친구 목록에는 그대로 있고 알리지 않아요. 꺼도 다음 월요일부터 다시 보여요.</Muted>
            {resume ? <Muted>{`${resume}부터 다시 보여요.`}</Muted> : null}
            <Switch
              value={profile.paused}
              disabled={busy}
              onValueChange={(v) => void run(() => friendsApi.setProfile(profile.nickname, v))}
              trackColor={{ true: colors.accent, false: colors.surfaceMuted }}
              accessibilityLabel="둘 다 찜한 곳 잠시 숨기기"
            />
          </>
        ) : null}
      </FriendSection>

      {state.blocks.length > 0 ? (
        <FriendSection title="차단한 사람">
          {state.blocks.map((b) => (
            <TextLink disabled={busy} key={b.id} label={`${b.nickname} 차단 풀기`} onPress={() => void run(() => friendsApi.unblock(b.id))} />
          ))}
        </FriendSection>
      ) : null}

      {state.past.length > 0 ? (
        <FriendSection title="지난 연결">
          <Muted>지금은 보이지 않는 친구예요. 다시 연결하려면 새로 초대해요.</Muted>
          {state.past.map((f) => (
            <LinkRow key={f.id}>
              <TextLink label={`${f.nickname} 완전히 끊기`} disabled={busy} onPress={() => endPast(f.id, f.nickname)} />
              <TextLink label={`${f.nickname} 차단`} danger disabled={busy} onPress={() => block({ pairId: f.id }, f.nickname)} />
            </LinkRow>
          ))}
        </FriendSection>
      ) : null}

      {nextLabel && state.friends.length > 0 ? <Muted>{`새로 저장한 곳은 저장할 때, 전에 저장한 곳은 매주 월요일에 조금씩 확인해요. ${nextLabel}.`}</Muted> : null}
    </>
  );
}

function FriendList({ first, children }: { first: boolean; children: ReactNode }) {
  return (
    <>
      {first ? null : <Divider />}
      {children}
    </>
  );
}
