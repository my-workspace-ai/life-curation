import { useCallback, useRef, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, StyleSheet, Switch, View } from 'react-native';

import { Button } from '@/components/Button';
import { ConnectRequests } from '@/components/friends/ConnectRequests';
import { EveningAlertSetting } from '@/components/friends/EveningAlertSetting';
import { InviteComposer, sendInvite } from '@/components/friends/InviteComposer';
import { CheckCode, Divider, Field, FieldGroup, FriendErrorMessage, FriendRow, FriendScreen, FriendSection, LinkRow, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { checkNickname, confirmedFriend, describeFriendError, freshFriends, friendRowLabel, hiddenState, newlyConnected, NICKNAME_MAX, nextRevealLabel, putJustConnected, refreshOrClear, waitingInviteNote, watchGain, type FriendError, type FriendState } from '@/lib/friends';
import { friendsApi, type FriendResult } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { useFriendWatch } from '@/lib/useFriendWatch';
import { spacing } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/**
 * 친구 (/friends): 확인할 일(새 연결·수락 확인) → 주 버튼 "친구 초대하기" → 친구 목록 → 더보기.
 * 더보기에는 초대 코드 입력, 수락을 기다리는 초대, 저녁 알림, 보이는 범위, 차단·지난 연결을 접어 둔다 (docs/product/ux-simplify.md 7-2절).
 * 확인 숫자는 빌드 8과 섞인 초대가 있을 때만 보인다.
 * 연결을 기다리는 동안 화면을 보고 있으면 수락과 확정을 스스로 확인한다 (useFriendWatch).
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
  const [composing, setComposing] = useState(false);
  /** 주 버튼(친구 초대하기)과 친구 목록 밖의 설정·관리를 펼쳤는지 */
  const [more, setMore] = useState(false);
  /** 기다리던 초대가 확정돼 방금 연결된 친구 */
  const [connected, setConnected] = useState<{ id: string; nickname: string } | null>(null);
  /** 방금 만든 초대 코드 (id별). 서버는 코드를 돌려주지 않으므로 이 화면에 있는 동안만 다시 보낼 수 있다 */
  const [codes, setCodes] = useState<Record<string, string>>({});
  const turn = useRef(0);
  /** 마지막으로 읽은 상태. 다시 불러오는 동안 화면을 비워도 연결됐는지 비교할 수 있게 남긴다 */
  const last = useRef<FriendState | null>(null);
  // busy 가 다시 그려지기 전의 두 번 누름까지 막는다
  const running = useRef(false);
  const visible = useRef(true);
  /** 연결돼 다른 화면으로 가는 중인 수락. 돌아올 때까지 다시 누르지 못하게 한다 */
  const moving = useRef<string | null>(null);
  /** 숫자를 보냈지만 응답을 받지 못한 수락과 그때의 상태 */
  const unsure = useRef<{ id: string; before: FriendState } | null>(null);

  const apply = useCallback((next: FriendState) => {
    const sent = unsure.current;
    const confirmed = sent ? confirmedFriend(sent.before, next, sent.id) : null;
    if (sent && !next.requests.some((r) => r.id === sent.id)) unsure.current = null;
    const friend = confirmed ?? (last.current ? newlyConnected(last.current, next) : null);
    const fresh = freshFriends(last.current, next);
    last.current = next;
    setState(next);
    if (fresh.length > 0) {
      haptic('success');
      AccessibilityInfo.announceForAccessibility(`${fresh[0].nickname} 님과 연결됐어요`);
    }
    if (friend) {
      setConnected(friend);
      haptic('success');
      AccessibilityInfo.announceForAccessibility(`${friend.nickname} 님과 연결됐어요`);
    } else {
      // 그사이 끊긴 친구의 안내를 남기지 않는다
      setConnected((c) => (c && next.friends.some((f) => f.id === c.id) ? c : null));
    }
  }, []);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    const r = await refreshOrClear(friendsApi.state(), () => {
      if (mine !== turn.current) return;
      setState(null);
      setError(null);
    });
    if (mine !== turn.current) return;
    if (r.ok) {
      apply(r.value);
      setError(null);
    } else {
      setError(r.error);
      // 확인하지 못한 목록을 남기지 않는다 (해제된 친구가 계속 보이지 않게)
      setState(null);
    }
  }, [apply]);

  const leaveScreen = useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []);
  const enterScreen = useCallback(() => {
    visible.current = true;
    const id = moving.current;
    if (id !== null) {
      moving.current = null;
      running.current = false;
      setBusy(false);
      setState((s) => s && { ...s, requests: s.requests.filter((r) => r.id !== id) });
    }
    void load();
  }, [load]);
  useForegroundFocus(enterScreen, leaveScreen);

  useFriendWatch(state !== null && (state.waiting.length > 0 || state.invites.length > 0), turn, (next) => {
    // 다른 동작의 결과를 덮어쓰지 않는다. 늘어난 것이 없으면 그리지 않는다 (거절한 순간이 드러나지 않게)
    if (running.current || !state || !watchGain(state, next)) return;
    turn.current += 1;
    apply(next);
  });

  /** onFail 이 true 를 돌려주면 실패를 알리지 않는다 */
  const run = async <T,>(action: () => Promise<FriendResult<T>>, onOk?: (value: T) => void, onFail?: (error: FriendError) => Promise<boolean>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const r = await action();
      if (r.ok) {
        onOk?.(r.value);
      } else if (!(await onFail?.(r.error))) {
        const d = describeFriendError(r.error);
        alertFailure(d.title, d.message);
      }
      if (moving.current === null) await load();
    } finally {
      if (moving.current === null) {
        running.current = false;
        setBusy(false);
      }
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

  const goConnected = (inviteId: string, pairId: string) => {
    haptic('success');
    // 처리하는 동안 화면을 떠났으면 이동하지 않는다
    if (!visible.current) return;
    unsure.current = null;
    moving.current = inviteId;
    putJustConnected(pairId);
    router.push(`/friends/${pairId}`);
  };

  const confirm = (id: string) => {
    const before = last.current;
    void run(
      () => friendsApi.confirmInvite(id, (checks[id] ?? '').trim()),
      (r) => {
        if (r.kind === 'connected') {
          goConnected(id, r.pairId);
        } else {
          alertFailure('숫자가 달라요', r.attemptsLeft > 0 ? `친구 화면의 숫자를 다시 확인해 주세요. ${r.attemptsLeft}번 더 입력할 수 있어요.` : '안전을 위해 이 초대를 끝냈어요. 새 초대를 보내 주세요.');
        }
      },
      // 응답만 잃고 연결됐을 수 있다
      async (error) => {
        if (!before || (error !== 'network' && error !== 'not_found')) return false;
        if (unsure.current?.id !== id) unsure.current = { id, before };
        const sent = unsure.current;
        const s = await friendsApi.state();
        const friend = s.ok ? confirmedFriend(sent.before, s.value, id) : null;
        if (friend) goConnected(id, friend.id);
        return friend !== null;
      },
    );
  };

  const cancelInvite = (id: string) =>
    Alert.alert('초대를 취소할까요?', '보낸 초대 링크와 코드를 더는 쓸 수 없어요. 되돌릴 수 없어요.', [
      { text: '닫기', style: 'cancel' },
      {
        text: '초대 취소',
        style: 'destructive',
        onPress: () => {
          // 확인하는 사이에 수락됐으면 거절이 되므로 취소하지 않는다
          if (last.current?.requests.some((r) => r.id === id)) return;
          void run(() => friendsApi.cancelInvite(id));
        },
      },
    ]);

  const block = (target: { pairId: string } | { inviteId: string }, nickname: string) =>
    Alert.alert(`${nickname} 님을 차단할까요?`, '서로 초대를 쓸 수 없어요. 상대에게 알리지 않아요.', [
      { text: '취소', style: 'cancel' },
      { text: '차단', style: 'destructive', onPress: () => void run(() => friendsApi.block(target)) },
    ]);

  /** 새로 연결된 사람을 모를 때: 끊거나 차단한다 */
  const stranger = (pairId: string, nickname: string) =>
    Alert.alert(`${nickname} 님을 모르나요?`, '연결을 끊으면 겹친 곳이 양쪽에서 바로 사라져요. 차단하면 서로 초대도 쓸 수 없어요. 상대에게 알리지 않아요.', [
      { text: '닫기', style: 'cancel' },
      { text: '연결 끊기', style: 'destructive', onPress: () => void run(() => friendsApi.disconnect(pairId), () => haptic('destructive')) },
      { text: '차단', style: 'destructive', onPress: () => void run(() => friendsApi.block({ pairId })) },
    ]);

  const openNew = (pairId: string) => {
    // 확인 표시는 화면을 옮기는 동안 남긴다. 실패하면 다음에 다시 보인다
    void friendsApi.ackFriends([pairId]);
    setState((s) => s && { ...s, friends: s.friends.map((f) => (f.id === pairId ? { ...f, isNew: false } : f)) });
    putJustConnected(pairId);
    router.push(`/friends/${pairId}`);
  };

  // 지금 보이지 않는 친구가 나중에 다시 보일 수 있다(계정 정지 해제). 이유를 구분하지 않고 완전히 끊을 수 있게 한다
  const endPast = (pairId: string, nickname: string) =>
    Alert.alert(`${nickname} 님과 완전히 끊을까요?`, '상대가 돌아와도 다시 연결되지 않아요. 이미 끊긴 연결이면 달라지는 것이 없어요.', [
      { text: '취소', style: 'cancel' },
      { text: '끊기', style: 'destructive', onPress: () => void run(() => friendsApi.disconnect(pairId), () => haptic('destructive')) },
    ]);

  if (error) return <FriendErrorMessage error={error} onRetry={() => void load()} />;
  if (!state) return <ActivityIndicator color={colors.accent} accessibilityLabel="친구 불러오는 중" />;

  const profile = state.profile;
  const nextLabel = nextRevealLabel(state.nextBatchAt);
  const hidden = hiddenState(profile);
  const moreLabel = state.invites.length > 0 ? `더보기 · 수락을 기다리는 초대 ${state.invites.length}개` : '더보기';
  const nameForm = (
    <>
      <Muted>한글, 영문, 숫자로 12자까지 쓸 수 있어요. 친구에게 이 이름만 보여요.</Muted>
      <FieldGroup>
        <Field value={name} onChangeText={setName} placeholder="예: 성수 탐험가" maxLength={NICKNAME_MAX} accessibilityLabel="친구에게 보일 이름" />
        <Button label="이름 저장" disabled={busy || !checkNickname(name)} onPress={() => saveName(profile?.paused ?? false)} />
      </FieldGroup>
    </>
  );

  return (
    <>
      <ConnectRequests state={state} onChanged={load} />

      <Muted>서로 동의한 친구와 둘 다 찜한 곳만 보여요. 각자의 나머지 목록은 보이지 않아요.</Muted>

      {state.friends
        .filter((f) => f.isNew)
        .map((f) => (
          <FriendSection key={f.id} title="새로 연결됐어요">
            <Name>{`${f.nickname} 님과 연결됐어요`}</Name>
            <Muted>내가 보낸 초대를 수락했어요.</Muted>
            <Button label="둘 다 찜한 곳 보기" disabled={busy} accessibilityLabel={`${f.nickname} 님과 둘 다 찜한 곳 보기`} onPress={() => openNew(f.id)} />
            <LinkRow>
              <TextLink disabled={busy} label="확인했어요" accessibilityLabel={`${f.nickname} 님 연결 확인했어요`} onPress={() => void run(() => friendsApi.ackFriends([f.id]))} />
              <TextLink disabled={busy} label="모르는 사람이에요" accessibilityLabel={`${f.nickname} 님, 모르는 사람이에요. 연결을 끊거나 차단해요`} onPress={() => stranger(f.id, f.nickname)} />
            </LinkRow>
          </FriendSection>
        ))}

      {connected ? (
        <FriendSection title="연결됐어요">
          <Name>{`${connected.nickname} 님과 연결됐어요`}</Name>
          <Muted>둘 다 찜한 곳이 있는지 바로 확인해 볼 수 있어요.</Muted>
          <Button
            label="둘 다 찜한 곳 보기"
            onPress={() => {
              setConnected(null);
              putJustConnected(connected.id);
              router.push(`/friends/${connected.id}`);
            }}
          />
        </FriendSection>
      ) : null}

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
            <Button label="연결하기" disabled={busy || (checks[r.id] ?? '').length !== 4} onPress={() => confirm(r.id)} accessibilityLabel={`${r.nickname} 님과 연결하기`} />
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
          <Muted>이 숫자를 친구에게 알려 주세요. 친구가 입력하면 연결돼요. 이 화면을 켜 두면 연결될 때 바로 알 수 있어요.</Muted>
          <CheckCode code={w.checkCode} />
          <LinkRow>
            <TextLink disabled={busy} label="수락 취소" accessibilityLabel={`${w.nickname} 초대 수락 취소`} onPress={() => void run(() => friendsApi.cancelInvite(w.id))} />
            <TextLink disabled={busy} label="차단" danger accessibilityLabel={`${w.nickname} 차단`} onPress={() => block({ inviteId: w.id }, w.nickname)} />
          </LinkRow>
        </FriendSection>
      ))}

      <FriendSection title="친구 연결">
        {composing ? (
          <>
            <InviteComposer
              profile={profile}
              onCreated={(v) => setCodes((c) => ({ ...c, [v.id]: v.code }))}
              onSent={() => {
                setComposing(false);
                void load();
              }}
            />
            <TextLink
              label="닫기"
              accessibilityLabel="초대 보내기 닫기"
              onPress={() => {
                setComposing(false);
                // 만들었지만 보내지 않은 초대를 목록에서 다시 보내거나 취소할 수 있게 한다
                void load();
              }}
            />
          </>
        ) : (
          <Button label="친구 초대하기" disabled={busy} onPress={() => setComposing(true)} />
        )}
      </FriendSection>

      {state.friends.length > 0 ? (
        <FriendSection title="둘 다 찜한 곳">
          {state.friends.map((f, i) => (
            <FriendList key={f.id} first={i === 0}>
              <FriendRow label={f.nickname} value={friendRowLabel(f.overlapCount, profile)} onPress={() => router.push(`/friends/${f.id}`)} />
            </FriendList>
          ))}
        </FriendSection>
      ) : null}

      <TextLink
        label={more ? '더보기 접기' : moreLabel}
        accessibilityLabel={more ? '더보기 접기' : `${moreLabel}. 초대 코드 입력, 보낸 초대, 알림, 보이는 범위`}
        onPress={() => setMore((m) => !m)}
      />

      {/* 접어도 내용은 그려 둔다. 저녁 알림이 화면을 열 때 등록 상태를 확인하고, 이름을 고치던 내용이 사라지지 않게 한다 */}
      <View style={more ? styles.more : styles.hidden}>
        <FriendSection title="초대">
          <FriendRow label="초대 코드 입력" value="초대 글이나 코드를 붙여 넣어요" onPress={() => router.push('/friends/join')} />
          {state.invites.map((i, n) => {
            const code = codes[i.id];
            const no = state.invites.length > 1 ? ` ${n + 1}` : '';
            return (
              <FriendList key={i.id} first={false}>
                <Name>{`친구의 수락을 기다려요${no}`}</Name>
                <Muted>{waitingInviteNote(i)}</Muted>
                <LinkRow>
                  {code ? <TextLink disabled={busy} label="초대 다시 보내기" accessibilityLabel={`초대${no} 다시 보내기`} onPress={() => void sendInvite(code)} /> : null}
                  <TextLink disabled={busy} label="초대 취소" accessibilityLabel={`초대${no} 취소`} onPress={() => cancelInvite(i.id)} />
                </LinkRow>
              </FriendList>
            );
          })}
        </FriendSection>

        <EveningAlertSetting hasFriends={state.friends.length > 0} />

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
              {hidden?.until ? <Muted>{`${hidden.until}부터 다시 보여요.`}</Muted> : null}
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
                <TextLink label={`${f.nickname} 완전히 끊기`} danger disabled={busy} onPress={() => endPast(f.id, f.nickname)} />
                <TextLink label={`${f.nickname} 차단`} danger disabled={busy} onPress={() => block({ pairId: f.id }, f.nickname)} />
              </LinkRow>
            ))}
          </FriendSection>
        ) : null}

      </View>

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

const styles = StyleSheet.create({
  more: { gap: spacing.xl },
  hidden: { display: 'none' },
});
