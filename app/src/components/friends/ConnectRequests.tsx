import { useCallback, useRef, useState } from 'react';
import { router } from 'expo-router';
import { AccessibilityInfo, Keyboard } from 'react-native';

import { Button } from '@/components/Button';
import { displayNameOf, useSession } from '@/lib/auth';
import { acceptedFriend, connectName, describeConnectFailure, type ConnectRequest } from '@/lib/connect';
import { memberDeps, peekConnectRequests } from '@/lib/connectApi';
import { checkNickname, NICKNAME_MAX, putJustConnected, suggestNickname, type FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { pollsClient, withPollsAuth } from '@/lib/polls';
import { againIfLost, isLost } from '@/lib/receivedPlans';
import { useForegroundFocus } from '@/lib/useForegroundFocus';

import { Field, FieldGroup, FriendSection, LinkRow, Muted, Name, TextLink } from './FriendUi';

/** 약속을 담은 사람의 연결 요청. 읽지 못했거나 쓸 수 없는 서버면 보이지 않는다 */
export function ConnectRequests({ state, onChanged }: { state: FriendState; onChanged: () => Promise<void> }) {
  const session = useSession();
  const userId = session?.user.id;
  const [requests, setRequests] = useState<ConnectRequest[]>([]);
  /** 직접 적은 이름. null 이면 카카오 닉네임을 채운다 */
  const [name, setName] = useState<string | null>(null);
  /** 이름을 적으려고 펼친 요청 */
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const running = useRef(false);
  const visible = useRef(true);
  /** 친구 화면으로 옮기는 중. 돌아올 때까지 다시 누르지 못하게 한다 */
  const moving = useRef(false);
  const turn = useRef(0);
  const typed = name ?? (session ? suggestNickname(displayNameOf(session)) : '');

  const load = useCallback(async () => {
    visible.current = true;
    if (moving.current) {
      moving.current = false;
      running.current = false;
      setBusy(null);
    }
    if (!userId || running.current) return;
    const mine = ++turn.current;
    const r = await peekConnectRequests(userId).catch(() => null);
    if (mine === turn.current && r) setRequests(r);
  }, [userId]);
  useForegroundFocus(useCallback(() => void load(), [load]), useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []));

  const answer = async (q: ConnectRequest, accept: boolean) => {
    if (running.current || !userId) return;
    const named = state.profile !== null;
    if (accept && !named && naming !== q.requestId) return setNaming(q.requestId);
    const nickname = accept ? connectName(state.profile, typed) : null;
    if (accept && nickname === null) return;
    running.current = true;
    turn.current += 1;
    setBusy(q.requestId);
    let lost = false;
    try {
      let newName = accept && !named ? nickname : null;
      if (newName !== null) {
        // 다른 기기에서 이미 정한 이름을 덮어쓰지 않는다
        const s = await friendsApi.state();
        if (!s.ok) {
          if (visible.current) alertFailure('수락하지 못했어요', '인터넷 연결을 확인하고 다시 눌러 주세요.');
          return;
        }
        if (s.value.profile) newName = null;
      }
      const r = await againIfLost(async () => {
        const x = await withPollsAuth((t) => pollsClient.connectAnswer(q.requestId, accept, newName, t), memberDeps(userId));
        lost ||= !x.ok && isLost(x);
        return x;
      });
      const drop = () => setRequests((list) => list.filter((x) => x.requestId !== q.requestId));
      if (r.ok || (!accept && r.error.code === 'NOT_FOUND')) {
        drop();
        setNaming(null);
        if (!accept) {
          haptic('selection');
          if (visible.current) AccessibilityInfo.announceForAccessibility('요청을 거절했어요');
          return;
        }
        if (r.ok && r.pairId) return connected(r.pairId);
        return void onChanged();
      }
      // 응답만 잃고 연결됐을 수 있다
      if (accept && lost) {
        const s = await friendsApi.state();
        const pairId = s.ok ? acceptedFriend(state, s.value, q.nickname) : null;
        if (pairId) {
          drop();
          return connected(pairId);
        }
      }
      if (r.error.code === 'NOT_FOUND') drop();
      if (accept && r.error.code === 'BAD_REQUEST') setNaming(q.requestId);
      if (!visible.current) return;
      const d = describeConnectFailure(r, accept ? 'accept' : 'decline');
      alertFailure(d.title, d.message);
      if (r.error.code === 'NOT_FOUND') void onChanged();
    } finally {
      if (!moving.current) {
        running.current = false;
        setBusy(null);
      }
    }
  };

  const connected = (pairId: string) => {
    haptic('success');
    // 처리하는 동안 화면을 떠났으면 이동하지 않는다
    if (!visible.current) return;
    AccessibilityInfo.announceForAccessibility('연결됐어요');
    Keyboard.dismiss();
    moving.current = true;
    putJustConnected(pairId);
    router.push(`/friends/${pairId}`);
  };

  return requests.map((q) => {
    const open = naming === q.requestId && state.profile === null;
    return (
      <FriendSection key={q.requestId} title="연결 요청">
        <Name>{`${q.nickname} 님이 연결을 요청했어요`}</Name>
        {q.planTitle ? <Muted>{`내가 보낸 약속: ${q.planTitle}`}</Muted> : null}
        <Muted>수락하면 둘 다 찜한 곳과 서로 정한 이름이 보여요. 이름은 상대가 정했으니 아는 사람인지 확인해 주세요.</Muted>
        {open ? (
          <FieldGroup>
            <Muted>{`${q.nickname} 님에게 보일 내 이름이에요. 한글, 영문, 숫자로 12자까지 쓸 수 있어요.`}</Muted>
            <Field value={typed} onChangeText={setName} placeholder="예: 성수 탐험가" maxLength={NICKNAME_MAX} editable={busy === null} accessibilityLabel="친구에게 보일 내 이름" />
            <Button label={busy === q.requestId ? '처리하는 중…' : '이 이름으로 수락'} disabled={busy !== null || !checkNickname(typed)} accessibilityLabel={`${q.nickname} 님의 연결 요청을 이 이름으로 수락`} onPress={() => void answer(q, true)} />
          </FieldGroup>
        ) : (
          <Button label={busy === q.requestId ? '처리하는 중…' : '수락'} disabled={busy !== null} accessibilityLabel={`${q.nickname} 님의 연결 요청 수락`} onPress={() => void answer(q, true)} />
        )}
        <LinkRow>
          <TextLink label="거절" disabled={busy !== null} accessibilityLabel={`${q.nickname} 님의 연결 요청 거절. 상대에게 알리지 않아요`} onPress={() => void answer(q, false)} />
        </LinkRow>
      </FriendSection>
    );
  });
}
