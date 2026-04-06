"use client";

import PlanChangeModal from "@/components/PlanChangeModal";
import { AdminUser, getUsers } from "@/lib/adminApi";
import { useCallback, useEffect, useState } from "react";

const PLAN_FILTERS = ["전체", "free", "premium", "admin"] as const;

const PLAN_BADGE: Record<string, string> = {
  free: "bg-gray-100 text-gray-600",
  premium: "bg-purple-100 text-purple-700",
  admin: "bg-blue-100 text-blue-700",
};

export default function UsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [planFilter, setPlanFilter] = useState("전체");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [modalUser, setModalUser] = useState<AdminUser | null>(null);

  const SIZE = 20;

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getUsers({
        page,
        size: SIZE,
        plan: planFilter === "전체" ? undefined : planFilter,
        q: search || undefined,
      });
      setUsers(res.users);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  }, [page, planFilter, search]);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  const totalPages = Math.ceil(total / SIZE);

  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      {modalUser && (
        <PlanChangeModal
          user={modalUser}
          onClose={() => setModalUser(null)}
          onSuccess={fetchUsers}
        />
      )}

      <h1 className="text-xl font-bold text-gray-900">Admin 관리 툴</h1>

      {/* 필터 & 검색 */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="flex gap-2">
          {PLAN_FILTERS.map((f) => (
            <button
              key={f}
              onClick={() => {
                setPlanFilter(f);
                setPage(0);
              }}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                planFilter === f
                  ? "bg-blue-500 text-white"
                  : "border border-gray-200 bg-white text-gray-600 hover:border-blue-300"
              }`}
            >
              {f}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q);
            setPage(0);
          }}
          className="ml-auto flex gap-2"
        >
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="이름 / 이메일 검색"
            className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
          />
          <button
            type="submit"
            className="rounded-lg bg-blue-500 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-600 transition-colors"
          >
            검색
          </button>
        </form>
      </div>

      {/* 테이블 */}
      <div className="mt-4 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50 text-left text-xs text-gray-500">
              <th className="px-5 py-3 font-medium">이름</th>
              <th className="px-5 py-3 font-medium">이메일</th>
              <th className="px-5 py-3 font-medium">플랜</th>
              <th className="px-5 py-3 font-medium">저장 수</th>
              <th className="px-5 py-3 font-medium">가입일</th>
              <th className="px-5 py-3 font-medium"></th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="py-16 text-center text-gray-400">
                  <div className="flex justify-center">
                    <div className="h-6 w-6 animate-spin rounded-full border-4 border-gray-200 border-t-blue-500" />
                  </div>
                </td>
              </tr>
            ) : users.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="py-16 text-center text-sm text-gray-400"
                >
                  유저가 없습니다.
                </td>
              </tr>
            ) : (
              users.map((user) => (
                <tr
                  key={user.id}
                  className="border-b border-gray-50 hover:bg-gray-50/50"
                >
                  <td className="px-5 py-3 font-medium text-gray-800">
                    {user.nickname ?? (
                      <span className="text-gray-400">(없음)</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-gray-500">
                    {user.email ?? "-"}
                  </td>
                  <td className="px-5 py-3">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${PLAN_BADGE[user.plan] ?? "bg-gray-100 text-gray-600"}`}
                    >
                      {user.plan}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-gray-600">
                    {user.plan === "admin" ? (
                      <span className="text-gray-400">-</span>
                    ) : (
                      `${user.savedCount}개`
                    )}
                  </td>
                  <td className="px-5 py-3 text-gray-400">
                    {user.createdAt
                      ? new Date(user.createdAt).toLocaleDateString("ko-KR")
                      : "-"}
                  </td>
                  <td className="px-5 py-3">
                    <button
                      onClick={() => setModalUser(user)}
                      className="rounded-md border border-gray-200 px-3 py-1 text-xs text-gray-600 hover:border-blue-300 hover:text-blue-600 transition-colors"
                    >
                      플랜 변경
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* 페이지네이션 */}
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-4 text-sm">
          <button
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={page === 0}
            className="rounded-lg border border-gray-200 px-4 py-2 text-gray-600 hover:bg-gray-50 disabled:opacity-40 transition-colors"
          >
            이전
          </button>
          <span className="text-gray-500">
            {page + 1} / {totalPages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            disabled={page >= totalPages - 1}
            className="rounded-lg border border-gray-200 px-4 py-2 text-gray-600 hover:bg-gray-50 disabled:opacity-40 transition-colors"
          >
            다음
          </button>
        </div>
      )}
      <p className="mt-2 text-center text-xs text-gray-400">총 {total}명</p>
    </div>
  );
}
