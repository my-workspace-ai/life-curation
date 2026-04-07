'use client';

import apiClient from '@/lib/apiClient';
import { saveToken } from '@/lib/token';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

export default function DevLoginButton() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  const handleDevLogin = async () => {
    setLoading(true);
    try {
      const { data } = await apiClient.post<{ token: string }>('/api/auth/dev-login');
      saveToken(data.token);
      router.push('/');
    } catch {
      alert('Dev 로그인 실패 — 백엔드가 APP_DEV_MODE=true 로 실행 중인지 확인하세요.');
      setLoading(false);
    }
  };

  return (
    <button
      onClick={handleDevLogin}
      disabled={loading}
      className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 py-3.5 text-sm font-medium text-gray-500 transition-colors hover:border-gray-400 hover:text-gray-700 disabled:opacity-50"
    >
      🛠 {loading ? '로그인 중...' : '개발 로그인 (로컬 전용)'}
    </button>
  );
}
