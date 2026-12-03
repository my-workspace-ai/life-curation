import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';

import { TextLink } from '@/components/friends/FriendUi';
import { alertFailure } from '@/lib/haptics';
import { nextTogetherRoute } from '@/lib/togetherPlan';
import { putHandoffPrompt } from '@/lib/polls';

/** 다녀온 뒤: 겹친 곳이 남은 친구의 화면, 없으면 추천 화면을 연다 */
export function NextTogether() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const visible = useRef(true);
  useFocusEffect(useCallback(() => {
    visible.current = true;
    return () => { visible.current = false; };
  }, []));
  const open = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const route = await nextTogetherRoute().catch(() => null);
    running.current = false;
    setBusy(false);
    if (!visible.current) return;
    if (route === null) return alertFailure('추천과 투표를 준비하고 있어요', '서버 설정이 끝나면 쓸 수 있어요.');
    if (route === '/poll/new') putHandoffPrompt('');
    router.push(route as never);
  };
  return <TextLink label={busy ? '여는 중…' : '또 같이 갈 곳'} accessibilityLabel="또 같이 갈 곳 보기" disabled={busy} onPress={() => void open()} />;
}
