/**
 * 친구 연결과 둘 다 찜한 곳: 순수 함수 (Node 테스트용). RPC 호출은 friendsApi.ts.
 * 설계·위협 모델 docs/product/friends-overlap.md, 명세 docs/api-contract.md "친구".
 * 친구에게서 오는 값은 이름뿐이다. 겹친 곳은 서버가 내 장소 행으로 돌려준다.
 */
import { OPTIONS_MAX, regionChoices } from './polls.ts';

export interface FriendState {
  /** 친구 이름을 아직 정하지 않았으면 null */
  profile: { nickname: string; paused: boolean; hiddenUntil: string | null } | null;
  nextBatchAt: string | null;
  friends: Array<{ id: string; nickname: string; overlapCount: number }>;
  /** 내 초대를 수락한 사람. 친구에게 확인 숫자를 들어야 연결한다 */
  requests: Array<{ id: string; nickname: string }>;
  /** 내가 수락하고 상대의 확정을 기다리는 것 */
  waiting: Array<{ id: string; nickname: string; checkCode: string }>;
  invites: Array<{ id: string; expiresAt: string | null }>;
  blocks: Array<{ id: string; nickname: string }>;
  /** 지금 보이지 않는 연결. 이유는 알 수 없고 완전히 끊거나 차단할 수 있다 */
  past: Array<{ id: string; nickname: string }>;
}

export interface OverlapPlace {
  placeId: string;
  postId: string | null;
  placeName: string;
  address: string | null;
  category: string | null;
  naverMapUrl: string | null;
  kakaoMapUrl: string | null;
  /** 내가 다녀왔는지 (상대의 방문 여부는 오지 않는다) */
  visited: boolean;
}

export interface FriendOverlaps {
  nickname: string;
  nextBatchAt: string | null;
  /** 이번 비교를 아직 끝내지 못했다. 잠시 뒤 다시 부르면 이어서 비교한다 */
  pending: boolean;
  places: OverlapPlace[];
  /** 이 친구와 겹칠 때 안내와 저녁 알림을 받는지 (본인 설정) */
  alertOn: boolean;
}

export interface Candidate {
  placeId: string;
  placeName: string;
  detail: string | null;
  excluded: boolean;
  /** 다시 넣어 기다리는 중이면 돌아오는 시각 */
  returnsAt: string | null;
}

export type FriendError = 'not_found' | 'self_invite' | 'already_friends' | 'limit' | 'hide_limit' | 'nickname' | 'bad_request' | 'auth' | 'not_ready' | 'network';
export type ConfirmResult = { kind: 'connected'; pairId: string } | { kind: 'mismatch'; attemptsLeft: number };

export const NICKNAME_MAX = 12;

/** 다시 불러오는 동안 앞서 본 목록을 남겨 두는 시간. 넘으면 로딩 표시로 바꾼다 */
export const STALE_MS = 1_500;
/** 요청 제한 시간. DB 제한(8초)보다 조금 길다 */
export const CALL_TIMEOUT_MS = 10_000;

/** 제한 시간을 넘으면 거절한다. onTimeout 에서 요청을 중단한다 */
export function withTimeout<T>(work: PromiseLike<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error('timeout'));
    }, ms);
    Promise.resolve(work).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** 새로 고친다. 늦어지면 onStale 로 앞서 본 값을 지우고 결과가 오면 예약을 취소한다 */
