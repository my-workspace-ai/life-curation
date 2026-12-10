/**
 * 첫날 개념 줄이기 — 순수 함수 (react-native import 금지, Node 테스트용).
 *
 * 처음 쓰는 사람에게는 "영상을 공유해 저장하면, 잊기 전에 알려 드려요" 하나만 전한다.
 * 나머지 개념(코스·투표·친구·서랍 등)은 그 개념에 보여 줄 내용이 생겼을 때 처음 드러낸다.
 * 설계: docs/product/ux-simplify.md
 */
import { courseRegions } from './course.ts';
import type { FriendState } from './friends.ts';
import type { SavedPost } from './myPosts.ts';
import type { Inbox } from './receivedPlans.ts';

// ---- 처음 쓰는 사람에게 보이는 문구 ----

/** 홈 소개 (로그인 전이거나 저장 0개) */
export const HOME_INTRO = {
  title: '영상 속 장소를 저장하면\n잊기 전에 알려 드려요',
  body: '쇼츠, 릴스, 틱톡 링크를 넣거나 공유하면 장소를 찾아 저장해요.',
} as const;

/** 온보딩 첫 단계 */
export const ONBOARDING_INTRO = {
  title: '영상을 공유해 저장하면, 잊기 전에 알려 드려요',
  body: '영상에서 본 가게와 장소를 한곳에 모아 둬요.',
} as const;

/** 온보딩 마지막 단계(친구에게 보내기). "둘 다 찜한 곳" 같은 새 이름 없이 하는 일만 적는다 */
export const ONBOARDING_INVITE = {
  title: '이제 친구에게 보내 볼까요',
  body: '친구가 링크를 열고 수락하면 바로 연결돼요. 둘이 함께 저장한 곳이 생기면 알려 드려요.',
} as const;

/** 같이 가기 탭: 코스를 짤 저장 장소가 아직 없을 때 한 장의 안내 */
export const TOGETHER_STARTER = {
  title: '저장한 곳이 쌓이면\n하루 코스를 짜 드려요',
  body: '영상을 공유해 가 보고 싶은 곳을 저장해 보세요. 저장한 동네로 코스를 짜 드려요.',
  button: '장소 저장하러 가기',
} as const;

/** 같이 가기 탭: 로그인 전 */
export const TOGETHER_LOGIN_BODY = '카카오로 로그인하고 장소를 저장하면, 저장한 동네로 하루 코스를 짜 드려요.';

// ---- 같이 가기 탭 ----

/**
 * 코스를 짤 수 있는 최소 조건: 코스 후보가 1곳 이상인 동네가 있다.
 * 후보 = id·이름·좌표·동네가 있고, 다녀오지 않았고, 오늘 전에 끝나지 않은 저장 장소 (lib/course.ts courseRegions).
 * 서버 course action 도 placeIds 1개부터 받고 빈 칸은 카카오 검색으로 채운다. /course/new 의 "코스를 짤 장소가 없어요"와 같은 기준이다.
 */
export const canPlanCourse = (posts: readonly SavedPost[], now: Date = new Date()): boolean => courseRegions(posts, null, now).length > 0;

/** 친구 쪽에 진행 중인 일이 있는지: 연결한 친구, 확인을 기다리는 연결, 수락을 기다리는 초대 */
export function friendsInProgress(state: FriendState | null): boolean {
  if (state === null) return false;
  return state.friends.length + state.requests.length + state.waiting.length + state.invites.length > 0;
}

/** 받은 약속·투표가 있는지 (담은 약속, 담기를 기다리는 약속, 투표 요청) */
export function inboxHasItems(inbox: Inbox | null): boolean {
  if (inbox === null) return false;
  return inbox.plans.length + (inbox.shares?.length ?? 0) + (inbox.votes?.length ?? 0) > 0;
}

export interface TogetherInput {
  /** 코스를 짤 수 있는지. null = 아직 모르거나 저장 장소를 읽지 못함 (그때는 숨기지 않는다) */
  canPlan: boolean | null;
  /** 투표 서버가 준비됐는지 (pollsReady) */
  pollsReady: boolean;
  /** 친구 쪽 진행 중인 일 (friendsInProgress) */
  friends: boolean;
  /** 보낸 투표 수 */
  ownPolls: number;
  /** 받은 약속·투표 (inboxHasItems) */
  received: boolean;
  /** 추천 화면에서 쓰던 문장·고르던 후보 */
  pollDraft: boolean;
}

export interface TogetherView {
  /** 코스를 짤 수 없어 한 장의 안내(TOGETHER_STARTER)를 보이는지 */
  starter: boolean;
  /** "문장으로 추천 받고 투표 보내기" 글자 링크 */
  pollLink: boolean;
  /** "친구" 줄 */
  friendRow: boolean;
  /** "투표와 약속" 줄 */
  pollRow: boolean;
  /** "아직 만든 코스가 없어요" (안내 카드가 같은 말을 하므로 starter 에서는 뺀다) */
  emptyNote: boolean;
  /** "다른 사람 코스 둘러보기" */
  explore: boolean;
}

/**
 * 같이 가기 탭에 무엇을 보일지.
 * - 코스를 짤 수 있거나 아직 모르면 전과 같다.
 * - 짤 수 없으면 안내 한 장과 주 버튼 하나만. 다만 진행 중인 일(친구·보낸 투표·받은 약속·쓰던 초안)의 줄은 남긴다.
 *   만든 코스와 보낸 약속 목록은 이 판정과 관계없이 늘 보인다.
 */
export function togetherView(input: TogetherInput): TogetherView {
  if (input.canPlan !== false) {
    return { starter: false, pollLink: input.pollsReady, friendRow: true, pollRow: input.pollsReady, emptyNote: true, explore: true };
  }
  return {
    starter: true,
    pollLink: input.pollsReady && input.pollDraft,
    friendRow: input.friends,
    pollRow: input.pollsReady && (input.ownPolls > 0 || input.received),
    emptyNote: false,
    explore: false,
  };
}

// ---- 내 장소 ----

/**
 * 내 장소 "필터" 버튼을 보일지: 어떤 칩이든 눌렀을 때 목록이 실제로 좁혀질 때만 (0 < 수 < 전체).
 * 장소가 한 곳뿐이거나 모두 같은 카테고리·동네·방문 상태면 칩을 골라도 목록이 그대로라 버튼을 숨긴다.
 * 이미 칩을 걸었으면(active) 풀 수 있게 보인다.
 */
export function filterNarrows(groups: ReadonlyArray<ReadonlyArray<{ count: number }>>, total: number, active: boolean): boolean {
  if (active) return true;
  return groups.some((g) => g.some((o) => o.count > 0 && o.count < total));
}
