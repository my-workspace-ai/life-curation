import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';

import { Button } from '@/components/Button';
import { TextLink } from '@/components/friends/FriendUi';
import { alertFailure } from '@/lib/haptics';
import { nextTogetherRoute } from '@/lib/togetherPlan';
import { clearPollDraft, putHandoffPrompt } from '@/lib/polls';

/** 다녀온 뒤: 겹친 곳이 남은 친구의 화면, 없으면 추천 화면을 연다 */
export function NextTogether({ primary = false }: { /** 화면의 주 버튼으로 보여 줄지 */ primary?: boolean }) {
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
    if (route === '/poll/new') {
      // 다녀온 동네에서 고르던 앞의 후보를 다시 열지 않는다
      clearPollDraft();
      putHandoffPrompt('');
    }
    router.push(route as never);
  };
  const label = busy ? '여는 중…' : '또 같이 갈 곳';
  if (primary) return <Button label={label} accessibilityLabel="또 같이 갈 곳 보기" disabled={busy} onPress={() => void open()} />;
  return <TextLink label={label} accessibilityLabel="또 같이 갈 곳 보기" disabled={busy} onPress={() => void open()} />;
}
