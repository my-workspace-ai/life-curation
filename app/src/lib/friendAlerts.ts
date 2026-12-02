/**
 * 겹침 안내와 저녁 알림: 순수 함수 (Node 테스트용). 명세 docs/api-contract.md "겹침 알림".
 * 푸시 등록은 friendPushCore.ts, 화면은 components/friends/FriendNotice.tsx.
 */
export interface OverlapNotice {
  pairId: string;
  nickname: string;
  postId: string;
  /** 내가 저장한 장소 */
  places: Array<{ placeId: string; placeName: string }>;
}

export interface SavedOverlaps {
  notices: OverlapNotice[];
  /** 방금 저장한 게시물의 분석 증거가 아직 없다. 잠시 뒤 다시 묻는다 */
  pending: boolean;
}

/** 연결 동의 안내. 서버 동작과 같아야 한다 (friend_compare_saves, friend_next_evening) */
export const OVERLAP_CONSENT =
  '둘 다 저장한 곳은 서로 알게 돼요. 나중에 저장한 사람은 바로 알 수 있고, 먼저 저장해 둔 사람은 그날 저녁에 알림을 받을 수 있어요. 저녁이 지나 저장했으면 다음 날 저녁이에요.';

/** 증거가 저장되기를 기다리며 다시 묻는 간격 */
export const PENDING_RETRY_MS = [1_500, 3_000, 6_000] as const;
/** 앱을 열 때 보지 않은 안내를 확인하는 최소 간격 */
export const NOTICE_INTERVAL_MS = 10 * 60_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

export function parseSavedOverlaps(raw: unknown): SavedOverlaps | null {
  if (!isObject(raw) || !Array.isArray(raw.notices)) return null;
  const notices = raw.notices.flatMap((n): OverlapNotice[] => {
    if (!isObject(n) || !Array.isArray(n.places)) return [];
    const pairId = str(n.pair_id);
    const nickname = str(n.nickname);
    const postId = str(n.post_id);
    const places = n.places.flatMap((p) => {
      const placeId = isObject(p) ? str(p.place_id) : null;
      const placeName = isObject(p) ? str(p.place_name) : null;
      return placeId && placeName ? [{ placeId, placeName }] : [];
    });
    return pairId && nickname && postId && places.length > 0 ? [{ pairId, nickname, postId, places }] : [];
  });
  return { notices, pending: raw.pending === true };
}

/** friend_ack_notices의 인자. 같은 순서의 연결 id와 내 장소 id (서버 상한 100) */
export function ackArgs(notices: OverlapNotice[]): { p_pair_ids: string[]; p_place_ids: string[] } {
  const all = notices.flatMap((n) => n.places.map((p) => [n.pairId, p.placeId] as const)).slice(0, 100);
  return { p_pair_ids: all.map((x) => x[0]), p_place_ids: all.map((x) => x[1]) };
}

export interface NoticeCopy {
  title: string;
  body: string;
  /** 친구가 한 명이면 그 친구의 목록, 여러 명이면 친구 목록 */
  route: string;
}

const NOTICE_BODY = '같이 가자고 이야기해볼까요?';

/** 여러 안내를 하나로 묶는다. place 는 안내가 장소 한 곳뿐일 때만 문장에 넣는다 */
export function noticeCopy(notices: OverlapNotice[], scope: 'post' | 'unseen'): NoticeCopy | null {
  if (notices.length === 0) return null;
  const friends = [...new Map(notices.map((n) => [n.pairId, n.nickname])).entries()];
  const places = new Set(notices.flatMap((n) => n.places.map((p) => p.placeId)));
  if (friends.length > 1 && places.size > 1) {
    // 친구마다 겹친 곳이 다를 수 있어 모두 더한 수로 알린다
    return {
      title: `${scope === 'post' ? '이 게시물에서 ' : ''}${friends[0][1]} 외 ${friends.length - 1}명과 둘 다 찜한 곳이 모두 ${places.size}곳이에요`,
      body: NOTICE_BODY,
      route: '/friends',
    };
  }
  const who = friends.length === 1 ? `${friends[0][1]}도` : `${friends[0][1]} 외 ${friends.length - 1}명도`;
  const what = places.size === 1 ? (scope === 'post' ? '' : `${notices[0].places[0].placeName}, `) : '';
  const count = places.size > 1 ? (scope === 'post' ? ` 이 중 ${places.size}곳을` : ` ${places.size}곳을`) : '';
  return {
    title: `${what}${who}${count} 저장했어요`,
    body: NOTICE_BODY,
    route: friends.length === 1 ? `/friends/${friends[0][0]}` : '/friends',
  };
}

const FRIENDS_LINK = 'lifecuration://friends';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 저녁 알림의 data.url → 앱 경로. 친구 목록과 친구 한 명의 화면만 연다 */
export function friendNotificationRouteOf(data: unknown): string | null {
  const url = isObject(data) ? data.url : null;
  if (url === FRIENDS_LINK) return '/friends';
  if (typeof url !== 'string' || !url.startsWith(`${FRIENDS_LINK}/`)) return null;
  const id = url.slice(FRIENDS_LINK.length + 1);
  return UUID_RE.test(id) ? `/friends/${id}` : null;
}
