'use client';

import { saveToken } from '@/lib/token';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

export default function CallbackHandler() {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    const token = searchParams.get('token');
    if (token) {
      saveToken(token);
      router.replace('/');
    } else {
      router.replace('/login');
    }
  }, [router, searchParams]);

  return <p className="text-sm text-gray-500">로그인 처리 중...</p>;
}
