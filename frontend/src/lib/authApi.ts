import apiClient from './apiClient';

export const getKakaoLoginUrl = async (): Promise<string> => {
  const { data } = await apiClient.get<{ url: string }>('/api/auth/kakao');
  return data.url;
};
