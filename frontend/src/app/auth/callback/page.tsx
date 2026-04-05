import { Suspense } from 'react';
import CallbackHandler from './CallbackHandler';

export default function AuthCallbackPage() {
  return (
    <main className="flex min-h-screen items-center justify-center">
      <Suspense fallback={<p className="text-sm text-gray-500">로그인 처리 중...</p>}>
        <CallbackHandler />
      </Suspense>
    </main>
  );
}
