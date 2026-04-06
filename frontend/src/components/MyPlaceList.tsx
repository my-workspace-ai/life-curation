'use client';

import { deletePlace, getMyPlaces } from '@/lib/placeApi';
import { Place } from '@/types/place';
import { useEffect, useState } from 'react';

const CATEGORIES = ['전체', '카페', '음식점', '맛집', '관광지', '숙소', '쇼핑'];

export default function MyPlaceList({ onSaveCountChange }: { onSaveCountChange?: () => void }) {
  const [places, setPlaces] = useState<Place[]>([]);
  const [filter, setFilter] = useState('전체');
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  useEffect(() => {
    getMyPlaces()
      .then(setPlaces)
      .finally(() => setLoading(false));
  }, []);

  const handleDelete = async (id: number) => {
    if (!confirm('이 장소를 삭제할까요?')) return;
    setDeletingId(id);
    try {
      await deletePlace(id);
      setPlaces((prev) => prev.filter((p) => p.id !== id));
      onSaveCountChange?.();
    } finally {
      setDeletingId(null);
    }
  };

  const filtered = filter === '전체' ? places : places.filter((p) => p.category === filter);

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <div className="h-7 w-7 animate-spin rounded-full border-4 border-gray-200 border-t-red-500" />
      </div>
    );
  }

  return (
    <div>
      {/* 카테고리 필터 */}
      <div className="mb-5 flex gap-2 overflow-x-auto pb-1">
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            onClick={() => setFilter(cat)}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
              filter === cat
                ? 'bg-red-500 text-white'
                : 'bg-white border border-gray-200 text-gray-600 hover:border-red-300'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* 장소 목록 */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center py-20 text-gray-400">
          <p className="text-sm">저장된 장소가 없습니다</p>
          <p className="mt-1 text-xs">YouTube 영상을 분석해 장소를 추가해보세요</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {filtered.map((place) => (
            <PlaceListItem
              key={place.id}
              place={place}
              onDelete={handleDelete}
              isDeleting={deletingId === place.id}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PlaceListItem({
  place,
  onDelete,
  isDeleting,
}: {
  place: Place;
  onDelete: (id: number) => void;
  isDeleting: boolean;
}) {
  const menus = Array.isArray(place.recommendedMenu)
    ? place.recommendedMenu
    : [place.recommendedMenu];

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-semibold text-gray-900">{place.placeName}</h3>
            {place.category && (
              <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-600">
                {place.category}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-gray-500 truncate">{place.address}</p>
          {place.mood && <p className="mt-2 text-sm text-gray-600">{place.mood}</p>}
          {menus.length > 0 && menus[0] && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {menus.map((menu, i) => (
                <span key={i} className="rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-600">
                  {menu}
                </span>
              ))}
            </div>
          )}
        </div>
        <button
          onClick={() => onDelete(place.id!)}
          disabled={isDeleting}
          className="shrink-0 rounded-lg border border-gray-200 px-3 py-1.5 text-xs text-gray-500 hover:border-red-300 hover:text-red-500 transition-colors disabled:opacity-40"
        >
          {isDeleting ? '삭제 중' : '삭제'}
        </button>
      </div>
    </div>
  );
}
