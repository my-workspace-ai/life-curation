import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, AppState, Linking, Share, Switch } from 'react-native';

import { Button } from '@/components/Button';
import { FriendErrorMessage, FriendScreen, FriendSection, LinkRow, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { describeFriendError, mutualLabel, nextRevealLabel, overlapGain, PENDING_AGAIN_MS, PENDING_MAX, planMessage, planPlaceIds, refreshOrClear, takeJustConnected, type FriendError, type FriendOverlaps, type OverlapPlace } from '@/lib/friends';
import { friendsApi, type FriendResult } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { authDeps } from '@/lib/auth';
import { describeVisitError, setPlaceVisit } from '@/lib/placeVisit';
import { pollOfPlace, pollsClient, pollsReady, pollStatus, putHandoffPlaces, putHandoffPrompt, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { supabase } from '@/lib/supabase';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { useTheme } from '@/theme/useTheme';

/**
 * 둘 다 찜한 곳 (/friends/[id]). 화면의 장소는 모두 내가 저장한 행이다.
 * 겹친 곳마다 약속의 다음 단계를 잇는다: 같이 가자고 하기 → 내가 보낸 투표 보기 → 가 봤어요.
 * 확인하지 못하면 앞서 본 목록을 남기지 않는다 (해제·숨기기가 바로 반영되게).
 */
export default function OverlapScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <FriendScreen title="둘 다 찜한 곳">
      <Overlaps key={id} pairId={id} />
    </FriendScreen>
  );
}

