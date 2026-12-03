import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, AppState, Linking, Share, Switch } from 'react-native';

import { Button } from '@/components/Button';
import { FriendErrorMessage, FriendRow, FriendScreen, FriendSection, LinkRow, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { NextTogether } from '@/components/NextTogether';
import { describeFriendError, hiddenState, mutualLabel, nextRevealLabel, newFirst, overlapGain, PENDING_AGAIN_MS, PENDING_MAX, planMessage, planPlaceIds, refreshOrClear, takeJustConnected, type FriendError, type FriendOverlaps, type FriendState, type OverlapPlace } from '@/lib/friends';
import { friendsApi, type FriendResult } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { authDeps, useSession } from '@/lib/auth';
import { describeVisitError, setPlaceVisit } from '@/lib/placeVisit';
import { decidedPlaceIds, pollOfPlace, pollsClient, pollsReady, pollStatus, putHandoffPlaces, putHandoffPrompt, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { prepareDirectPoll, sendDirectPoll, type DirectPoll } from '@/lib/directPoll';
import { sharePoll } from '@/lib/pollShare';
import { peekInbox } from '@/lib/receivedApi';
import { planLine, shareOfPlace, shareRoute, sharesOfPair, type Inbox } from '@/lib/receivedPlans';
import { readVisits } from '@/lib/pollVisits';
import { supabase } from '@/lib/supabase';
import { readNewOverlaps } from '@/lib/togetherPlan';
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
  const planningRef = useRef(false);
  /** 방금 연결하고 들어왔는지. 화면을 다시 열면 보여 주지 않는다 */
  const [fresh] = useState(() => takeJustConnected(pairId));
  /** 내가 보낸 투표. 읽지 못하면 비워 두고 앞서와 같이 새로 만들게 한다 */
  const [polls, setPolls] = useState<OwnerPoll[]>([]);
  /** 받은 약속. 읽지 못하면 앞서와 같이 새로 가자고 하게 한다 */
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [visits, setVisits] = useState<ReadonlyMap<string, string>>(new Map());
  /** 내가 숨겨서 비어 있는지 (빈 목록일 때만 확인) */
  const [profile, setProfile] = useState<FriendState['profile']>(null);
  const [checking, setChecking] = useState(false);

  const loadPolls = useCallback(async (mine: number) => {
    const p = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
    const list = p.ok ? p.polls : [];
    const seen = await readVisits(decidedPlaceIds(list));
    if (mine !== turn.current) return;
    setPolls(list);
    setVisits(seen);
  }, []);

  const load = useCallback(async () => {
    void pollsReady.check().then(setCanPoll);
    const mine = ++turn.current;
    void peekInbox().then((box) => { if (mine === turn.current) setInbox(box); }).catch(() => undefined);
    const r = await refreshOrClear(friendsApi.overlaps(pairId), () => {
      if (mine !== turn.current) return;
      setData(null);
      setError(null);
    });
    if (mine !== turn.current) return;
    if (r.ok && r.value.places.length === 0) {
      // 숨긴 것을 겹친 곳이 없다고 잠깐 보여 주지 않게 먼저 확인한다
      setData((d) => (d && d.places.length > 0 ? null : d));
      const s = await friendsApi.state();
      if (mine !== turn.current) return;
      if (s.ok) setProfile(s.value.profile);
    }
    setData(r.ok ? r.value : null);
    setError(r.ok ? null : r.error);
    if (r.ok && r.value.places.length > 0) await loadPolls(mine);
  }, [pairId, loadPolls]);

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
        if (mine !== turn.current || !r.ok || !shown.current || !overlapGain(shown.current, r.value)) return;
        setData(r.value);
        if (r.value.places.length > 0) void loadPolls(mine);
      });
    }, PENDING_AGAIN_MS);
    return () => clearInterval(timer);
  }, [pending, pairId, loadPolls]);

  const leaveScreen = useCallback(() => {
    turn.current += 1;
    visible.current = false;
  }, []);
  const enterScreen = useCallback(() => {
    visible.current = true;
    void load();
  }, [load]);
  useForegroundFocus(enterScreen, leaveScreen);

  /** 만들던 투표. 응답을 잃어 다시 눌러도 같은 후보와 요청 id로 보내 투표가 하나만 생기게 한다 */
  const direct = useRef(new Map<string, DirectPoll>());
  const [canPoll, setCanPoll] = useState(pollsReady.last());

  const openDraft = (places: readonly OverlapPlace[], p: OverlapPlace) => {
    putHandoffPlaces(planPlaceIds(places, p));
    router.push('/poll/new');
  };

  /** 투표를 만들어 바로 공유 창을 연다. 후보를 두 곳 이상 찾지 못하면 고르는 화면을 연다 */
  const plan = async (places: readonly OverlapPlace[], p: OverlapPlace) => {
    if (planningRef.current) return;
    planningRef.current = true;
    setPlanning(p.placeId);
    try {
      const ready = await pollsReady.soon();
      if (!visible.current) return;
      setCanPoll(ready);
      if (!ready) {
        await Share.share({ message: planMessage(p) }).catch(() => undefined);
        return;
      }
      const made = direct.current.get(p.placeId) ?? (await prepareDirectPoll(planPlaceIds(places, p), p));
      if (!visible.current) return;
      if (made === null) return openDraft(places, p);
      if ('error' in made) {
        alertFailure(made.error.title, made.error.message);
        return;
      }
      direct.current.set(p.placeId, made);
      const r = await sendDirectPoll(made, () => visible.current);
      // 응답을 잃었을 때만 같은 요청을 다시 보낸다
      if (r.kind !== 'lost') direct.current.delete(p.placeId);
      if (r.kind === 'sent') {
        haptic('success');
        setPolls((all) => [r.poll, ...all.filter((x) => x.id !== r.poll.id)]);
        if (visible.current) await sharePoll(r.poll);
      } else if (r.kind !== 'declined' && visible.current) {
        alertFailure(r.title, r.message);
      }
    } finally {
      planningRef.current = false;
      setPlanning(null);
    }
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

  /** 방금 남긴 방문. 되돌릴 수 있게 기억한다 */
  const [justVisited, setJustVisited] = useState<ReadonlySet<string>>(new Set());
  const visit = async (p: OverlapPlace, visited: boolean) => {
    if (!supabase || running.current) return;
    const client = supabase;
    running.current = true;
    const r = await setPlaceVisit((fn, args) => client.rpc(fn, args), p.placeId, visited, null);
    running.current = false;
    if (r.ok) {
      haptic(visited ? 'success' : 'selection');
      AccessibilityInfo.announceForAccessibility(visited ? '다녀온 곳으로 기록했어요' : '다녀온 기록을 되돌렸어요');
      setJustVisited((s) => {
        const next = new Set(s);
        if (visited) next.add(p.placeId);
        else next.delete(p.placeId);
        return next;
      });
      setData((d) => (d ? { ...d, places: d.places.map((x) => (x.placeId === p.placeId ? { ...x, visited } : x)) } : d));
    } else {
      const d = describeVisitError(r.kind);
      alertFailure(d.title, d.message);
    }
    if (visible.current) void load();
  };

  // 겹침 안내에서 왔으면 그 장소를 맨 위에 둔다. 안내는 앱 메모리로만 넘어온다
  const uid = useSession()?.user.id ?? null;
  const newIds = useMemo(() => readNewOverlaps(uid, pairId), [uid, pairId]);

  const leave = () => {
    if (!visible.current) return;
    if (router.canGoBack()) router.back();
    else router.replace('/friends');
  };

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
  const hidden = data.places.length === 0 ? hiddenState(profile) : null;
  /** 겹친 곳의 카드에서 열 수 없는 받은 약속 */
  const shares = sharesOfPair(inbox, pairId).filter((s) => !data.places.some((p) => shareOfPlace(inbox, pairId, p.placeName)?.shareId === s.shareId));
  return (
    <>
      {fresh ? <Muted>{`${data.nickname}님과 연결됐어요. 시들기 전에, 같이 가요.`}</Muted> : null}
      <Name>{hidden ? (hidden.until ? `둘 다 찜한 곳은 ${hidden.until}부터 다시 보여요` : '둘 다 찜한 곳을 잠시 숨기는 중이에요') : data.pending && data.places.length === 0 ? `${data.nickname}님과 둘 다 찜한 곳을 찾고 있어요` : `${data.nickname}님과 ${mutualLabel(data.places.length)}`}</Name>
      {data.pending && !hidden ? (
        <>
          <Muted>전에 저장한 곳을 비교하고 있어요. 이 화면에서 이어서 확인할게요.</Muted>
          <Button label={checking ? '확인하는 중…' : '지금 다시 확인'} variant="secondary" disabled={checking} onPress={() => void recheck()} />
        </>
      ) : null}
      {data.places.length === 0 && (hidden || !data.pending) ? (
        <FriendSection title="이렇게 이어 가요">
          {hidden && !hidden.until ? (
            <>
              <Muted>친구 화면에서 잠시 숨기기를 끄면 다음 월요일부터 다시 보여요.</Muted>
              <Button label="친구 화면으로" variant="secondary" onPress={() => router.dismissTo('/friends')} />
            </>
          ) : (
            <>
              <Muted>
                {hidden
                  ? '잠시 숨기기를 껐지만 그날까지는 모든 친구와 서로 찜한 곳이 보이지 않아요.'
                  : '같은 가게인지 확실한 곳만 보여요. 영상에서 찾은 곳을 더 저장하면 겹치는 곳이 생길 수 있어요.'}
              </Muted>
              <Muted>기다리지 않고 갈 곳을 추천받아 친구에게 투표로 보내도 좋아요.</Muted>
              <Button label={planning === 'new' ? '여는 중…' : '갈 곳 추천받아 투표 보내기'} disabled={planning !== null} onPress={() => void openNewPoll()} />
            </>
          )}
        </FriendSection>
      ) : null}
      {shares.length > 0 ? (
        <FriendSection title="이 친구가 보낸 약속">
          {shares.map((s) => <FriendRow key={s.shareId} label={s.title} value={planLine(s)} hint="받은 약속을 열어요" onPress={() => router.push(shareRoute(s) as never)} />)}
        </FriendSection>
      ) : null}
      {newFirst(data.places, newIds).map((p) => {
        const map = p.kakaoMapUrl ?? p.naverMapUrl;
        const poll = pollOfPlace(polls, p.placeId, visits);
        const share = poll ? null : shareOfPlace(inbox, pairId, p.placeName);
        const planLabel = planning === p.placeId ? '투표 만드는 중…' : poll || share ? '새로 가자고 하기' : '같이 가자고 하기';
        return (
          <FriendSection key={p.placeId} title={[newIds.includes(p.placeId) ? '새로 겹친 곳' : null, p.category, p.visited ? '나는 가 봤어요' : null].filter(Boolean).join(' · ') || '장소'}>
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
            {share ? (
              <>
                <Muted>{`받은 약속: ${planLine(share)}`}</Muted>
                <Button label="받은 약속 보기" accessibilityLabel={`${p.placeName}, 받은 약속 보기`} onPress={() => router.push(shareRoute(share) as never)} />
              </>
            ) : null}
            <Button
              variant={poll || share ? 'secondary' : 'primary'}
              label={planLabel}
              disabled={planning !== null}
              accessibilityLabel={`${p.placeName}, ${planLabel}`}
              accessibilityHint={canPoll ? '투표를 만들고 카카오톡 같은 앱으로 보내요' : '장소를 글로 보내요'}
              onPress={() => void plan(data.places, p)}
            />
            {canPoll ? <Muted>같은 동네의 둘 다 찜한 곳과 추천 장소로 투표를 만들어요. 링크를 가진 사람에게 후보의 이름, 주소, 종류, 지도가 보여요.</Muted> : null}
            {p.visited && p.postId ? <Muted>다녀온 기록은 나에게만 남아요.</Muted> : null}
            <LinkRow>
              {map ? <TextLink label="지도" accessibilityLabel={`${p.placeName} 지도 보기`} onPress={() => void Linking.openURL(map).catch(() => alertFailure('지도를 열지 못했어요'))} /> : null}
              {p.postId ? <TextLink label={p.visited ? '한 줄 남기기' : '게시물'} accessibilityLabel={p.visited ? `${p.placeName}, 한 줄 남기기` : `${p.placeName} 게시물 보기`} onPress={() => router.push(`/post/${p.postId}`)} /> : null}
              {p.visited ? null : <TextLink label="가 봤어요" accessibilityLabel={`${p.placeName} 가 봤어요`} onPress={() => void visit(p, true)} />}
              {p.visited && justVisited.has(p.placeId) && data.places.every((x) => x.visited) ? <NextTogether /> : null}
              {p.visited && justVisited.has(p.placeId) ? <TextLink label="되돌리기" accessibilityLabel={`${p.placeName} 다녀온 기록 되돌리기`} onPress={() => void visit(p, false)} /> : null}
              {canPoll ? <TextLink label="후보 고르기" accessibilityLabel={`${p.placeName}, 후보를 골라 투표 보내기`} disabled={planning !== null} onPress={() => openDraft(data.places, p)} /> : null}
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
