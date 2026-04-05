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

export const getMyPlaces = async (): Promise<Place[]> => {
  const { data } = await apiClient.get<Place[]>('/api/places');
  return data;
};

export const deletePlace = async (id: number): Promise<void> => {
  await apiClient.delete(`/api/places/${id}`);
};