function Overlaps({ pairId }: { pairId: string }) {
  const { colors } = useTheme();
  const [data, setData] = useState<FriendOverlaps | null>(null);
  const [error, setError] = useState<FriendError | null>(null);
  const turn = useRef(0);
  const running = useRef(false);
  const visible = useRef(true);
  const [planning, setPlanning] = useState<string | null>(null);
  /** 방금 연결하고 들어왔는지. 화면을 다시 열면 보여 주지 않는다 */
  const [fresh] = useState(() => takeJustConnected(pairId));
  /** 내가 보낸 투표. 읽지 못하면 비워 두고 앞서와 같이 새로 만들게 한다 */
  const [polls, setPolls] = useState<OwnerPoll[]>([]);
  /** 잠시 숨기는 중이라 비어 있는지 (빈 목록일 때만 확인) */
  const [paused, setPaused] = useState(false);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async () => {
    void pollsReady.check();
    const mine = ++turn.current;
    const r = await refreshOrClear(friendsApi.overlaps(pairId), () => {
      if (mine !== turn.current) return;
      setData(null);
      setError(null);
    });
    if (mine !== turn.current) return;
    setData(r.ok ? r.value : null);
    setError(r.ok ? null : r.error);
    if (!r.ok) return;
    if (r.value.places.length === 0) {
      const s = await friendsApi.state();
      if (mine === turn.current && s.ok) setPaused(s.value.profile?.paused ?? false);
    } else {
      const p = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
      if (mine === turn.current) setPolls(p.ok ? p.polls : []);
    }
  }, [pairId]);

  const recheck = async () => {
    setChecking(true);
    await load();
    setChecking(false);
  };

  // 비교가 끝나지 않았으면 화면을 보고 있는 동안 이어서 확인한다 (서버는 1분 간격으로 이어서 비교한다).
  // 늘어난 것만 반영하고 실패는 다음에 다시 확인한다. 상대가 끊거나 뺀 순간이 드러나지 않게 한다
  const shown = useRef<FriendOverlaps | null>(null);
  useEffect(() => {
    shown.current = data;
  }, [data]);
  const pending = data?.pending ?? false;
  useEffect(() => {
    if (!pending) return;
    let left = PENDING_MAX;
    const timer = setInterval(() => {
      if (!visible.current || AppState.currentState !== 'active') return;
      if (--left <= 0) clearInterval(timer);
      const mine = turn.current;
      void friendsApi.overlaps(pairId).then((r) => {
        if (mine === turn.current && r.ok && shown.current && overlapGain(shown.current, r.value)) setData(r.value);
      });
    }, PENDING_AGAIN_MS);
    return () => clearInterval(timer);
  }, [pending, pairId]);

  const leaveScreen = useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []);
  const enterScreen = useCallback(() => {
    visible.current = true;
    void load();
  }, [load]);
  useForegroundFocus(enterScreen, leaveScreen);

  /** 투표 준비를 확인한 뒤 연다. 확인하지 못하면 마지막 상태로 정한다 */
  const plan = async (places: readonly OverlapPlace[], p: OverlapPlace) => {
    if (planning !== null) return;
    setPlanning(p.placeId);
    const ready = await pollsReady.soon();
    setPlanning(null);
    if (!visible.current) return;
    if (ready) {
      putHandoffPlaces(planPlaceIds(places, p));
      router.push('/poll/new');
      return;
    }
    Share.share({ message: planMessage(p) }).catch(() => undefined);
  };

  const act = async (action: () => Promise<FriendResult<unknown>>, onOk: () => void, feel: Parameters<typeof haptic>[0] = 'destructive') => {
    if (running.current) return;
    running.current = true;
    const r = await action();
    running.current = false;
    if (r.ok) {
      haptic(feel);
      onOk();
      return;
    }
    const d = describeFriendError(r.error);
    alertFailure(d.title, d.message);
    void load();
  };

  /** 겹친 곳이 없어도 갈 곳을 함께 정할 수 있게 추천 화면을 연다. 적던 초안이 있으면 그 초안이 열린다 */
  const openNewPoll = async () => {
    setPlanning('new');
    const ready = await pollsReady.soon();
    setPlanning(null);
    if (!visible.current) return;
    if (!ready) {
      alertFailure('추천과 투표를 준비하고 있어요', '서버 설정이 끝나면 쓸 수 있어요.');
      return;
    }
    putHandoffPrompt('');
    router.push('/poll/new');
  };

  const visit = (p: OverlapPlace) =>
    Alert.alert(`다녀온 곳으로 기록할까요? ${p.placeName}`, '내 기록에만 남고 상대에게는 보이지 않아요.', [
      { text: '취소', style: 'cancel' },
      {
        text: '가 봤어요',
        onPress: () =>
          void (async () => {
            if (!supabase || running.current) return;
            const client = supabase;
            running.current = true;
            const r = await setPlaceVisit((fn, args) => client.rpc(fn, args), p.placeId, true, null);
            running.current = false;
            if (r.ok) {
              haptic('success');
              AccessibilityInfo.announceForAccessibility('다녀온 곳으로 기록했어요');
            } else {
              const d = describeVisitError(r.kind);
              alertFailure(d.title, d.message);
            }
            if (visible.current) void load();
          })(),
      },
    ]);

  const leave = () => (router.canGoBack() ? router.back() : router.replace('/friends'));

  const hide = (p: OverlapPlace) =>
    Alert.alert(`비교에서 뺄까요? ${p.placeName}`, '모든 친구와의 비교에서 빠지고 서로의 화면에서 바로 사라져요. 내 장소에는 그대로 있고, 다시 넣으면 다음 월요일부터 보여요. 이미 본 친구는 기억할 수 있어요.', [
      { text: '취소', style: 'cancel' },
      { text: '빼기', style: 'destructive', onPress: () => void act(() => friendsApi.setExcluded(p.placeId, true), () => void load()) },
    ]);

  const disconnect = (nickname: string) =>
    Alert.alert(`${nickname}님과 연결을 끊을까요?`, '겹친 곳이 양쪽에서 바로 사라져요. 다시 연결해도 보던 목록은 돌아오지 않고, 겹친 곳이 매주 조금씩 나뉘어 열려요. 이미 안내한 곳은 다시 알리지 않아요. 알림은 보내지 않지만 친구 목록에서 보이지 않게 돼요.', [
      { text: '취소', style: 'cancel' },
      { text: '연결 끊기', style: 'destructive', onPress: () => void act(() => friendsApi.disconnect(pairId), leave) },
    ]);

  const block = (nickname: string) =>
    Alert.alert(`${nickname}님을 차단할까요?`, '연결을 끊고 서로 초대를 쓸 수 없게 해요. 상대에게는 연결을 끊은 것과 똑같이 보여요.', [
      { text: '취소', style: 'cancel' },
      { text: '차단', style: 'destructive', onPress: () => void act(() => friendsApi.block({ pairId }), leave) },
    ]);

  if (error) {
    return (
      <FriendErrorMessage error={error} onRetry={() => void load()}>
        {/* 목록을 불러오지 못해도 끊을 수 있게 한다 */}
        {error === 'not_found' || error === 'auth' ? null : (
          <LinkRow>
            <TextLink label="연결 끊기" danger onPress={() => disconnect('친구')} />
            <TextLink label="차단" danger accessibilityLabel="친구 차단" onPress={() => block('친구')} />
          </LinkRow>
        )}
        {error === 'not_found' ? <TextLink label="친구 화면으로" onPress={() => router.dismissTo('/friends')} /> : null}
      </FriendErrorMessage>
    );
  }
  if (!data) return <ActivityIndicator color={colors.accent} accessibilityLabel="둘 다 찜한 곳 불러오는 중" />;

  const next = nextRevealLabel(data.nextBatchAt);
  return (
    <>
      {fresh ? <Muted>{`${data.nickname}님과 연결됐어요. 시들기 전에, 같이 가요.`}</Muted> : null}
      <Name>{paused && data.places.length === 0 ? '둘 다 찜한 곳을 잠시 숨기는 중이에요' : data.pending && data.places.length === 0 ? `${data.nickname}님과 둘 다 찜한 곳을 찾고 있어요` : `${data.nickname}님과 ${mutualLabel(data.places.length)}`}</Name>
      {data.pending ? (
        <>
          <Muted>전에 저장한 곳을 비교하고 있어요. 이 화면에서 이어서 확인할게요.</Muted>
          <Button label={checking ? '확인하는 중…' : '지금 다시 확인'} variant="secondary" disabled={checking} onPress={() => void recheck()} />
        </>
      ) : null}
      {data.places.length === 0 && !data.pending ? (
        <FriendSection title="이렇게 이어 가요">
          {paused ? (
            <>
              <Muted>친구 화면에서 잠시 숨기기를 끄면 다음 월요일부터 다시 보여요.</Muted>
              <Button label="친구 화면으로" variant="secondary" onPress={() => router.dismissTo('/friends')} />
            </>
          ) : (
            <>
              <Muted>같은 가게인지 확실한 곳만 보여요. 영상에서 찾은 곳을 더 저장하면 겹치는 곳이 생길 수 있어요.</Muted>
              <Muted>기다리지 않고 갈 곳을 추천받아 친구에게 투표로 보내도 좋아요.</Muted>
              <Button label={planning === 'new' ? '여는 중…' : '갈 곳 추천받아 투표 보내기'} disabled={planning !== null} onPress={() => void openNewPoll()} />
            </>
          )}
        </FriendSection>
      ) : null}
      {data.places.map((p) => {
        const map = p.kakaoMapUrl ?? p.naverMapUrl;
        const poll = pollOfPlace(polls, p.placeId);
        return (
          <FriendSection key={p.placeId} title={[p.category, p.visited ? '나는 가 봤어요' : null].filter(Boolean).join(' · ') || '장소'}>
            <Name>{p.placeName}</Name>
            {p.address ? <Muted>{p.address}</Muted> : null}
            {poll ? (
              <>
                <Muted>{`내가 보낸 투표: ${pollStatus(poll)}`}</Muted>
                <Button
                  label={poll.decided !== null ? '약속 보기' : '투표 결과 보기'}
                  accessibilityLabel={`${p.placeName}, ${poll.decided !== null ? '약속 보기' : '투표 결과 보기'}`}
                  onPress={() => router.push(`/poll/${poll.id}`)}
                />
              </>
            ) : null}
            <Button
              variant={poll ? 'secondary' : 'primary'}
              label={planning === p.placeId ? '여는 중…' : poll ? '새로 가자고 하기' : '같이 가자고 하기'}
              disabled={planning !== null}
              accessibilityLabel={`${p.placeName} 같이 가자고 하기`}
              accessibilityHint="이 장소를 후보로 넣은 투표를 만들어요. 준비 중이면 장소를 글로 보내요"
              onPress={() => void plan(data.places, p)}
            />
            <LinkRow>
              {map ? <TextLink label="지도" accessibilityLabel={`${p.placeName} 지도 보기`} onPress={() => void Linking.openURL(map).catch(() => alertFailure('지도를 열지 못했어요'))} /> : null}
              {p.postId ? <TextLink label="게시물" accessibilityLabel={`${p.placeName} 저장한 게시물 보기`} onPress={() => router.push(`/post/${p.postId}`)} /> : null}
              {p.visited ? null : <TextLink label="가 봤어요" accessibilityLabel={`${p.placeName} 가 봤어요`} onPress={() => visit(p)} />}
              <TextLink label="비교에서 빼기" accessibilityLabel={`${p.placeName} 비교에서 빼기`} onPress={() => hide(p)} />
            </LinkRow>
          </FriendSection>
        );
      })}
      {next ? <Muted>{`새로 저장한 곳이 겹치면 저녁에 알려 드리고, 전에 저장한 곳은 매주 월요일에 조금씩 보여요. 한 주에 5곳까지예요. ${next}.`}</Muted> : null}
      <FriendSection title="겹침 알림">
        <Name>이 친구와 겹치면 알리기</Name>
        <Muted>꺼도 겹친 곳은 이 목록에 보여요. 상대에게는 알리지 않아요.</Muted>
        <Switch
          value={data.alertOn}
          onValueChange={(v) => void act(() => friendsApi.setAlert(pairId, v), () => void load(), 'selection')}
          trackColor={{ true: colors.accent, false: colors.surfaceMuted }}
          accessibilityLabel={`${data.nickname}님과 겹치면 알리기`}
        />
      </FriendSection>
      <FriendSection title="연결 관리">
        <TextLink label="연결 끊기" danger onPress={() => disconnect(data.nickname)} />
        <TextLink label="차단" danger accessibilityLabel={`${data.nickname} 차단`} onPress={() => block(data.nickname)} />
      </FriendSection>
    </>
  );
}
