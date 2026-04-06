import Link from 'next/link';
import MyPlaceList from '@/components/MyPlaceList';

export default function MyPlacesPage() {
  return (
    <main className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-2xl px-4 py-10">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-xl font-bold text-gray-900">내 장소 리스트</h1>
          <Link
            href="/"
            className="rounded-lg bg-red-500 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 transition-colors"
          >
            + YouTube 추가
          </Link>
        </div>
        <MyPlaceList />
      </div>
    </main>
  );
}
