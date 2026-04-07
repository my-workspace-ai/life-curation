import DevLoginButton from '@/components/DevLoginButton';
import KakaoLoginButton from '@/components/KakaoLoginButton';

const isDevMode = process.env.NEXT_PUBLIC_DEV_MODE === 'true';

export default function LoginPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-sm rounded-2xl bg-white px-8 py-12 shadow-sm">
        <div className="mb-10 text-center">
          <h1 className="text-2xl font-bold text-gray-900">Life Curation</h1>
          <p className="mt-2 text-sm text-gray-500">나만의 장소를 큐레이션하세요</p>
        </div>
        <KakaoLoginButton />
        {isDevMode && <DevLoginButton />}
      </div>
    </main>
  );
}
