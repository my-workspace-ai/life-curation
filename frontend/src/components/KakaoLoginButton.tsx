'use client';

import { getKakaoLoginUrl } from '@/lib/authApi';
import { useState } from 'react';

export default function KakaoLoginButton() {
  const [loading, setLoading] = useState(false);

  const handleLogin = async () => {
    setLoading(true);
    try {
      const url = await getKakaoLoginUrl();
      window.location.href = url;
    } catch {
      setLoading(false);
    }
  };

  return (
    <button
      onClick={handleLogin}
      disabled={loading}
      className="flex w-full items-center justify-center gap-3 rounded-xl bg-[#FEE500] py-3.5 text-sm font-semibold text-[#191919] transition-opacity hover:opacity-90 disabled:opacity-50"
    >
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M9 0C4.03 0 0 3.23 0 7.22c0 2.57 1.7 4.83 4.26 6.1L3.18 17.1a.27.27 0 00.4.3l4.6-3.04c.27.03.55.04.82.04 4.97 0 9-3.23 9-7.22S13.97 0 9 0z"
          fill="#191919"
        />
      </svg>
      {loading ? '로그인 중...' : '카카오로 시작하기'}
    </button>
  );
}
