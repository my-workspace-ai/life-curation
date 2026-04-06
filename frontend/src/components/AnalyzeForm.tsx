'use client';

import { analyzePlaces, savePlaces } from '@/lib/placeApi';
import { Place } from '@/types/place';
import axios from 'axios';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import PlaceCard from './PlaceCard';
import UpgradeModal from './UpgradeModal';

export default function AnalyzeForm() {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setLoading(true);
    setError(null);
    setPlaces([]);
    setSelected(new Set());
    try {
      const result = await analyzePlaces({ youtubeUrl: url.trim() });
      setPlaces(result);
      setSelected(new Set(result.map((_, i) => i)));
    } catch {
      setError('분석에 실패했습니다. YouTube URL을 확인하거나 잠시 후 다시 시도해주세요.');
    } finally {
      setLoading(false);
    }
  };

  const toggleSelect = (index: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const toggleAll = () => {
    setSelected(selected.size === places.length ? new Set() : new Set(places.map((_, i) => i)));
  };

  const handleSave = async () => {
    const toSave = places.filter((_, i) => selected.has(i));
    if (toSave.length === 0) return;
    setSaving(true);
    try {
      await savePlaces(toSave);
      router.push('/my-places');
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        setShowUpgradeModal(true);
      } else {
        setError('저장에 실패했습니다. 다시 시도해주세요.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="w-full max-w-2xl mx-auto">
      {showUpgradeModal && <UpgradeModal onClose={() => setShowUpgradeModal(false)} />}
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
            className="flex-1 rounded-lg border border-gray-300 px-4 py-2.5 text-sm outline-none focus:border-red-500 focus:ring-2 focus:ring-red-100 disabled:bg-gray-50 disabled:text-gray-400"
          />
          <button
            type="submit"
            disabled={loading || !url.trim()}
            className="rounded-lg bg-red-500 px-5 py-2.5 text-sm font-medium text-white hover:bg-red-600 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed"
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
          <div className="mb-4 flex items-center justify-between">
            <p className="text-sm text-gray-500">
              장소 <span className="font-semibold text-gray-800">{places.length}개</span> 발견
            </p>
            <button onClick={toggleAll} className="text-xs text-gray-500 hover:text-gray-700">
              {selected.size === places.length ? '전체 해제' : '전체 선택'}
            </button>
          </div>

          <div className="flex flex-col gap-3">
            {places.map((place, i) => (
              <div
                key={i}
                className={`flex gap-3 rounded-xl border p-1 transition-colors cursor-pointer ${
                  selected.has(i) ? 'border-red-200 bg-red-50/30' : 'border-gray-100'
                }`}
                onClick={() => toggleSelect(i)}
              >
                <div className="flex items-start pt-4 pl-2">
                  <input
                    type="checkbox"
                    checked={selected.has(i)}
                    onChange={() => toggleSelect(i)}
                    onClick={(e) => e.stopPropagation()}
                    className="h-4 w-4 rounded accent-red-500"
                  />
                </div>
                <div className="flex-1">
                  <PlaceCard place={place} />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 flex justify-end">
            <button
              onClick={handleSave}
              disabled={saving || selected.size === 0}
              className="rounded-lg bg-red-500 px-6 py-2.5 text-sm font-medium text-white hover:bg-red-600 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed"
            >
              {saving ? '저장 중...' : `선택한 장소 저장 (${selected.size}개)`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
