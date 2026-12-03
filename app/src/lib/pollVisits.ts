import { CALL_TIMEOUT_MS, withTimeout } from './friends';
import { VISIT_COLUMNS, visitsOf } from './polls';
import { supabase } from './supabase';

/** 내 장소의 방문 시각. 읽지 못하면 비어 있다 (다녀오지 않은 것으로 본다) */
export async function readVisits(ids: readonly string[]): Promise<Map<string, string>> {
  if (!supabase || ids.length === 0) return new Map();
  const abort = new AbortController();
  const query = supabase.from('places').select(VISIT_COLUMNS).in('id', [...ids]).abortSignal(abort.signal);
  const r = await withTimeout(query, CALL_TIMEOUT_MS, () => abort.abort()).catch(() => null);
  return visitsOf(r && !r.error ? r.data : null);
}
