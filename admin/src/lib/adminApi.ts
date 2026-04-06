import axios from "axios";

const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8080",
  headers: { "Content-Type": "application/json" },
});

export interface AdminUser {
  id: number;
  nickname: string | null;
  email: string | null;
  plan: "free" | "premium" | "admin";
  savedCount: number;
  createdAt: string | null;
}

export interface AdminUsersResponse {
  users: AdminUser[];
  total: number;
  page: number;
  size: number;
}

export const getUsers = async (params: {
  page?: number;
  size?: number;
  plan?: string;
  q?: string;
}): Promise<AdminUsersResponse> => {
  const { data } = await api.get<AdminUsersResponse>("/api/admin/users", {
    params,
  });
  return data;
};

export const updateUserPlan = async (
  userId: number,
  plan: string,
  expiresAt?: string,
): Promise<void> => {
  await api.patch(`/api/admin/users/${userId}/plan`, { plan, expiresAt });
};
