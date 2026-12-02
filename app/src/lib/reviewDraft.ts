/**
 * 코스 상세의 후기 초안: 순수 로직 (Node 테스트용).
 * 초안은 화면이 칸 id 별로 들고 있어, 다른 칸·핀·빈 지도를 눌러도 남는다. 지우는 것은 "취소"와 저장 성공뿐이다.
 */
import type { StopReview } from './course.ts';

export interface ReviewDraft {
  rating: number | null;
  body: string;
}

export type ReviewDrafts = Readonly<Record<string, ReviewDraft>>;

/** 입력칸에 보일 값: 초안 → 저장된 후기 → 빈 값 */
export function draftOf(drafts: ReviewDrafts, id: string, saved: Pick<StopReview, 'rating' | 'body'> | null): ReviewDraft {
  return drafts[id] ?? { rating: saved?.rating ?? null, body: saved?.body ?? '' };
}

/** 초안을 보관한다. 저장된 후기와 같으면(고친 것이 없으면) 보관하지 않는다 */
export function putDraft(drafts: ReviewDrafts, id: string, draft: ReviewDraft, saved: Pick<StopReview, 'rating' | 'body'> | null): ReviewDrafts {
  const base = draftOf({}, id, saved);
  if (base.rating === draft.rating && base.body === draft.body) return dropDraft(drafts, id);
  return { ...drafts, [id]: draft };
}

export function dropDraft(drafts: ReviewDrafts, id: string): ReviewDrafts {
  const { [id]: _dropped, ...rest } = drafts;
  return rest;
}

export interface CourseSelection {
  /** 고른 칸 id (null = 코스 전체) */
  selectedId: string | null;
  /** 후기 입력이 열린 칸 id */
  editingId: string | null;
}

/** 칸을 고른 뒤의 상태. 초안이 있는 칸은 입력을 다시 연다. 저장 중에는 같은 객체를 돌려준다 (아무것도 바꾸지 않는다) */
export function afterSelect(current: CourseSelection, id: string | null, drafts: ReviewDrafts, busy: boolean): CourseSelection {
  if (busy) return current;
  const keep = id !== null && (current.editingId === id || drafts[id] !== undefined);
  return { selectedId: id, editingId: keep ? id : null };
}
