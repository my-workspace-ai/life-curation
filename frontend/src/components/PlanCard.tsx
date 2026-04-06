'use client';

import { PlanInfo } from '@/lib/userApi';
import Link from 'next/link';

export default function PlanCard({ plan }: { plan: PlanInfo }) {
  if (plan.plan === 'premium') {
    return (
      <div className="mb-6 rounded-xl border border-purple-200 bg-purple-50 p-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-purple-700">✨ Premium 플랜</p>
            <p className="mt-0.5 text-sm text-purple-600">
              저장된 장소: {plan.savedCount}개 (무제한)
            </p>
            {plan.expiresAt && (
              <p className="mt-0.5 text-xs text-purple-500">
                만료일: {new Date(plan.expiresAt).toLocaleDateString('ko-KR')}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (plan.plan === 'admin') {
    return (
      <div className="mb-6 rounded-xl border border-gray-200 bg-gray-50 p-4">
        <p className="text-sm font-semibold text-gray-700">🛠 Admin 플랜</p>
        <p className="mt-0.5 text-sm text-gray-600">저장된 장소: {plan.savedCount}개 (무제한)</p>
      </div>
    );
  }

  // free plan
  const limit = plan.limit ?? 30;
  const percent = Math.min(Math.round((plan.savedCount / limit) * 100), 100);

  return (
    <div className="mb-6 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-gray-700">Free 플랜</p>
        <Link
          href="/upgrade"
          className="rounded-full bg-red-500 px-3 py-1 text-xs font-medium text-white hover:bg-red-600 transition-colors"
        >
          업그레이드
        </Link>
      </div>
      <p className="mt-1 text-sm text-gray-500">
        저장된 장소: {plan.savedCount} / {limit}개
      </p>
      <div className="mt-2 h-2 w-full rounded-full bg-gray-100">
        <div
          className="h-2 rounded-full bg-red-400 transition-all"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="mt-1 text-right text-xs text-gray-400">{percent}%</p>
    </div>
  );
}
