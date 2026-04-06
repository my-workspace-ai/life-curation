'use client';

import { useRouter } from 'next/navigation';

export default function UpgradeModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <h2 className="text-base font-bold text-gray-900">저장 한도에 도달했습니다</h2>
        <p className="mt-2 text-sm text-gray-500">
          Free 플랜은 최대 30개까지 장소를 저장할 수 있습니다.
        </p>
        <ul className="mt-4 space-y-1.5 text-sm text-gray-600">
          <li className="flex items-center gap-2">
            <span className="text-red-500">•</span> 무제한 장소 저장
          </li>
          <li className="flex items-center gap-2">
            <span className="text-red-500">•</span> 다른 유저 장소 탐색
          </li>
        </ul>
        <div className="mt-6 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 rounded-lg border border-gray-200 py-2.5 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
          >
            나중에
          </button>
          <button
            onClick={() => {
              onClose();
              router.push('/upgrade');
            }}
            className="flex-1 rounded-lg bg-red-500 py-2.5 text-sm font-medium text-white hover:bg-red-600 transition-colors"
          >
            업그레이드 하기
          </button>
        </div>
      </div>
    </div>
  );
}
