'use client';

import { useState } from 'react';
import { analyzePlaces } from '@/lib/placeApi';
import { Place } from '@/types/place';
import PlaceCard from './PlaceCard';

export default function AnalyzeForm() {
  const [url, setUrl] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;

    setLoading(true);
    setError(null);
    setPlaces([]);

    try {
      const result = await analyzePlaces({ youtubeUrl: url.trim() });
      setPlaces(result);
    } catch {
      setError('분석에 실패했습니다. YouTube URL을 확인하거나 잠시 후 다시 시도해주세요.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="w-full max-w-2xl mx-auto">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <label htmlFor="youtube-url" className="text-sm font-medium text-gray-700">
          YouTube URL
        </label>
        <div className="flex gap-2">
          <input
            id="youtube-url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://youtube.com/shorts/..."
            disabled={loading}
            className="flex-1 rounded-lg border border-gray-300 px-4 py-2.5 text-sm outline-none
                       focus:border-red-500 focus:ring-2 focus:ring-red-100
                       disabled:bg-gray-50 disabled:text-gray-400"
          />
          <button
            type="submit"
            disabled={loading || !url.trim()}
            className="rounded-lg bg-red-500 px-5 py-2.5 text-sm font-medium text-white
                       hover:bg-red-600 transition-colors
                       disabled:bg-gray-300 disabled:cursor-not-allowed"
          >
            {loading ? '분석 중...' : '분석하기'}
          </button>
        </div>
      </form>

      {loading && (
        <div className="mt-10 flex flex-col items-center gap-3 text-gray-500">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-gray-200 border-t-red-500" />
          <p className="text-sm">영상에서 장소를 추출하고 있습니다...</p>
        </div>
      )}

      {error && (
        <div className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {error}
        </div>
      )}

      {places.length > 0 && (
        <div className="mt-8">
          <p className="mb-4 text-sm text-gray-500">
            장소 <span className="font-semibold text-gray-800">{places.length}개</span> 발견
          </p>
          <div className="flex flex-col gap-4">
            {places.map((place, i) => (
              <PlaceCard key={i} place={place} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
