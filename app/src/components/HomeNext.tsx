import { useCallback, useRef, useState } from 'react';
import { router } from 'expo-router';
import { Keyboard, StyleSheet } from 'react-native';

import { Card } from '@/components/Card';
import { Divider, FriendRow } from '@/components/friends/FriendUi';
import { authDeps } from '@/lib/auth';
import { homeFriendLine, type FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { homePollLine, pollInProgress, pollsClient, pollsReady, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { spacing } from '@/theme/tokens';

/**
 * 홈의 이어서 하기: 친구 연결의 다음 할 일과 진행 중인 투표. 알림이 없는 일을 다시 찾을 수 있게 한다.
 * 친구 이름과 수, 장소 이름은 보여 주지 않고, 읽지 못하면 소개 문구만 남긴다.
 */
export function HomeNext({ userId }: { userId: string | null }) {
  const [found, setFound] = useState<{ uid: string; friends: FriendState | null; poll: OwnerPoll | null } | null>(null);
  const turn = useRef(0);

  const load = useCallback(() => {
    if (userId === null) return;
    const mine = ++turn.current;
    void (async () => {
      const [friends, polls] = await Promise.all([
        friendsApi.state(),
        pollsReady.check().then((ready) => (ready ? withPollsAuth((t) => pollsClient.mine(t), authDeps) : null)),
      ]);
      if (mine !== turn.current) return;
      const poll = polls?.ok ? (polls.polls.find((p) => pollInProgress(p)) ?? null) : null;
      setFound({ uid: userId, friends: friends.ok ? friends.value : null, poll });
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
            label={mine.poll.title}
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
