import { Fragment, useCallback, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { router } from 'expo-router';
import { AccessibilityInfo, Keyboard, StyleSheet } from 'react-native';

import { Card } from '@/components/Card';
import { Divider, FriendRow, LinkRow, TextLink } from '@/components/friends/FriendUi';
import { NextTogether } from '@/components/NextTogether';
import { homeConnectLine } from '@/lib/connect';
import { peekConnectRequests } from '@/lib/connectApi';
import type { FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { homeAppointments, homeChangedLine, homeMissedLine, homeOverlapLine, homeReceivedLines, homeTimingLines, shownPolls, type HomeLine, type HomeMissedLine } from '@/lib/homeNext';
import type { SavedPost } from '@/lib/myPosts';
import { setLater } from '@/lib/planLater';
import { loadPlans, steady } from '@/lib/planReminderSync';
import { homePoll, homePollLine, pollTitle, type OwnerPoll } from '@/lib/polls';
import { peekInbox } from '@/lib/receivedApi';
import { homeCancelled } from '@/lib/receivedPlans';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { spacing } from '@/theme/tokens';

interface Found {
  uid: string;
  friends: FriendState | null;
  poll: OwnerPoll | null;
  plans: HomeLine[];
  missed: HomeMissedLine | null;
  received: HomeLine[];
  changed: HomeLine | null;
  cancelled: HomeLine | null;
  /** 받은 연결 요청 */
  connect: HomeLine | null;
}

export interface HomeNextHandle {
  reload: () => Promise<void>;
}

/**
 * 홈의 다음 할 일: 오늘과 다가오는 약속, 바뀌거나 취소된 약속, 받은 약속과 투표, 연결 요청, 다녀왔는지 물을 지난 약속, 곧 끝나거나 곧 잊힐 곳, 둘 다 찜한 곳, 진행 중인 투표.
 * 같은 약속은 한 줄만 보인다 (lib/homeNext.ts). 읽지 못한 줄은 보이지 않는다.
 * 할 일이 하나도 없으면 카드를 그리지 않는다. 둘 다 찜한 곳은 연결한 친구나 기다리는 연결이 있을 때만 보인다 (docs/product/ux-simplify.md 3-1절).
 */
export function HomeNext({ userId, posts, ref }: { userId: string | null; posts: SavedPost[] | null; ref?: Ref<HomeNextHandle> }) {
  const [found, setFound] = useState<Found | null>(null);
  /** 방금 "다음에 갈게요"를 누른 약속. 화면을 떠날 때까지 이어서 할 일을 보여 준다 */
  const [later, setLaterLine] = useState<{ uid: string; line: HomeMissedLine } | null>(null);
  const turn = useRef(0);

  const reload = useCallback(async () => {
    if (userId === null) return;
    const mine = ++turn.current;
    const box = peekInbox().catch(() => null);
    const [friends, plans, inbox, requests] = await Promise.all([friendsApi.state(), loadPlans(box).catch(() => null), box, peekConnectRequests(userId).catch(() => null)]);
    if (mine !== turn.current) return;
    const now = new Date();
    const friend = friends.ok ? friends.value : null;
    const courses = plans?.complete ? steady(plans) : [];
    const shown = plans?.complete ? homeAppointments(courses, plans.polls, plans.visits, inbox, friend, now, plans.times) : { list: [], lines: [] };
    const missed = plans?.complete ? homeMissedLine(courses, plans.polls, plans.visits, plans.later, inbox, friend, now) : null;
    // 약속 줄이 여는 투표를 아래에 한 번 더 보여 주지 않는다
    const used = plans ? shownPolls(missed ? [...shown.list, { kind: missed.route.startsWith('/poll/') ? 'poll' : 'course', id: missed.id }] : shown.list, courses, plans.polls) : new Set<string>();
    const poll = plans ? homePoll(plans.polls.filter((p) => !used.has(p.id)), plans.visits) : null;
    setFound({ uid: userId, friends: friend, poll, plans: shown.lines, missed, received: homeReceivedLines(inbox, now), changed: homeChangedLine(inbox, now), cancelled: homeCancelled(inbox, now), connect: homeConnectLine(requests) });
  }, [userId]);
  const load = useCallback(() => void reload().catch(() => console.log('[home] next load failed')), [reload]);
  useImperativeHandle(ref, () => ({ reload }), [reload]);
  const leave = useCallback(() => {
    turn.current += 1;
    setLaterLine(null);
  }, []);
  useForegroundFocus(load, leave);

  // 로그아웃하거나 계정이 바뀌면 앞 회원의 값을 그리지 않는다
  const mine = found !== null && found.uid === userId ? found : null;
  /** 이 날짜의 약속은 더 묻지 않는다. 다시 읽으면서 다음 날 알림도 지운다 */
  const goLater = async () => {
    const missed = mine?.missed;
    if (!missed || !mine) return;
    setLaterLine({ uid: mine.uid, line: missed });
    AccessibilityInfo.announceForAccessibility('다음에 가기로 했어요. 날짜를 다시 잡거나 또 같이 갈 곳을 볼 수 있어요');
    setFound((f) => (f && f.missed?.id === missed.id ? { ...f, missed: null } : f));
    await setLater(missed.id, missed.date, true);
    load();
  };
  const put = later !== null && later.uid === userId ? later.line : null;
  const go = (route: string) => {
    Keyboard.dismiss();
    router.push(route as never);
  };
  const lineRow = (line: HomeLine) => (
    <FriendRow
      key={`${line.label} ${line.route}`}
      label={line.label}
      value={line.value}
      hint={line.hint}
      onPress={() => go(line.route)}
    />
  );
  const timing = posts ? homeTimingLines(posts, new Date()) : [];
  // 친구를 연결하지 않았으면 홈에서 친구 기능을 소개하지 않는다 (진입은 "같이 가기" 탭)
  const friend = mine?.friends ?? null;
  const friendNews = friend !== null && friend.friends.length + friend.requests.length + friend.waiting.length > 0;
  const lines = [...(mine?.plans ?? []), mine?.changed, mine?.cancelled, ...(mine?.received ?? []), mine?.connect].filter((l): l is HomeLine => l != null);
  const missed = mine?.missed ?? null;
  const items: ReactNode[] = [
    ...lines.map(lineRow),
    missed ? (
      <Fragment key="missed">
        <FriendRow label={missed.label} value={missed.value} hint={missed.hint} onPress={() => go(missed.route)} />
        <LinkRow>
          <TextLink label="다음에 갈게요" accessibilityLabel={`${missed.label} 다음에 갈게요`} onPress={() => void goLater()} />
        </LinkRow>
      </Fragment>
    ) : null,
    put ? (
      <Fragment key="later">
        <FriendRow label="다음에 가기로 했어요" value={put.value} hint="약속을 열어요" onPress={() => go(put.route)} />
        <LinkRow>
          <TextLink label="날짜 다시 잡기" accessibilityLabel={`${put.value} 날짜 다시 잡기`} onPress={() => go(`${put.route}?date=1`)} />
          {put.friendId ? <TextLink label="또 같이 갈 곳" accessibilityLabel="또 같이 갈 곳 보기" onPress={() => go(`/friends/${put.friendId}`)} /> : <NextTogether />}
        </LinkRow>
      </Fragment>
    ) : null,
    ...timing.map(lineRow),
    friendNews ? (
      <FriendRow key="overlap" label="둘 다 찜한 곳" value={homeOverlapLine(friend)} hint="연결한 친구와 둘 다 찜한 곳을 봐요" onPress={() => go('/friends')} />
    ) : null,
    mine?.poll ? (
      <FriendRow key="poll" label={pollTitle(mine.poll)} value={homePollLine(mine.poll)} hint="보낸 투표의 결과를 봐요" onPress={() => go(`/poll/${mine.poll?.id}`)} />
    ) : null,
  ].filter((n) => n !== null);
  if (items.length === 0) return null;
  return (
    <Card style={styles.card}>
      {items.map((n, k) => (
        <Fragment key={k}>
          {k > 0 ? <Divider /> : null}
          {n}
        </Fragment>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: spacing.md, paddingVertical: spacing.lg } });
