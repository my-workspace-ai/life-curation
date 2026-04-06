import apiClient from './apiClient';

export interface PlanInfo {
  plan: 'free' | 'premium' | 'admin';
  savedCount: number;
  limit: number | null;
  expiresAt: string | null;
}

export const getMyPlan = async (): Promise<PlanInfo> => {
  const { data } = await apiClient.get<PlanInfo>('/api/users/me/plan');
  return data;
};
