/**
 * 결과 화면의 저장 상태 안내 — 순수 함수 (Node 테스트용)
 */
import type { SavedInfo } from './analyzeClient.ts';

export type SaveNotice =
  | { kind: 'saved'; text: string }
  | { kind: 'existing'; text: string }
  | { kind: 'failed'; text: string }
  | { kind: 'login'; text: string };

/**
 * @param saved 응답 saved (분석 성공일 때만 부른다)
 * @param authed 사용자 토큰으로 분석했는지
 * @param placeCount 찾은 장소 수. 0이면 게시물만 저장했다고 알린다
 * @param signedOut 토큰이 거부돼 로그아웃됐는지
 * @param authAvailable 로그인 기능이 켜져 있는지 (Supabase 설정 없음 → 안내 없음)
 */
export function saveNoticeOf(
  saved: SavedInfo | null,
  { authed, placeCount, signedOut = false, authAvailable = true }: { authed: boolean; placeCount: number; signedOut?: boolean; authAvailable?: boolean },
): SaveNotice | null {
  if (saved) {
    return saved.existing
      ? { kind: 'existing', text: '이미 저장한 게시물이에요' }
      : { kind: 'saved', text: placeCount > 0 ? `장소 ${placeCount}곳을 저장했어요` : '게시물만 저장했어요' };
  }
  if (authed) return { kind: 'failed', text: '저장하지 못했어요' };
  if (!authAvailable) return null;
  if (signedOut) return { kind: 'login', text: '로그인이 만료돼 저장하지 못했어요. 카카오로 다시 로그인하면 자동으로 저장돼요' };
  return { kind: 'login', text: '카카오로 로그인하면 자동으로 저장돼요' };
}
