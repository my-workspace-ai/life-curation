import { authDeps } from './auth';
import type { OverlapPlace } from './friends';
import { kindOfCategory } from './pollCourse';
import {
  describePollsFailure, directPicks, EMPTY_CONDITIONS, manualNames, newRequestId, OPTIONS_MIN, PINNED_COLUMNS, pinnedCandidates, pollsClient, regionChoices, withPollsAuth,
  type Candidate, type Conditions, type OwnerPoll, type SignedRegion,
} from './polls';
import { confirmPublic } from './publicConfirm';
import { supabase } from './supabase';

/** 둘 다 찜한 곳에서 바로 만들 투표 */
export interface DirectPoll {
  conditions: Conditions;
  region: SignedRegion;
  picks: Candidate[];
  requestId: string;
}
type Notice = { title: string; message: string };

/** 후보를 정한다. 두 곳 이상 찾지 못하거나 지역을 모르면 null (고르는 화면을 연다) */
export async function prepareDirectPoll(ids: readonly string[], place: Pick<OverlapPlace, 'address' | 'category'>): Promise<DirectPoll | null | { error: Notice }> {
  const region = regionChoices([place.address], 1)[0];
  if (!region || !supabase) return null;
  const [read, rec] = await Promise.all([
    supabase.from('places').select(PINNED_COLUMNS).in('id', [...ids]),
    withPollsAuth((t) => pollsClient.recommend({ ...EMPTY_CONDITIONS, region, kind: kindOfCategory(place.category) }, t), authDeps),
  ]);
  if (read.error) return { error: { title: '둘 다 찜한 곳을 불러오지 못했어요', message: '인터넷 연결을 확인하고 다시 눌러 주세요.' } };
  if (!rec.ok) return rec.error.code === 'SEARCH_FAILED' || rec.error.code === 'BAD_REQUEST' ? null : { error: describePollsFailure(rec) };
  const pinned = pinnedCandidates(read.data, ids);
  const picks = directPicks(pinned, { picked: rec.candidates, spares: rec.spares });
  if (pinned.length === 0 || picks.length < OPTIONS_MIN) return null;
  // 종류가 다른 곳이 섞이면 투표 제목에 종류를 적지 않는다
  const kinds = new Set(picks.map((c) => kindOfCategory(c.category)));
  return { conditions: { ...EMPTY_CONDITIONS, region, kind: kinds.size === 1 ? [...kinds][0] : null }, region: rec.region, picks, requestId: newRequestId() };
}

export type DirectResult = { kind: 'sent'; poll: OwnerPoll } | { kind: 'declined' } | ({ kind: 'failed' | 'lost' } & Notice);

/** 투표를 만든다. 직접 추가하거나 고친 곳이 있을 때만 묻는다 */
export async function sendDirectPoll(d: DirectPoll, here: () => boolean): Promise<DirectResult> {
  const manual = d.picks.filter((c) => c.manual);
  if (manual.length > 0 && !(here() && (await confirmPublic(manualNames(manual))))) return { kind: 'declined' };
  const ids = manual.flatMap((c) => (c.place_id === null ? [] : [c.place_id]));
  const r = await withPollsAuth((t) => pollsClient.create(d.conditions, d.region, d.picks, ids, d.requestId, t), authDeps);
  if (r.ok) return { kind: 'sent', poll: r.poll };
  const lost = r.error.code === 'TIMEOUT' || r.error.code === 'NETWORK_ERROR' || r.error.code === 'INVALID_RESPONSE' || r.error.code === 'SERVICE_UNAVAILABLE';
  return { kind: lost ? 'lost' : 'failed', ...describePollsFailure(r) };
}
