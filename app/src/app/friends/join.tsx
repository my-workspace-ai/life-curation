import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, Keyboard } from 'react-native';

import { Button } from '@/components/Button';
import { FriendLogin } from '@/components/friends/FriendLogin';
import { CheckCode, Field, FieldGroup, Fine, FriendErrorMessage, FriendScreen, FriendSection, Muted, Name, TextLink, useFriendScrollTop } from '@/components/friends/FriendUi';
import { PlacePicks } from '@/components/friends/PlacePicks';
import { Message } from '@/components/Message';
import { displayNameOf, useSession } from '@/lib/auth';
import { checkNickname, describeFriendError, newlyConnected, NICKNAME_MAX, parseInviteCode, putJustConnected, suggestNickname, type FriendError, type FriendState, type InvitePeek, type InvitePlace } from '@/lib/friends';
import { OVERLAP_CONSENT } from '@/lib/friendAlerts';
import { friendsApi, readPublicInvite } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { clearLoginReturn, putLoginReturn, wizardActive } from '@/lib/onboardingFlow';
import { markOnboardingDone } from '@/lib/onboardingStorage';
import { joinTarget, receivedRoute } from '@/lib/receivedPlans';
import { useFriendWatch } from '@/lib/useFriendWatch';
import { useTheme } from '@/theme/useTheme';

/**
 * 초대 수락 (/friends/join?code=): 누구의 초대인지와 붙인 장소 → "동의하고 같이 가기" 한 번 → 둘 다 찜한 곳.
 * 링크로 열어도 자동으로 수락하지 않는다. 코드는 이 화면에만 두고 저장하지 않는다.
 * 로그인하지 않았으면 같은 화면에서 로그인하고 이어 간다. 빌드 8이 만든 초대면 확인 숫자 화면을 보여 준다.
 */
export default function JoinScreen() {
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const raw = Array.isArray(params.code) ? params.code[0] : params.code;
  const code = parseInviteCode(raw ?? '');
  return (
    <FriendScreen title={code ? '친구의 초대' : '초대 코드 입력'} signedOut={code ? <SignedOut key={code} code={code} /> : undefined}>
      <Join key={raw ?? ''} initialCode={code} />
    </FriendScreen>
  );
}

const placeItems = (places: readonly InvitePlace[]) => places.map((p) => ({ key: String(p.position), name: p.placeName, detail: p.detail }));

/** 로그인하기 전. 초대한 사람과 장소를 읽지 못하면 무엇을 하는 초대인지만 알려 준다 */
function SignedOut({ code }: { code: string }) {
  const { colors } = useTheme();
  const [invite, setInvite] = useState<{ nickname: string; places: InvitePlace[] } | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void readPublicInvite(code).then((v) => {
      if (alive) setInvite(v);
    });
    return () => {
      alive = false;
    };
  }, [code]);
  useEffect(() => {
    const path = `/friends/join?code=${code}`;
    putLoginReturn(path);
    return () => clearLoginReturn(path);
  }, [code]);

  return (
    <>
      {invite === undefined ? (
        <ActivityIndicator color={colors.accent} accessibilityLabel="초대 불러오는 중" />
      ) : invite ? (
        <FriendSection title="친구의 초대">
          <Name>{`${invite.nickname} 님이 찜한 곳`}</Name>
          {invite.places.map((p) => (
            <Muted key={p.position}>{p.detail ? `${p.placeName} · ${p.detail}` : p.placeName}</Muted>
          ))}
        </FriendSection>
      ) : (
        <FriendSection title="친구의 초대">
          <Name>시들기 전에, 같이 가요</Name>
          <Muted>영상에서 본 곳을 저장하고, 친구와 똑같이 찜한 곳을 찾아 함께 가는 앱이에요.</Muted>
        </FriendSection>
      )}
      <FriendLogin label="카카오로 시작하고 이어 가기" />
      <Fine>로그인하면 이 초대로 돌아와요. 수락하기 전에는 연결되지 않아요.</Fine>
    </>
  );
}

