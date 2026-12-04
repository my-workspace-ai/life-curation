import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, AppState, Linking, Share, Switch, View } from 'react-native';

import { Button } from '@/components/Button';
import { OverlapCard } from '@/components/friends/OverlapCard';
import { AlertOffer } from '@/components/friends/AlertOffer';
import { FriendErrorMessage, FriendRow, FriendScreen, FriendSection, LinkRow, Muted, Name, TextLink } from '@/components/friends/FriendUi';
import { NextTogether } from '@/components/NextTogether';
import { describeFriendError, hiddenState, mutualLabel, nextRevealLabel, newFirst, overlapGain, PENDING_AGAIN_MS, PENDING_MAX, planMessage, planPlaceIds, refreshOrClear, takeJustConnected, type FriendError, type FriendOverlaps, type FriendState, type OverlapPlace } from '@/lib/friends';
import { toPlaceRows, toReviewTimes, undoVisits, type VisitMarks } from '@/lib/courseDone';
import { refreshDrawerNudges } from '@/lib/drawerNudgeSync';
import { friendsApi, type FriendResult } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { authDeps, useSession } from '@/lib/auth';
import { describeVisitError, setPlaceVisit, type VisitOutcome } from '@/lib/placeVisit';
import { decidedPlaceIds, pollOfPlace, pollsClient, pollsReady, pollStatus, putHandoffPlaces, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { planRoute, pollRoute } from '@/lib/directPlan';
import { toPostPhotos } from '@/lib/postPhotos';
import { refreshPlanReminders } from '@/lib/planReminderSync';
import { sharePoll } from '@/lib/pollShare';
import { peekInbox } from '@/lib/receivedApi';
import { afterDirectSend, canResendVote, deliverPlan, planLine, reachedIds, receivedRoute, SEND_UNSURE, shareOfPlace, shareRoute, sharesOfPair, voteLine, voteOfPlace, votesOfPair, withSent, type Inbox } from '@/lib/receivedPlans';
import { whenLabel } from '@/lib/planTime';
import { readVisits } from '@/lib/pollVisits';
import { supabase, SUPABASE_URL } from '@/lib/supabase';
import { readNewOverlaps } from '@/lib/togetherPlan';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { useTheme } from '@/theme/useTheme';

/**
 * 둘 다 찜한 곳 (/friends/[id]). 화면의 장소는 모두 내가 저장한 행이다.
 * 겹친 곳마다 약속의 다음 단계를 잇는다: 같이 가자고 하기(그곳 하나의 약속) → 약속 보기 → 가 봤어요.
 * 여럿 중에 고르려면 '투표로 정하기'로 후보를 고른다. 받은 쪽은 이 화면에서 투표한다.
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

  /** 내 게시물의 사진 (게시물 id별). 읽지 못하면 사진 없이 보여 준다 */
  const [photos, setPhotos] = useState<ReadonlyMap<string, string>>(new Map());
  const postIds = (data?.places ?? []).flatMap((p) => p.postId ?? []).join();
  useEffect(() => {
    if (!supabase || postIds === '') return;
    let live = true;
    void supabase.from('posts').select('id,thumbnail_path,thumbnail_source_url').in('id', postIds.split(',')).then(({ data: rows }) => {
      if (live && rows) setPhotos(toPostPhotos(rows, SUPABASE_URL));
    });
    return () => { live = false; };
  }, [postIds]);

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

  const [canPoll, setCanPoll] = useState(pollsReady.last());

  const openDraft = (places: readonly OverlapPlace[], p: OverlapPlace) => {
    putHandoffPlaces(planPlaceIds(places, p), Date.now(), 'overlap', shown.current ? { id: pairId, nickname: shown.current.nickname } : null);
    router.push('/poll/new');
  };

  /** 이 친구의 앱으로 투표를 보내고, 보낼 수 없으면 공유 창을 연다. 보냈는지 모르면 알리기만 하고 카드에서 다시 보내게 한다 */
  const sendToFriend = async (made: OwnerPoll): Promise<void> => {
    const byLink = async () => { if (visible.current) await sharePoll(made); };
    if (!Array.isArray(made.votePairIds) || made.closed || made.hidden) return byLink();
    if (made.votePairIds.includes(pairId)) return;
    const r = await deliverPlan(
      [pairId],
      () => withPollsAuth((t) => pollsClient.send(made.id, [pairId], t), authDeps),
      async () => {
        const m = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
        const found = m.ok ? m.polls.find((x) => x.id === made.id) : undefined;
        return found ? [...(found.votePairIds ?? []), ...(found.sentPairIds ?? [])] : null;
      },
    );
    const next = afterDirectSend(r);
    if (next === 'link') return byLink();
    if (next === 'unsure') {
      if (visible.current) alertFailure(SEND_UNSURE.title, SEND_UNSURE.message);
      return;
    }
    setPolls((all) => all.map((x) => (x.id === made.id ? withSent(x, [pairId]) : x)));
    AccessibilityInfo.announceForAccessibility('친구에게 투표를 보냈어요');
  };

  /** 그곳 하나의 약속 화면을 연다. 이 친구가 골라져 있다. 쓸 수 없으면 글로 보낸다 */
  const plan = async (p: OverlapPlace) => {
    if (planningRef.current) return;
    planningRef.current = true;
    setPlanning(p.placeId);
    try {
      const ready = await pollsReady.soon();
      if (!visible.current) return;
      setCanPoll(ready);
      if (ready) router.push(planRoute({ placeId: p.placeId }, pairId) as never);
      else await Share.share({ message: planMessage(p) }).catch(() => undefined);
    } finally {
      planningRef.current = false;
      setPlanning(null);
    }
  };

  /** 만들어 둔 같은 투표를 다시 보낸다 */
  const resend = async (poll: OwnerPoll) => {
    if (planningRef.current) return;
    planningRef.current = true;
    setPlanning(`send:${poll.id}`);
    try {
      await sendToFriend(poll);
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
    putHandoffPlaces([], Date.now(), 'overlap', shown.current ? { id: pairId, nickname: shown.current.nickname } : null);
    router.push('/poll/new');
  };

  /** 방금 남긴 방문. 되돌릴 수 있게 기억한다 */
  const [justVisited, setJustVisited] = useState<VisitMarks>(new Map());
  const visit = async (p: OverlapPlace, visited: boolean) => {
    if (!supabase || running.current) return;
    const client = supabase;
    running.current = true;
    const set = (placeId: string, on: boolean) => setPlaceVisit((fn, args) => client.rpc(fn, args), placeId, on, null);
    const r = visited ? await set(p.placeId, true) : await undoVisit(client, p.placeId, justVisited, set);
    running.current = false;
    if (r === 'kept') {
      // 그 뒤에 쓴 한 줄이나 후기를 지우지 않는다
      alertFailure('기록을 그대로 뒀어요', '그 뒤에 남긴 한 줄이나 후기가 있어요. 되돌리려면 게시물 화면에서 바꿔 주세요.');
      setJustVisited((m) => new Map([...m].filter(([k]) => k !== p.placeId)));
    } else if (r.ok) {
      haptic(visited ? 'success' : 'selection');
      AccessibilityInfo.announceForAccessibility(visited ? '다녀온 곳으로 기록했어요' : '다녀온 기록을 되돌렸어요');
      setJustVisited((m) => {
        const next = new Map(m);
        if (visited) next.set(p.placeId, (r.ok && r.visit.visitedAt) || '');
        else next.delete(p.placeId);
        return next;
      });
      setData((d) => (d ? { ...d, places: d.places.map((x) => (x.placeId === p.placeId ? { ...x, visited } : x)) } : d));
      void refreshDrawerNudges();
      refreshPlanReminders();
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
    Alert.alert(`${nickname} 님과 연결을 끊을까요?`, '겹친 곳이 양쪽에서 바로 사라져요. 다시 연결해도 보던 목록은 돌아오지 않고, 겹친 곳이 매주 조금씩 나뉘어 열려요. 이미 안내한 곳은 다시 알리지 않아요. 알림은 보내지 않지만 친구 목록에서 보이지 않게 돼요.', [
      { text: '취소', style: 'cancel' },
      { text: '연결 끊기', style: 'destructive', onPress: () => void act(() => friendsApi.disconnect(pairId), leave) },
    ]);

  const block = (nickname: string) =>
    Alert.alert(`${nickname} 님을 차단할까요?`, '연결을 끊고 서로 초대를 쓸 수 없게 해요. 상대에게는 연결을 끊은 것과 똑같이 보여요.', [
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
  const shownPolls = new Set<string>();
  const hidden = data.places.length === 0 ? hiddenState(profile) : null;
  const votes = votesOfPair(inbox, pairId);
  /** 겹친 곳의 카드에서 열 수 없는 받은 약속 */
  const shares = sharesOfPair(inbox, pairId).filter((s) => !data.places.some((p) => shareOfPlace(inbox, pairId, p.placeName)?.shareId === s.shareId));
  return (
    <>
      {fresh ? <Muted>{`${data.nickname} 님과 연결됐어요. 시들기 전에, 같이 가요.`}</Muted> : null}
      {fresh && uid ? <AlertOffer key={uid} userId={uid} place="friend" /> : null}
      {votes.length > 0 ? (
        <FriendSection title="이 친구가 보낸 투표">
          {votes.map((v, i) => (
            <View key={v.shareId}>
              <Name>{v.title}</Name>
              <Muted>{voteLine(v)}</Muted>
              <Button label={v.voted ? '투표 보기' : '투표하기'} variant={i === 0 && !v.voted ? 'primary' : 'secondary'} accessibilityLabel={`${v.title}, ${v.voted ? '투표 보기' : '투표하기'}`} onPress={() => router.push(receivedRoute(v.token) as never)} />
            </View>
          ))}
        </FriendSection>
      ) : null}
      <Name>{hidden ? (hidden.until ? `둘 다 찜한 곳은 ${hidden.until}부터 다시 보여요` : '둘 다 찜한 곳을 잠시 숨기는 중이에요') : data.pending && data.places.length === 0 ? `${data.nickname} 님과 둘 다 찜한 곳을 찾고 있어요` : `${data.nickname} 님과 ${mutualLabel(data.places.length)}`}</Name>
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
      {newFirst(data.places, newIds).sort((a, b) => Number(a.visited) - Number(b.visited)).map((p) => {
        const map = p.kakaoMapUrl ?? p.naverMapUrl;
        const poll = pollOfPlace(polls, p.placeId, visits);
        const share = poll ? null : shareOfPlace(inbox, pairId, p.placeName);
        const vote = poll || share ? null : voteOfPlace(inbox, pairId, p.placeName);
        const sentHere = poll !== null && poll.decided === null && !poll.closed && poll.votePairIds?.includes(pairId) === true;
        const planLabel = planning === p.placeId ? '여는 중…' : '같이 가자고 하기';
        const went = p.visited && justVisited.has(p.placeId);
        // 같은 투표의 후보가 여럿이면 결과 버튼은 한 번만 보여 준다
        const samePoll = poll !== null && shownPolls.has(poll.id);
        if (poll) shownPolls.add(poll.id);
        const again = poll !== null || share !== null || vote !== null;
        const main = poll ? (
          <>
            <Muted>{samePoll ? '위와 같은 투표의 후보예요.' : sentHere ? `${data.nickname} 님에게 투표를 보냈어요 · ${pollStatus(poll)}` : poll.direct ? [reachedIds(poll).includes(pairId) ? `${data.nickname} 님에게 보낸 약속` : '내가 만든 약속', whenLabel(poll.planDate, poll.planTime)].filter(Boolean).join(' · ') : `내가 만든 투표: ${pollStatus(poll)}`}</Muted>
            {samePoll ? null : <Button label={poll.decided !== null ? '약속 보기' : '투표 결과 보기'} accessibilityLabel={`${p.placeName}, ${poll.decided !== null ? '약속 보기' : '투표 결과 보기'}`} onPress={() => router.push(pollRoute(poll.id, pairId) as never)} />}
          </>
        ) : share ? (
          <>
            <Muted>{`받은 약속: ${planLine(share)}`}</Muted>
            <Button label="받은 약속 보기" accessibilityLabel={`${p.placeName}, 받은 약속 보기`} onPress={() => router.push(shareRoute(share) as never)} />
          </>
        ) : vote ? (
          <>
            <Muted>{`받은 투표: ${voteLine(vote)}`}</Muted>
            <Button label={vote.voted ? '투표 보기' : '투표하기'} accessibilityLabel={`${p.placeName}, ${vote.voted ? '투표 보기' : '투표하기'}`} onPress={() => router.push(receivedRoute(vote.token) as never)} />
          </>
        ) : (
          <Button label={planLabel} disabled={planning !== null} accessibilityLabel={`${p.placeName}, ${planLabel}`} accessibilityHint={canPoll ? '이곳으로 약속을 만들어 친구에게 보내요' : '장소를 글로 보내요'} onPress={() => void plan(p)} />
        );
        return (
          <OverlapCard
            key={p.placeId}
            name={p.placeName}
            badge={[newIds.includes(p.placeId) ? '새로 겹친 곳' : null, p.visited ? '나는 가 봤어요' : null].filter(Boolean).join(' · ') || null}
            info={[p.category, p.address].filter(Boolean).join(' · ') || null}
            photo={(p.postId && photos.get(p.postId)) || null}
            action={main}
            links={
              <>
                {went && data.places.every((x) => x.visited) ? <NextTogether /> : null}
                {went && p.postId ? <TextLink label="한 줄 남기기" accessibilityLabel={`${p.placeName}, 한 줄 남기기`} onPress={() => router.push(`/post/${p.postId}`)} /> : null}
                {went ? <TextLink label="되돌리기" accessibilityLabel={`${p.placeName} 다녀온 기록 되돌리기`} onPress={() => void visit(p, false)} /> : null}
                {poll && !samePoll && canResendVote(poll) && !sentHere ? <TextLink label={planning === `send:${poll.id}` ? '보내는 중…' : `${data.nickname} 님에게 이 투표 보내기`} accessibilityLabel={`${p.placeName}, ${data.nickname} 님에게 이 투표 보내기`} disabled={planning !== null} onPress={() => void resend(poll)} /> : null}
                {canPoll && !again ? <TextLink label="투표로 정하기" accessibilityLabel={`${p.placeName}, 여러 곳 중에 투표로 정하기`} disabled={planning !== null} onPress={() => openDraft(data.places, p)} /> : null}
              </>
            }
            more={
              <>
                {p.visited ? null : <TextLink label="가 봤어요" accessibilityLabel={`${p.placeName} 가 봤어요`} onPress={() => void visit(p, true)} />}
                {map ? <TextLink label="지도" accessibilityLabel={`${p.placeName} 지도 보기`} onPress={() => void Linking.openURL(map).catch(() => alertFailure('지도를 열지 못했어요'))} /> : null}
                {p.postId && !went ? <TextLink label={p.visited ? '한 줄 남기기' : '게시물'} accessibilityLabel={p.visited ? `${p.placeName}, 한 줄 남기기` : `${p.placeName} 게시물 보기`} onPress={() => router.push(`/post/${p.postId}`)} /> : null}
                {poll && !samePoll && canResendVote(poll) && sentHere ? <TextLink label="링크도 보내기" accessibilityLabel={`${p.placeName}, 투표 링크도 보내기`} onPress={() => void sharePoll(poll)} /> : null}
                {again ? <TextLink label={planLabel} accessibilityLabel={`${p.placeName}, ${planLabel}`} disabled={planning !== null} onPress={() => void plan(p)} /> : null}
                {canPoll && again ? <TextLink label="투표로 정하기" accessibilityLabel={`${p.placeName}, 여러 곳 중에 투표로 정하기`} disabled={planning !== null} onPress={() => openDraft(data.places, p)} /> : null}
                <TextLink label="비교에서 빼기" accessibilityLabel={`${p.placeName} 비교에서 빼기`} onPress={() => hide(p)} />
              </>
            }
          />
        );
      })}
      {next ? <Muted>{`새로 저장한 곳이 겹치면 저녁에 알려 드리고, 전에 저장한 곳은 매주 월요일에 조금씩 보여요. 한꺼번에 보이면 서로의 나머지 목록을 짐작할 수 있어 한 주에 5곳까지만 보여요. ${next}.`}</Muted> : null}
      <FriendSection title="겹침 알림">
        <Name>이 친구와 겹치면 알리기</Name>
        <Muted>꺼도 겹친 곳은 이 목록에 보여요. 상대에게는 알리지 않아요.</Muted>
        <Switch
          value={data.alertOn}
          onValueChange={(v) => void act(() => friendsApi.setAlert(pairId, v), () => void load(), 'selection')}
          trackColor={{ true: colors.accent, false: colors.surfaceMuted }}
          accessibilityLabel={`${data.nickname} 님과 겹치면 알리기`}
        />
      </FriendSection>
      <FriendSection title="연결 관리">
        <TextLink label="연결 끊기나 차단" accessibilityLabel={`${data.nickname} 님과 연결 끊기나 차단`} onPress={() => Alert.alert(`${data.nickname} 님과의 연결`, undefined, [
          { text: '닫기', style: 'cancel' },
          { text: '연결 끊기', style: 'destructive', onPress: () => disconnect(data.nickname) },
          { text: '차단', style: 'destructive', onPress: () => block(data.nickname) },
        ])} />
      </FriendSection>
    </>
  );
}

/** 방금 남긴 방문을 되돌린다. 그 뒤에 기록이 바뀌었거나 후기를 썼으면 그대로 둔다 */
async function undoVisit(
  client: NonNullable<typeof supabase>,
  id: string,
  marks: VisitMarks,
  set: (placeId: string, on: boolean) => Promise<VisitOutcome>,
): Promise<VisitOutcome | 'kept'> {
  const sent: VisitOutcome[] = [];
  const { failed } = await undoVisits(
    new Map([[id, marks.get(id) ?? '']]),
    async (ids) => {
      const { data, error } = await client.from('places').select('id, visited_at, visit_note').in('id', [...ids]);
      return error ? null : toPlaceRows(data);
    },
    async (ids) => {
      const { data, error } = await client.from('course_stops').select('place_id, reviews(updated_at)').in('place_id', [...ids]);
      return error ? null : toReviewTimes(data);
    },
    async (placeId, on) => {
      const r = await set(placeId, on);
      sent.push(r);
      return r;
    },
  );
  return sent[0] ?? (failed.size > 0 ? { ok: false, kind: 'retry' } : 'kept');
}