export async function refreshOrClear<T>(work: PromiseLike<T>, onStale: () => void, ms: number = STALE_MS): Promise<T> {
  const timer = setTimeout(onStale, ms);
  try {
    return await work;
  } finally {
    clearTimeout(timer);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);

function list<T>(raw: unknown, to: (item: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.map((v) => (isObject(v) ? to(v) : null)).filter((v): v is NonNullable<typeof v> => v !== null);
}

// ---------------------------------------------------------------- 응답

export function parseFriendState(raw: unknown): FriendState | null {
  if (!isObject(raw)) return null;
  const named = (v: Record<string, unknown>) => {
    const id = str(v.id);
    const nickname = str(v.nickname);
    return id && nickname ? { id, nickname } : null;
  };
  const friends = list(raw.friends, (v) => {
    const n = named(v);
    return n ? { ...n, overlapCount: num(v.overlap_count) } : null;
  });
  const requests = list(raw.requests, named);
  const waiting = list(raw.waiting, (v) => {
    const n = named(v);
    const checkCode = str(v.check_code);
    return n && checkCode ? { ...n, checkCode } : null;
  });
  const invites = list(raw.invites, (v) => {
    const id = str(v.id);
    return id ? { id, expiresAt: str(v.expires_at) } : null;
  });
  const blocks = list(raw.blocks, named);
  const past = list(raw.past, named);
  if (!friends || !requests || !waiting || !invites || !blocks || !past) return null;
  const nickname = isObject(raw.profile) ? str(raw.profile.nickname) : null;
  return {
    profile: nickname ? { nickname, paused: isObject(raw.profile) && raw.profile.paused === true, hiddenUntil: isObject(raw.profile) ? str(raw.profile.hidden_until) : null } : null,
    nextBatchAt: str(raw.next_batch_at),
    friends,
    requests,
    waiting,
    invites,
    blocks,
    past,
  };
}

export function parseOverlaps(raw: unknown): FriendOverlaps | null {
  if (!isObject(raw)) return null;
  const places = list(raw.places, (v): OverlapPlace | null => {
    const placeId = str(v.place_id);
    const placeName = str(v.place_name);
    if (!placeId || !placeName) return null;
    const naver = str(v.naver_map_url);
    const kakao = str(v.kakao_map_url);
    return {
      placeId,
      postId: str(v.post_id),
      placeName,
      address: str(v.address),
      category: str(v.category),
      naverMapUrl: naver?.startsWith('https://map.naver.com/') ? naver : null,
      kakaoMapUrl: kakao?.startsWith('https://map.kakao.com/') ? kakao : null,
      visited: v.visited === true,
    };
  });
  return places ? { nickname: str(raw.nickname) ?? '친구', nextBatchAt: str(raw.next_batch_at), pending: raw.pending === true, places, alertOn: raw.alert_on !== false } : null;
}

export function parseInvite(raw: unknown): { id: string; code: string; expiresAt: string | null } | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const code = parseInviteCode(str(raw.code) ?? '');
  return id && code ? { id, code, expiresAt: str(raw.expires_at) } : null;
}

export function parseAccepted(raw: unknown): { id: string; nickname: string; checkCode: string } | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const nickname = str(raw.nickname);
  const checkCode = str(raw.check_code);
  return id && nickname && checkCode ? { id, nickname, checkCode } : null;
}

export function parseConfirm(raw: unknown): ConfirmResult | null {
  if (!isObject(raw)) return null;
  if (raw.result === 'connected') {
    const pairId = str(raw.pair_id);
    return pairId ? { kind: 'connected', pairId } : null;
  }
  return raw.result === 'mismatch' ? { kind: 'mismatch', attemptsLeft: num(raw.attempts_left) } : null;
}

export function parseCandidates(raw: unknown): Candidate[] | null {
  return list(raw, (v) => {
    const placeId = str(v.place_id);
    const placeName = str(v.place_name);
    if (!placeId || !placeName) return null;
    const detail = [str(v.category), str(v.address)].filter(Boolean).join(' · ');
    return { placeId, placeName, detail: detail || null, excluded: v.excluded === true, returnsAt: str(v.returns_at) };
  });
}

// ---------------------------------------------------------------- 초대 코드

const CODE_CHARS = '0-9A-HJKMNP-TV-Z';
const CODE_RE = new RegExp(`^[${CODE_CHARS}]{16}$`);

/**
 * 붙여 넣은 글·초대 페이지 링크·딥링크·손으로 적은 값 → 초대 코드 16자. 없으면 null.
 * 손으로 적을 때 헷갈리는 글자만 바꿔 읽는다 (O → 0, I·L → 1).
 */
