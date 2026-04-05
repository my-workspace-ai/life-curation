import apiClient from './apiClient';
import { AnalyzeRequest, Place } from '@/types/place';

export const analyzePlaces = async (request: AnalyzeRequest): Promise<Place[]> => {
  const { data } = await apiClient.post<Place[]>('/api/places/analyze', request);
  return data;
};

export const savePlaces = async (places: Place[]): Promise<Place[]> => {
  const { data } = await apiClient.post<Place[]>('/api/places', { places });
  return data;
};
