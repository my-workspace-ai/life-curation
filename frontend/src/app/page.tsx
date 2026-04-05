import AnalyzeForm from '@/components/AnalyzeForm';

export default function Home() {
  return (
    <main className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-2xl px-4 py-16">
        <div className="mb-10 text-center">
          <h1 className="text-3xl font-bold text-gray-900">Life Curation</h1>
          <p className="mt-2 text-gray-500">YouTube 영상 속 장소를 자동으로 추출합니다</p>
        </div>
        <AnalyzeForm />
      </div>
    </main>
  );
}
