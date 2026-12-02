import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';

import { Button } from '@/components/Button';
import { CheckCode, Field, FieldGroup, FriendErrorMessage, FriendScreen, FriendSection, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { checkNickname, describeFriendError, NICKNAME_MAX, parseInviteCode } from '@/lib/friends';
import { OVERLAP_CONSENT } from '@/lib/friendAlerts';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';

/**
 * 초대 수락 (/friends/join?code=): 코드 확인 → 보이는 범위 안내 + 이름 → 수락 → 확인 숫자.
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
  const [accepted, setAccepted] = useState<{ nickname: string; checkCode: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const running = useRef(false);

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
          const d = describeFriendError(r.error);
          alertFailure(d.title, d.message);
        }
      }),
    [guard],
  );

  useEffect(() => {
    if (initialCode) void peek(initialCode);
    void friendsApi.state().then((r) => {
      if (r.ok && r.value.profile) setName((n) => n || (r.value.profile?.nickname ?? ''));
    });
  }, [initialCode, peek]);

  const accept = () =>
    guard(async () => {
      const nickname = checkNickname(name);
      if (!invite || !nickname) return;
      const r = await friendsApi.acceptInvite(invite.code, nickname);
      if (r.ok) {
        haptic('success');
        setAccepted(r.value);
      } else if (r.error === 'auth') {
        setSignedOut(true);
      } else {
        const d = describeFriendError(r.error);
        alertFailure(d.title, d.message);
        if (r.error === 'not_found' || r.error === 'self_invite' || r.error === 'already_friends') setInvite(null);
      }
    });

  if (accepted) {
    return (
      <FriendSection title="수락했어요">
        <Muted>{`이 숫자를 ${accepted.nickname}님에게 알려 주세요. 친구가 입력하면 연결돼요.`}</Muted>
        <CheckCode code={accepted.checkCode} />
        <Muted>숫자는 친구 화면에서 다시 볼 수 있어요. 48시간 안에 연결하지 않으면 초대가 끝나요.</Muted>
        <Button label="친구 화면으로" onPress={() => router.dismissTo('/friends')} />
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
