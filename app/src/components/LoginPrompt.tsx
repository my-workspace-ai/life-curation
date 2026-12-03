import { useEffect } from 'react';

import { FriendLogin } from '@/components/friends/FriendLogin';
import { Message } from '@/components/Message';
import { clearLoginReturn, putLoginReturn } from '@/lib/onboardingFlow';

/** 보던 화면에서 로그인한다. path 는 로그인 콜백이 라우터로도 들어올 때(Android) 돌아올 화면 */
export function LoginPrompt({ body, path, onSignedIn }: { body: string; path: string; onSignedIn?: () => void }) {
  useEffect(() => {
    putLoginReturn(path);
    return () => clearLoginReturn(path);
  }, [path]);
  return (
    <Message title="로그인이 필요해요" body={body}>
      <FriendLogin onSignedIn={onSignedIn} />
    </Message>
  );
}