/** 연결된 친구의 화면으로 간다. 초대로 처음 연 사람에게 소개 마법사를 다시 보여 주지 않는다 */
function openConnected(pairId: string) {
  void markOnboardingDone();
  putJustConnected(pairId);
  if (wizardActive()) {
    router.dismissTo('/');
    router.push(`/friends/${pairId}`);
  } else {
    router.replace(`/friends/${pairId}`);
  }
}

function Join({ initialCode }: { initialCode: string | null }) {
  const { colors } = useTheme();
  const session = useSession();
  const [text, setText] = useState(initialCode ?? '');
  const [invite, setInvite] = useState<(InvitePeek & { code: string }) | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** 직접 적은 이름. null 이면 카카오 닉네임을 채운다 */
  const [name, setName] = useState<string | null>(null);
  /** 이미 정한 이름. undefined 면 아직 모른다 */
  const [profileName, setProfileName] = useState<string | null | undefined>(undefined);
  const [problem, setProblem] = useState<{ title: string; message: string; friends: boolean; retry: boolean } | null>(null);
  const [accepted, setAccepted] = useState<{ id: string; nickname: string; checkCode: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const running = useRef(false);
  /** 수락한 뒤 확정을 기다리는 동안 비교할 앞 상태 */
  const before = useRef<FriendState | null>(null);
  const [connected, setConnected] = useState<{ id: string; nickname: string } | null>(null);
  const nickname = name ?? (session ? suggestNickname(displayNameOf(session)) : '');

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
    AccessibilityInfo.announceForAccessibility(`${friend.nickname} 님과 연결됐어요`);
    setConnected(friend);
  });

  // 긴 동의 화면 아래에서 눌러도 확인 숫자가 보이게 한다
  const scrollTop = useFriendScrollTop();
  const step = connected ? 2 : accepted ? 1 : 0;
  useEffect(() => {
    if (step === 0) return;
    Keyboard.dismiss();
    scrollTop();
  }, [step, scrollTop]);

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
    const show = (title: string, message: string, friends: boolean) => setProblem({ title, message, friends, retry: error === 'network' });
    if (error === 'already_friends' || error === 'self_invite') return show(d.title, d.message, true);
    if (error === 'not_found') {
      const s = await friendsApi.state();
      if (!alive.current) return;
      if (s.ok && s.value.waiting.length > 0) return show('확인을 기다리는 초대가 있어요', '이미 수락한 초대라면 친구 화면에서 숫자를 다시 볼 수 있어요. 아니라면 친구에게 새 초대를 부탁해 주세요.', true);
      if (s.ok && s.value.friends.length > 0) return show(d.title, '이미 연결한 초대라면 친구 화면에서 둘 다 찜한 곳을 볼 수 있어요. 아니라면 친구에게 새 초대를 부탁해 주세요.', true);
    }
    show(d.title, d.message, false);
  }, []);

  const peek = useCallback(
    (code: string) =>
      guard(async () => {
        setProblem(null);
        // 이름을 물을지 함께 확인해 화면이 바뀌지 않게 한다
        const [r, s] = await Promise.all([friendsApi.peekInvite(code), friendsApi.state()]);
        if (!alive.current) return;
        if (s.ok) {
          before.current ??= s.value;
          setProfileName(s.value.profile?.nickname ?? null);
        }
        if (r.ok) {
          Keyboard.dismiss();
          setInvite({ code, ...r.value });
          setPicked(new Set(r.value.places.map((p) => String(p.position))));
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
  }, [initialCode, peek]);

  const leave = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const accept = () =>
    guard(async () => {
      if (!invite) return;
      const typed = checkNickname(nickname);
      if (profileName === null && !typed) return;
      const positions = invite.direct ? invite.places.map((p) => p.position).filter((n) => picked.has(String(n))) : null;
      let r = await friendsApi.joinInvite(invite.code, profileName === null ? typed : null, positions);
      if (!r.ok && r.error === 'not_ready') r = await friendsApi.acceptInvite(invite.code, profileName || typed || '');
      if (!alive.current) return;
      if (r.ok) {
        haptic('success');
        if (r.value.kind === 'connected') {
          AccessibilityInfo.announceForAccessibility(`${r.value.nickname} 님과 연결됐어요`);
          openConnected(r.value.pairId);
          return;
        }
        const { id, nickname: from, checkCode } = r.value;
        // 방금 만든 대기를 앞 상태에 더해, 처음 물었을 때 이미 연결됐어도 알아본다
        const s = before.current;
        if (s) before.current = { ...s, waiting: [...s.waiting, { id, nickname: from, checkCode }] };
        setAccepted({ id, nickname: from, checkCode });
      } else if (r.error === 'auth') {
        setSignedOut(true);
      } else if (r.error === 'nickname') {
        // 이름을 확인하지 못했던 경우
        setProfileName(null);
        const d = describeFriendError('nickname');
        alertFailure(d.title, d.message);
      } else if (r.error === 'not_found' || r.error === 'self_invite' || r.error === 'already_friends') {
        await explain(r.error);
        setInvite(null);
      } else {
        const d = describeFriendError(r.error);
        alertFailure(d.title, d.message);
      }
    });

  if (connected) {
    return (
      <FriendSection title="연결됐어요">
        <Name>{`${connected.nickname} 님과 연결됐어요`}</Name>
        <Muted>둘 다 찜한 곳이 있는지 바로 확인해 볼 수 있어요.</Muted>
        <Button label="둘 다 찜한 곳 보기" onPress={() => openConnected(connected.id)} />
      </FriendSection>
    );
  }

  if (accepted) {
    return (
      <FriendSection title="수락했어요">
        <Muted>{`이 숫자를 ${accepted.nickname} 님에게 알려 주세요. 친구가 입력하면 연결돼요.`}</Muted>
        <CheckCode code={accepted.checkCode} />
        <Muted>이 화면을 켜 두면 연결될 때 바로 알 수 있어요. 닫아도 숫자는 친구 화면에서 다시 볼 수 있어요. 48시간 안에 연결하지 않으면 초대가 끝나요.</Muted>
        <Button label="친구 화면으로" variant="secondary" onPress={() => router.dismissTo('/friends')} />
      </FriendSection>
    );
  }

  // 초대 코드와 적던 이름을 둔 채 다시 로그인한다
  if (signedOut) return <FriendErrorMessage error="auth" onRetry={() => setSignedOut(false)} />;

  if (invite) {
    const nameField = (
      <Field value={nickname} onChangeText={setName} placeholder="예: 성수 탐험가" maxLength={NICKNAME_MAX} accessibilityLabel="친구에게 보일 내 이름" />
    );
    const ready = !busy && (profileName !== null || checkNickname(nickname) !== null);
    if (invite.direct) {
      const count = invite.places.filter((p) => picked.has(String(p.position))).length;
      return (
        <>
          <FriendSection title="초대한 사람">
            <Name>{invite.places.length > 0 ? `${invite.nickname} 님이 찜한 곳` : `${invite.nickname} 님이 같이 가자고 해요`}</Name>
            {invite.places.length > 0 ? (
              <>
                <Muted>같이 가고 싶은 곳만 남겨 주세요.</Muted>
                <PlacePicks
                  items={placeItems(invite.places)}
                  picked={picked}
                  disabled={busy}
                  onToggle={(k) =>
                    setPicked((v) => {
                      const next = new Set(v);
                      if (!next.delete(k)) next.add(k);
                      return next;
                    })
                  }
                />
              </>
            ) : null}
          </FriendSection>
          <FriendSection title="연결하면">
            <Muted>
              {count > 0
                ? `고른 ${count}곳을 내 장소에 저장하고, ${invite.nickname} 님도 알게 돼요. 앞으로 둘 다 찜한 곳과 서로 정한 이름이 보여요.`
                : '앞으로 둘 다 찜한 곳과 서로 정한 이름이 보여요.'}
            </Muted>
            <FieldGroup>
              {profileName !== null ? null : (
                <>
                  <Muted>{`${invite.nickname} 님에게 보일 내 이름이에요. 바꿀 수 있어요.`}</Muted>
                  {nameField}
                </>
              )}
              <Button label={busy ? '연결하는 중…' : '동의하고 같이 가기'} disabled={!ready} onPress={() => void accept()} accessibilityHint="친구와 연결하고 둘 다 찜한 곳으로 가요" />
            </FieldGroup>
            <Fine>{OVERLAP_CONSENT}</Fine>
            <Fine>{`이름은 친구가 정한 것이에요. 보낸 사람이 맞는지 확인해 주세요. 한쪽만 저장한 곳, 메모, 다녀온 기록은 보이지 않고 언제든 끊을 수 있어요.${profileName !== null ? '' : ' 내 이름은 한글, 영문, 숫자로 12자까지예요.'}`}</Fine>
            <TextLink label="비교할 내 장소 먼저 보기" disabled={busy} onPress={() => router.push('/friends/places')} />
            <TextLink label="수락하지 않기" disabled={busy} onPress={leave} />
          </FriendSection>
        </>
      );
    }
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
        <FriendSection title={profileName !== null ? '수락' : '친구에게 보일 내 이름'}>
          <Muted>수락하면 숫자 네 자리가 나와요. 친구에게 알려 주면 연결돼요.</Muted>
          <FieldGroup>
            {profileName !== null ? null : (
              <>
                <Muted>{`${invite.nickname} 님에게 보일 내 이름이에요. 바꿀 수 있어요.`}</Muted>
                {nameField}
              </>
            )}
            <Button label="동의하고 수락" disabled={!ready} onPress={() => void accept()} />
          </FieldGroup>
          <TextLink label="수락하지 않기" disabled={busy} onPress={leave} />
        </FriendSection>
      </>
    );
  }

  if (initialCode && !problem) return <ActivityIndicator color={colors.accent} accessibilityLabel="초대 확인하는 중" />;

  const target = joinTarget(text);
  const code = target && 'code' in target ? target.code : null;
  const open = () => {
    if (!target) return;
    if ('code' in target) return void peek(target.code);
    Keyboard.dismiss();
    router.push(receivedRoute(target.plan) as never);
  };
  return (
    <>
      {problem ? (
        <Message title={problem.title} body={problem.message}>
          {problem.retry && code ? <Button label="다시 시도" disabled={busy} onPress={() => void peek(code)} /> : null}
          <Button label={problem.friends ? '친구 화면 보기' : '둘러보기'} variant="secondary" onPress={() => router.dismissTo(problem.friends ? '/friends' : '/')} />
        </Message>
      ) : null}
      <FriendSection title={problem ? '다른 초대 글이 있다면' : '친구에게 받은 초대'}>
        <FieldGroup>
          <Field value={text} onChangeText={setText} placeholder="받은 글이나 코드를 붙여 넣어요" multiline autoCapitalize="characters" accessibilityLabel="받은 글이나 초대 코드" />
          {target ? null : <Fine>{text.trim() === '' ? '초대나 약속 글을 통째로 붙여 넣어도 돼요.' : '초대 코드나 약속 링크를 찾지 못했어요. 받은 글을 그대로 붙여 넣어 주세요.'}</Fine>}
          <Button label="확인" variant={problem ? 'secondary' : 'primary'} disabled={busy || !target} onPress={open} />
        </FieldGroup>
      </FriendSection>
    </>
  );
}
