import { useCallback, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Linking, Share, Switch } from 'react-native';

import { Button } from '@/components/Button';
import { FriendErrorMessage, FriendScreen, FriendSection, LinkRow, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { describeFriendError, mutualLabel, nextRevealLabel, planMessage, planPlaceIds, refreshOrClear, type FriendError, type FriendOverlaps, type OverlapPlace } from '@/lib/friends';
import { friendsApi, type FriendResult } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { pollsReady, putHandoffPlaces } from '@/lib/polls';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { useTheme } from '@/theme/useTheme';

/**
 * 둘 다 찜한 곳 (/friends/[id]). 화면의 장소는 모두 내가 저장한 행이다.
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

  const load = useCallback(async () => {
    visible.current = true;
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
  }, [pairId]);

  const leaveScreen = useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []);
  useForegroundFocus(load, leaveScreen);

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
      </FriendErrorMessage>
    );
  }
  if (!data) return <ActivityIndicator color={colors.accent} accessibilityLabel="둘 다 찜한 곳 불러오는 중" />;

  const next = nextRevealLabel(data.nextBatchAt);
  return (
    <>
      <Name>{data.pending && data.places.length === 0 ? `${data.nickname}님과 둘 다 찜한 곳을 찾고 있어요` : `${data.nickname}님과 ${mutualLabel(data.places.length)}`}</Name>
      {data.pending ? <Muted>전에 저장한 곳을 비교하고 있어요. 잠시 뒤 다시 열면 더 보일 수 있어요.</Muted> : null}
      {data.places.length === 0 && !data.pending ? <Muted>같은 가게인지 확실한 곳만 보여요. 영상에서 찾은 곳을 더 저장하면 겹치는 곳이 생길 수 있어요.</Muted> : null}
      {data.places.map((p) => {
        const map = p.kakaoMapUrl ?? p.naverMapUrl;
        return (
          <FriendSection key={p.placeId} title={[p.category, p.visited ? '나는 가 봤어요' : null].filter(Boolean).join(' · ') || '장소'}>
            <Name>{p.placeName}</Name>
            {p.address ? <Muted>{p.address}</Muted> : null}
            <Button
              label={planning === p.placeId ? '여는 중…' : '같이 가자고 하기'}
              disabled={planning !== null}
              accessibilityLabel={`${p.placeName} 같이 가자고 하기`}
              accessibilityHint="이 장소를 후보로 넣은 투표를 만들어요. 준비 중이면 장소를 글로 보내요"
              onPress={() => void plan(data.places, p)}
            />
            <LinkRow>
              {map ? <TextLink label="지도 보기" accessibilityLabel={`${p.placeName} 지도 보기`} onPress={() => void Linking.openURL(map).catch(() => alertFailure('지도를 열지 못했어요'))} /> : null}
              {p.postId ? <TextLink label="게시물 보기" accessibilityLabel={`${p.placeName} 저장한 게시물 보기`} onPress={() => router.push(`/post/${p.postId}`)} /> : null}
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
