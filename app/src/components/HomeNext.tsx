import { useCallback, useRef, useState } from 'react';
import { router } from 'expo-router';
import { Keyboard, StyleSheet } from 'react-native';

import { Card } from '@/components/Card';
import { Divider, FriendRow } from '@/components/friends/FriendUi';
import { homeFriendLine, type FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { homePlan } from '@/lib/planReminder';
import { loadPlans, steady } from '@/lib/planReminderSync';
import { homePoll, homePollLine, pollTitle, type OwnerPoll } from '@/lib/polls';
import { peekInbox } from '@/lib/receivedApi';
import { homeChanged, homeReceived } from '@/lib/receivedPlans';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { spacing } from '@/theme/tokens';

/**
 * 홈의 이어서 하기: 새로 받았거나 담지 않은 약속, 바뀐 약속, 오늘이나 내일의 약속, 친구 연결의 다음 할 일, 진행 중인 투표. 알림이 없는 일을 다시 찾을 수 있게 한다.
 * 친구 이름과 수, 장소 이름은 보여 주지 않고, 읽지 못하면 소개 문구만 남긴다.
 */
export function HomeNext({ userId }: { userId: string | null }) {
  const [found, setFound] = useState<{ uid: string; friends: FriendState | null; poll: OwnerPoll | null; plan: ReturnType<typeof homePlan>; received: ReturnType<typeof homeReceived>; changed: ReturnType<typeof homeChanged> } | null>(null);
  const turn = useRef(0);

  const load = useCallback(() => {
    if (userId === null) return;
    const mine = ++turn.current;
    void (async () => {
      const box = peekInbox().catch(() => null);
      const [friends, plans, inbox] = await Promise.all([friendsApi.state(), loadPlans(box).catch(() => null), box]);
      if (mine !== turn.current) return;
      const plan = plans?.complete ? homePlan(steady(plans), plans.polls, plans.visits, new Date()) : null;
      // 약속 줄이 여는 투표를 아래에 한 번 더 보여 주지 않는다
      const poll = plans ? homePoll(plans.polls.filter((p) => `/poll/${p.id}` !== plan?.route), plans.visits) : null;
      setFound({ uid: userId, friends: friends.ok ? friends.value : null, poll, plan, received: homeReceived(inbox), changed: homeChanged(inbox) });
    })();
  }, [userId]);
  const leave = useCallback(() => {
    turn.current += 1;
  }, []);
  useForegroundFocus(load, leave);

  // 로그아웃하거나 계정이 바뀌면 앞 회원의 값을 그리지 않는다
  const mine = found !== null && found.uid === userId ? found : null;
  return (
    <Card style={styles.card}>
      {mine?.received ? (
        <>
          <FriendRow
            label="받은 약속"
            value={mine.received.value}
            hint="받은 약속을 열어요"
            onPress={() => {
              Keyboard.dismiss();
              if (mine.received) router.push(mine.received.route as never);
            }}
          />
          <Divider />
        </>
      ) : null}
      {mine?.changed ? (
        <>
          <FriendRow
            label="바뀐 약속"
            value={mine.changed.value}
            hint="바뀐 약속을 보고 다시 담아요"
            onPress={() => {
              Keyboard.dismiss();
              if (mine.changed) router.push(mine.changed.route as never);
            }}
          />
          <Divider />
        </>
      ) : null}
      {mine?.plan ? (
        <>
          <FriendRow
            label={mine.plan.label}
            value={mine.plan.value}
            hint="약속을 열어요"
            onPress={() => {
              Keyboard.dismiss();
              if (mine.plan) router.push(mine.plan.route as never);
            }}
          />
          <Divider />
        </>
      ) : null}
      <FriendRow
        label="둘 다 찜한 곳"
        value={homeFriendLine(mine?.friends ?? null)}
        hint="친구를 연결하고 둘 다 찜한 곳을 봐요"
        onPress={() => {
          Keyboard.dismiss();
          router.push('/friends');
        }}
      />
      {mine?.poll ? (
        <>
          <Divider />
          <FriendRow
            label={pollTitle(mine.poll)}
            value={homePollLine(mine.poll)}
            hint="보낸 투표의 결과를 봐요"
            onPress={() => {
              Keyboard.dismiss();
              if (mine.poll) router.push(`/poll/${mine.poll.id}`);
            }}
          />
        </>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: spacing.md, paddingVertical: spacing.lg } });
