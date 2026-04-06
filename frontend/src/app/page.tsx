import AnalyzeForm from '@/components/AnalyzeForm';
import Link from 'next/link';

export default function Home() {
  return (
    <main className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-2xl px-4 py-10">
        <div className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Life Curation</h1>
            <p className="mt-1 text-sm text-gray-500">YouTube 영상 속 장소를 자동으로 추출합니다</p>
          </div>
          <Link
            href="/my-places"
            className="text-sm text-gray-500 hover:text-gray-800 transition-colors"
          >
            내 리스트 →
          </Link>
        </div>
        <AnalyzeForm />
      </div>
    </main>
  );
}
