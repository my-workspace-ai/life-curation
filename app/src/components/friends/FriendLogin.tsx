import { useState } from 'react';

import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { signInWithKakao } from '@/lib/auth';
import { alertFailure } from '@/lib/haptics';

/** 친구 화면 안에서 로그인한다 (초대 코드를 잃지 않도록 다른 화면으로 보내지 않는다) */
export function FriendLogin({ onSignedIn, label }: { onSignedIn?: () => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  const login = async () => {
    setBusy(true);
    try {
      const r = await signInWithKakao();
      if (r.ok) onSignedIn?.();
      else if (!r.cancelled) alertFailure('로그인하지 못했어요', r.message);
    } catch {
      alertFailure('로그인하지 못했어요');
    } finally {
      setBusy(false);
    }
  };
  return <KakaoLoginButton onPress={() => void login()} loading={busy} label={label} />;
}
