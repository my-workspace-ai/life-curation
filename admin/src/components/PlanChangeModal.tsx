"use client";

import { AdminUser, updateUserPlan } from "@/lib/adminApi";
import { useState } from "react";

const PLANS = ["free", "premium", "admin"] as const;
type Plan = (typeof PLANS)[number];

export default function PlanChangeModal({
  user,
  onClose,
  onSuccess,
}: {
  user: AdminUser;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [plan, setPlan] = useState<Plan>(user.plan);
  const [expiresAt, setExpiresAt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (plan === user.plan) {
      onClose();
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await updateUserPlan(
        user.id,
        plan,
        plan === "premium" && expiresAt ? expiresAt : undefined,
      );
      onSuccess();
      onClose();
    } catch {
      setError("플랜 변경에 실패했습니다.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <h2 className="text-base font-bold text-gray-900">플랜 변경</h2>
        <p className="mt-1 text-sm text-gray-500">
          {user.nickname ?? "(이름 없음)"}{" "}
          <span className="text-gray-400">({user.email ?? "-"})</span>
        </p>

        <div className="mt-4 flex gap-2">
          {PLANS.map((p) => (
            <button
              key={p}
              onClick={() => setPlan(p)}
              className={`flex-1 rounded-lg border py-2 text-sm font-medium transition-colors ${
                plan === p
                  ? "border-blue-500 bg-blue-50 text-blue-700"
                  : "border-gray-200 text-gray-600 hover:border-gray-400"
              }`}
            >
              {p}
            </button>
          ))}
        </div>

        {plan === "premium" && (
          <div className="mt-3">
            <label className="text-xs font-medium text-gray-600">만료일</label>
            <input
              type="datetime-local"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
          </div>
        )}

        {plan !== user.plan && (
          <p className="mt-3 text-sm text-gray-500">
            {user.plan} →{" "}
            <span className="font-semibold text-gray-800">{plan}</span> 으로
            변경합니다.
          </p>
        )}

        {error && <p className="mt-2 text-sm text-red-500">{error}</p>}

        <div className="mt-5 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 rounded-lg border border-gray-200 py-2.5 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
          >
            취소
          </button>
          <button
            onClick={handleSubmit}
            disabled={loading}
            className="flex-1 rounded-lg bg-blue-500 py-2.5 text-sm font-medium text-white hover:bg-blue-600 transition-colors disabled:opacity-50"
          >
            {loading ? "변경 중..." : "변경"}
          </button>
        </div>
      </div>
    </div>
  );
}
