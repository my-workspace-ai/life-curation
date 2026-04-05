import { Place } from '@/types/place';

interface Props {
  place: Place;
}

const categoryColor: Record<string, string> = {
  카페: 'bg-amber-100 text-amber-700',
  음식점: 'bg-orange-100 text-orange-700',
  맛집: 'bg-orange-100 text-orange-700',
  관광지: 'bg-blue-100 text-blue-700',
  숙소: 'bg-purple-100 text-purple-700',
  쇼핑: 'bg-pink-100 text-pink-700',
};

export default function PlaceCard({ place }: Props) {
  const colorClass = categoryColor[place.category] ?? 'bg-gray-100 text-gray-600';
  const menus = Array.isArray(place.recommendedMenu)
    ? place.recommendedMenu
    : [place.recommendedMenu];

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-semibold text-gray-900">{place.placeName}</h3>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${colorClass}`}>
              {place.category}
            </span>
          </div>
          <p className="mt-1 text-sm text-gray-500 truncate">{place.address}</p>
        </div>
      </div>

      {place.mood && (
        <p className="mt-3 text-sm text-gray-600">
          <span className="font-medium text-gray-700">분위기</span>&nbsp;{place.mood}
        </p>
      )}

      {menus.length > 0 && menus[0] && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {menus.map((menu, i) => (
            <span
              key={i}
              className="rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-600"
            >
              {menu}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
