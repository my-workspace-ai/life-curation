import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, Alert } from 'react-native';

import { Button } from '@/components/Button';
import { CheckCode, Field, FieldGroup, FriendErrorMessage, FriendScreen, FriendSection, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { checkNickname, describeFriendError, newlyConnected, NICKNAME_MAX, parseInviteCode, putJustConnected, type FriendError, type FriendState } from '@/lib/friends';
import { OVERLAP_CONSENT } from '@/lib/friendAlerts';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { useFriendWatch } from '@/lib/useFriendWatch';

/**
 * 초대 수락 (/friends/join?code=): 코드 확인 → 보이는 범위 안내 + 이름 → 수락 → 확인 숫자 → 연결.
 * 링크로 열어도 자동으로 수락하지 않는다. 코드는 이 화면에만 두고 저장하지 않는다.
 */
export default function JoinScreen() {
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const raw = Array.isArray(params.code) ? params.code[0] : params.code;
  return (
    <FriendScreen title="초대 코드 입력">
      <Join key={raw ?? ''} initialCode={parseInviteCode(raw ?? '')} />
    </FriendScreen>
  );
}

function Join({ initialCode }: { initialCode: string | null }) {
  const [text, setText] = useState(initialCode ?? '');
  const [invite, setInvite] = useState<{ code: string; nickname: string } | null>(null);
  const [name, setName] = useState('');
  const [accepted, setAccepted] = useState<{ id: string; nickname: string; checkCode: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const running = useRef(false);
  /** 수락한 뒤 확정을 기다리는 동안 비교할 앞 상태 */
  const before = useRef<FriendState | null>(null);
  const [connected, setConnected] = useState<{ id: string; nickname: string } | null>(null);

  /** 이 화면의 상태 요청은 하나뿐이라 바뀌지 않는다 */
  const turn = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useFriendWatch(accepted !== null && connected === null, turn, (next) => {
    // 먼저 수락한 다른 초대가 연결돼도 지금 알려 줄 숫자를 지우지 않는다
    const b = before.current;
    const friend = b ? newlyConnected({ ...b, waiting: b.waiting.filter((w) => w.id === accepted?.id) }, next) : null;
    before.current = next;
    if (!friend) return;
    haptic('success');
    AccessibilityInfo.announceForAccessibility(`${friend.nickname}님과 연결됐어요`);
    setConnected(friend);
  });

  const guard = useCallback(async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);

  /** 이미 수락했거나 연결한 초대를 다시 열었으면 친구 화면으로 잇는다. 다른 사람의 선택은 구분해 알리지 않는다 */
  const explain = useCallback(async (error: FriendError) => {
    const d = describeFriendError(error);
    const toFriends = [{ text: '닫기', style: 'cancel' as const }, { text: '친구 화면 보기', onPress: () => router.dismissTo('/friends') }];
    if (error === 'already_friends' || error === 'self_invite') return Alert.alert(d.title, d.message, toFriends);
    if (error === 'not_found') {
      const s = await friendsApi.state();
      if (!alive.current) return;
      if (s.ok && s.value.waiting.length > 0) return Alert.alert('확인을 기다리는 초대가 있어요', '이미 수락한 초대라면 친구 화면에서 숫자를 다시 볼 수 있어요. 아니라면 친구에게 새 초대를 부탁해 주세요.', toFriends);
      if (s.ok && s.value.friends.length > 0) return Alert.alert(d.title, '이미 연결한 초대라면 친구 화면에서 둘 다 찜한 곳을 볼 수 있어요. 아니라면 친구에게 새 초대를 부탁해 주세요.', toFriends);
    }
    alertFailure(d.title, d.message);
  }, []);

  const peek = useCallback(
    (code: string) =>
      guard(async () => {
        const r = await friendsApi.peekInvite(code);
        if (r.ok) {
          setInvite({ code, nickname: r.value });
          setSignedOut(false);
        } else if (r.error === 'auth') {
          setSignedOut(true);
        } else {
          await explain(r.error);
        }
      }),
    [guard, explain],
  );

  useEffect(() => {
    if (initialCode) void peek(initialCode);
    void friendsApi.state().then((r) => {
      if (!r.ok) return;
      before.current ??= r.value;
      if (r.value.profile) setName((n) => n || (r.value.profile?.nickname ?? ''));
    });
  }, [initialCode, peek]);

  const accept = () =>
    guard(async () => {
      const nickname = checkNickname(name);
      if (!invite || !nickname) return;
      const r = await friendsApi.acceptInvite(invite.code, nickname);
      if (r.ok) {
        haptic('success');
        // 방금 만든 대기를 앞 상태에 더해, 처음 물었을 때 이미 연결됐어도 알아본다
        const s = before.current;
        if (s) before.current = { ...s, waiting: [...s.waiting, r.value] };
        setAccepted(r.value);
      } else if (r.error === 'auth') {
        setSignedOut(true);
      } else {
        await explain(r.error);
        if (r.error === 'not_found' || r.error === 'self_invite' || r.error === 'already_friends') setInvite(null);
      }
    });

  if (connected) {
    return (
      <FriendSection title="연결됐어요">
        <Name>{`${connected.nickname}님과 연결됐어요`}</Name>
        <Muted>둘 다 찜한 곳이 있는지 바로 확인해 볼 수 있어요.</Muted>
        <Button
          label="둘 다 찜한 곳 보기"
          onPress={() => {
            putJustConnected(connected.id);
            router.replace(`/friends/${connected.id}`);
          }}
        />
      </FriendSection>
    );
  }

  if (accepted) {
    return (
      <FriendSection title="수락했어요">
        <Muted>{`이 숫자를 ${accepted.nickname}님에게 알려 주세요. 친구가 입력하면 연결돼요.`}</Muted>
        <CheckCode code={accepted.checkCode} />
        <Muted>이 화면을 켜 두면 연결될 때 바로 알 수 있어요. 닫아도 숫자는 친구 화면에서 다시 볼 수 있어요. 48시간 안에 연결하지 않으면 초대가 끝나요.</Muted>
        <Button label="친구 화면으로" variant="secondary" onPress={() => router.dismissTo('/friends')} />
      </FriendSection>
    );
  }

  // 초대 코드와 적던 이름을 둔 채 다시 로그인한다
  if (signedOut) return <FriendErrorMessage error="auth" onRetry={() => setSignedOut(false)} />;

  if (invite) {
    return (
      <>
        <FriendSection title="초대한 사람">
          <Name>{invite.nickname}</Name>
          <Muted>친구가 정한 이름이에요. 초대를 보낸 사람이 맞는지 확인해 주세요.</Muted>
        </FriendSection>
        <FriendSection title="연결하면">
          <Muted>서로에게 보이는 것: 둘 다 찜한 곳과 서로 정한 이름이에요.</Muted>
          <Muted>{OVERLAP_CONSENT}</Muted>
          <Muted>보이지 않는 것: 한쪽만 저장한 곳, 원본 영상, 메모, 다녀온 기록, 저장한 날짜, 직접 추가하거나 고친 곳이에요.</Muted>
          <Muted>언제든 연결을 끊거나 장소를 뺄 수 있어요. 이미 본 곳은 상대가 기억할 수 있어요.</Muted>
          <TextLink label="비교할 내 장소 먼저 보기" onPress={() => router.push('/friends/places')} />
        </FriendSection>
        <FriendSection title="친구에게 보일 내 이름">
          <Muted>한글, 영문, 숫자로 12자까지 쓸 수 있어요.</Muted>
          <FieldGroup>
            <Field value={name} onChangeText={setName} placeholder="예: 성수 탐험가" maxLength={NICKNAME_MAX} accessibilityLabel="친구에게 보일 내 이름" />
            <Button label="동의하고 수락" disabled={busy || !checkNickname(name)} onPress={() => void accept()} />
          </FieldGroup>
          <TextLink label="수락하지 않기" onPress={() => router.back()} />
        </FriendSection>
      </>
    );
  }

  const code = parseInviteCode(text);
  return (
    <FriendSection title="친구에게 받은 초대">
      <FieldGroup>
        <Field value={text} onChangeText={setText} placeholder="초대 글이나 코드를 붙여 넣어요" multiline autoCapitalize="characters" accessibilityLabel="초대 코드" />
        <Button label="확인" disabled={busy || !code} onPress={() => (code ? void peek(code) : undefined)} />
      </FieldGroup>
    </FriendSection>
  );
}
