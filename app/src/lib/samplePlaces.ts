import { CALL_TIMEOUT_MS, withTimeout } from './friends';
import { samplePostKey } from './onboarding';
import { supabase } from './supabase';

/** 예시 영상으로 저장한 내 장소의 id. 읽지 못하면 비어 있다 */
export async function readSamplePlaceIds(): Promise<ReadonlySet<string>> {
  const key = samplePostKey();
  if (!supabase || key === null) return new Set();
  const abort = new AbortController();
  const query = supabase.from('posts').select('places(id)').eq('post_key', key).limit(1).abortSignal(abort.signal);
  const r = await withTimeout(query, CALL_TIMEOUT_MS, () => abort.abort()).catch(() => null);
  const rows = r && !r.error ? (r.data as Array<{ places: Array<{ id: string }> | null }>) : [];
  return new Set(rows.flatMap((p) => (p.places ?? []).map((x) => x.id)));
}