export function parseInviteCode(input: string): string | null {
  if (typeof input !== 'string') return null;
  const fromLink = /(?:friends\/join\?(?:[^\s]*&)?code=|\/f\/?#)([0-9A-Za-z-]+)/.exec(input)?.[1];
  const grouped = /(?:^|[^0-9A-Za-z-])((?:[0-9A-Za-z]{4}-){3}[0-9A-Za-z]{4})(?![0-9A-Za-z-])/.exec(input)?.[1];
  for (const raw of [fromLink, grouped, input]) {
    if (!raw) continue;
    const code = raw.replace(/[\s-]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
    if (CODE_RE.test(code)) return code;
  }
  return null;
}

export function formatInviteCode(code: string): string {
  return (code.match(/.{1,4}/g) ?? []).join('-');
}

/** 초대 페이지 (web/poll/public/f.html). 코드는 # 뒤에만 붙여 서버로 보내지 않는다 */
export const INVITE_PAGE = 'https://life-curation-poll.lifecuration.workers.dev/f';

export function inviteLink(code: string): string {
  return `${INVITE_PAGE}#${formatInviteCode(code)}`;
}

/**
 * 카카오톡 등으로 보내는 초대 글. 링크가 열리지 않아도 글에 남은 코드를 앱에 붙여 넣을 수 있다.
 * web/poll/public/invite-code.js 의 inviteText 와 같은 글이다.
 */
export function inviteMessage(code: string): string {
  return [
    '시들기 전에, 같이 가요 🌷',
    '',
    '우리가 똑같이 찜해 둔 곳이 있을지도 몰라요.',
    '서로의 찜에서 겹치는 곳만 보여요.',
    '',
    inviteLink(code),
    '',
    '링크로 열리지 않으면 Life Curation 앱의 설정 > 둘 다 찜한 곳 > 초대 코드 입력에 이 글을 붙여 넣어 주세요.',
    `초대 코드: ${formatInviteCode(code)}`,
    '48시간 안에 한 사람만 쓸 수 있어요.',
  ].join('\n');
}

// ---------------------------------------------------------------- 입력·문구

/** 친구에게 보이는 이름. 서버(friend_set_profile)와 같은 규칙. 쓸 수 없으면 null */
export function checkNickname(input: string): string | null {
  const name = input.normalize('NFC').replace(/^ +| +$/g, '');
  return /^[가-힣a-zA-Z0-9](?:[가-힣a-zA-Z0-9 ]{0,10}[가-힣a-zA-Z0-9])?$/.test(name) ? name : null;
}

export function classifyFriendError(e: { code?: string | null; message?: string | null }): FriendError {
  if (e.message === 'SELF_INVITE') return 'self_invite';
  if (e.message === 'ALREADY_FRIENDS') return 'already_friends';
  if (e.message === 'NOT_FOUND' || e.code === 'P0002') return 'not_found';
  if (e.message === 'LIMIT_EXCEEDED') return 'limit';
  if (e.message === 'HIDE_LIMIT') return 'hide_limit';
  if (e.message === 'NICKNAME_REQUIRED') return 'nickname';
  if (e.code === '42501' || e.code === 'PGRST301' || e.code === 'PGRST302' || e.code === 'PGRST303') return 'auth';
  if (e.code === 'PGRST202') return 'not_ready';
  if (e.code === '22023') return 'bad_request';
  return 'network';
}

/**
 * 로그인 오류면 세션을 한 번 갱신하고 다시 부른다. 연결하지 못해 갱신하지 못한 것은 로그인 오류로 보지 않는다.
 * 앞 회원이 누른 동작을 다른 회원으로 실행하지 않게, 처음과 같은 회원일 때만 갱신하고 다시 부른다.
 * who: null = 로그아웃, undefined = 확인하지 못함
 */
export async function withFriendAuth<T extends { ok: true } | { ok: false; error: FriendError }>(
  run: () => Promise<T>,
  refresh: () => Promise<'ok' | 'auth' | 'network'>,
  who: () => Promise<string | null | undefined>,
): Promise<T | { ok: false; error: FriendError }> {
  const ask = () => who().catch(() => undefined);
  const me = await ask();
  const first = await run();
  if (first.ok || first.error !== 'auth' || me === null) return first;
  const changed = async (): Promise<{ ok: false; error: FriendError } | null> => {
    const now = await ask();
    if (now === null) return { ok: false, error: 'auth' };
    // 바뀐 회원에게 로그인을 다시 요구하지 않는다
    return me === undefined || now !== me ? { ok: false, error: 'network' } : null;
  };
  const before = await changed();
  if (before) return before;
  const refreshed = await refresh().catch(() => 'network' as const);
  if (refreshed !== 'ok') return { ok: false, error: refreshed };
  return (await changed()) ?? run();
}

/** 만료·취소·차단을 구분해 알리지 않는다 (상대의 선택이 드러나지 않게) */
export function describeFriendError(kind: FriendError): { title: string; message: string } {
  switch (kind) {
    case 'not_found':
      return { title: '지금은 쓸 수 없어요', message: '초대나 연결이 더는 유효하지 않아요. 친구에게 새 초대를 부탁해 주세요.' };
    case 'self_invite':
      return { title: '내가 만든 초대예요', message: '이 초대를 친구에게 보내 주세요.' };
    case 'already_friends':
      return { title: '이미 연결된 친구예요', message: '친구 화면에서 둘 다 찜한 곳을 볼 수 있어요.' };
    case 'limit':
      return { title: '더 만들 수 없어요', message: '친구는 10명, 열어 둔 초대는 3개까지예요. 초대는 하루에 10번 만들 수 있어요.' };
    case 'hide_limit':
      return { title: '더 뺄 수 없어요', message: '빼 둔 곳이 너무 많아요. 잠시 숨기기를 켜면 모두 숨길 수 있어요.' };
    case 'nickname':
      return { title: '이름을 먼저 정해 주세요', message: '친구에게 보일 이름이 필요해요.' };
    case 'bad_request':
      return { title: '입력을 확인해 주세요', message: '이름은 한글, 영문, 숫자로 1~12자까지 쓸 수 있어요.' };
    case 'auth':
      return { title: '다시 로그인해 주세요', message: '로그인 정보를 확인하지 못했어요.' };
    case 'not_ready':
      return { title: '아직 쓸 수 없어요', message: '서버 업데이트가 끝나면 쓸 수 있어요.' };
    case 'network':
      return { title: '연결하지 못했어요', message: '네트워크를 확인하고 다시 시도해 주세요.' };
  }
}

export function mutualLabel(count: number): string {
  return count > 0 ? `둘 다 찜한 곳 ${count}곳` : '아직 둘 다 찜한 곳이 없어요';
}

/** 친구 목록의 한 줄. 아직 열지 않은 연결의 0곳은 겹치지 않았다는 뜻이 아니다 */
export function friendRowLabel(count: number, paused: boolean): string {
  if (paused) return '잠시 숨기는 중이에요';
  return count > 0 ? mutualLabel(count) : '눌러서 둘 다 찜한 곳을 확인해요';
}

/** 홈의 친구 줄. 친구 이름과 수는 넣지 않는다 */
export function homeFriendLine(state: FriendState | null): string {
  if (state && state.requests.length > 0) return '초대를 수락한 친구가 있어요. 숫자를 입력하면 연결돼요.';
  if (state && state.waiting.length > 0) return '친구에게 숫자를 알려 주면 연결돼요.';
  if (state && state.friends.length > 0) {
    if (state.profile?.paused) return '둘 다 찜한 곳을 잠시 숨기는 중이에요.';
    return '연결한 친구와 같이 갈 곳을 골라 보세요.';
  }
  if (state && state.invites.length > 0) return '보낸 초대를 친구가 수락하면 여기서 알려 드려요.';
  return '서로 동의한 친구와 겹친 곳만 보여요. 시들기 전에, 같이 가요.';
}

// ---------------------------------------------------------------- 연결을 기다리는 동안

/** 연결을 기다리는 화면을 보고 있을 때 다시 묻는 간격과 횟수 (5분) */
export const WATCH_MS = 5_000;
export const WATCH_MAX = 60;

/** 비교가 끝나지 않은 동안 겹친 곳을 다시 부르는 간격 */
export const PENDING_AGAIN_MS = 30_000;
export const PENDING_MAX = 20;

/** 스스로 다시 확인한 겹친 곳을 반영할지. 보던 곳이 빠졌으면 다음에 화면을 열 때 반영한다 */
export function overlapGain(before: FriendOverlaps, after: FriendOverlaps): boolean {
  const ids = new Set(after.places.map((p) => p.placeId));
  if (before.places.some((p) => !ids.has(p.placeId))) return false;
  return after.places.length > before.places.length || after.pending !== before.pending;
}

/** 내가 수락한 초대가 확정돼 새로 생긴 친구. 사라진 것만으로는 알리지 않는다(거절·취소와 구분하지 않게) */
export function newlyConnected(before: FriendState, after: FriendState): { id: string; nickname: string } | null {
  const known = new Set(before.friends.map((f) => f.id));
  const still = new Set(after.waiting.map((w) => w.id));
  const gone = before.waiting.filter((w) => !still.has(w.id));
  if (gone.length === 0) return null;
  const added = after.friends.filter((f) => !known.has(f.id));
  // 이름이 다르면 다른 초대로 연결됐을 수 있어 알리지 않는다. 친구 목록에는 나타난다
  const found = added.find((f) => gone.some((w) => w.nickname === f.nickname));
  return found ? { id: found.id, nickname: found.nickname } : null;
}

/** 기다리는 동안 다시 물은 결과를 화면에 반영할지. 늘어난 것만 반영해 거절·취소한 순간이 드러나지 않게 한다 */
export function watchGain(before: FriendState, after: FriendState): boolean {
  const ids = (list: ReadonlyArray<{ id: string }>) => new Set(list.map((v) => v.id));
  const requests = ids(before.requests);
  const friends = ids(before.friends);
  return after.requests.some((r) => !requests.has(r.id)) || after.friends.some((f) => !friends.has(f.id));
}

/** 방금 연결한 친구. 주소 파라미터로 축하 안내를 띄우지 못하게 앱 안에서만 넘기고 한 번 읽으면 비운다 */
let justConnected: string | null = null;

export function putJustConnected(pairId: string): void {
  justConnected = pairId;
}

export function takeJustConnected(pairId: string): boolean {
  const hit = justConnected === pairId;
  justConnected = null;
  return hit;
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** 밀린 곳을 확인하는 날짜 (한국 시간 월요일). 값이 이상하면 null */
export function nextRevealLabel(iso: string | null): string | null {
  const day = mondayLabel(iso);
  return day ? `다음 확인은 ${day}이에요` : null;
}

/** 한국 시간 날짜 ("12월 7일 월요일"). 값이 이상하면 null */
export function mondayLabel(iso: string | null): string | null {
  const t = iso === null ? NaN : Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + 9 * 3_600_000);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${WEEKDAYS[d.getUTCDay()]}요일`;
}

/** 투표 후보로 넘길 곳: 누른 곳 먼저, 이어서 같은 지역의 아직 가 보지 않은 겹친 곳 */
export function planPlaceIds(places: readonly OverlapPlace[], chosen: OverlapPlace): string[] {
  const region = regionChoices([chosen.address], 1)[0];
  const near = region ? places.filter((p) => p.placeId !== chosen.placeId && !p.visited && regionChoices([p.address], 1)[0] === region) : [];
  return [chosen, ...near].slice(0, OPTIONS_MAX).map((p) => p.placeId);
}

/** 투표를 사용할 수 없을 때 겹친 곳에서 약속으로: 친구에게 보내는 글. 친구의 정보는 들어가지 않는다 */
export function planMessage(place: Pick<OverlapPlace, 'placeName' | 'kakaoMapUrl' | 'naverMapUrl'>): string {
  const link = place.kakaoMapUrl ?? place.naverMapUrl;
  return `${place.placeName}, 시들기 전에 같이 가요.${link ? `\n${link}` : ''}`;
}
