import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshFriends, homeFriendLine, inviteArgs, joinOnce, parseFriendState, parseInviteCandidates, parseJoin, parsePeek, parsePublicInvite, suggestNickname, waitingInviteNote,
  INVITE_PLACES_MAX, type FriendResultLike, type JoinResult,
} from '../friends.ts';
import { isPlatform, isSavedPlatform, PLATFORM_LABEL } from '../analyzeClient.ts';
import { postHeading, toSavedPost } from '../myPosts.ts';
import { toReminderCandidates } from '../forgotten.ts';

const P = { position: 2, place_name: '연무장 곳간', area: '서울 성동구', category: '한식', naver_map_url: 'https://map.naver.com/p/search/a', kakao_map_url: 'https://map.kakao.com/link/map/a' };
const STATE = { profile: { nickname: '에이', paused: false, hidden_until: null }, next_batch_at: null, friends: [{ id: 'p', nickname: '비이', overlap_count: 2, is_new: true }], requests: [], waiting: [], invites: [{ id: 'o', expires_at: '2026-12-05T00:00:00Z', direct: true }, { id: 'q', expires_at: null }], blocks: [], past: [] };

test('초대 미리보기: 앞 서버 응답은 바로 연결하지 않는 초대이고 장소가 없다', () => {
  assert.deepEqual(parsePeek({ nickname: '에이', expires_at: 'x' }), { nickname: '에이', direct: false, places: [] });
  const v = parsePeek({ nickname: '에이', direct: true, places: [P, { position: 9, place_name: 'x' }, { place_name: 'x' }, null, { ...P, position: 3, area: null, category: null, naver_map_url: 'https://evil', kakao_map_url: 'x' }] });
  assert.equal(v?.direct, true);
  assert.deepEqual(v?.places, [
    { position: 2, placeName: '연무장 곳간', detail: '서울 성동구 · 한식' },
    { position: 3, placeName: '연무장 곳간', detail: null },
  ]);
  assert.equal(parsePeek({ direct: true }), null);
});

test('로그인 전 미리보기는 장소가 있을 때만 쓴다', () => {
  const { position: _, ...pub } = P;
  assert.deepEqual(parsePublicInvite({ ok: true, nickname: '에이', places: [pub] })?.places.map((p) => [p.position, p.placeName]), [[0, '연무장 곳간']]);
  for (const v of [null, { ok: false }, { ok: true, nickname: '에이', places: [] }, { ok: true, places: [pub] }]) assert.equal(parsePublicInvite(v), null);
});

test('수락 응답: 바로 연결과 확인 숫자를 구분한다', () => {
  assert.deepEqual(parseJoin({ result: 'connected', pair_id: 'p', nickname: '에이', places: [{ position: 0, place_id: 'x', already: false }, { position: 1, place_id: 'y', already: true }] }), { kind: 'connected', pairId: 'p', nickname: '에이', saved: 1 });
  assert.deepEqual(parseJoin({ result: 'connected', pair_id: 'p', nickname: '에이' }), { kind: 'connected', pairId: 'p', nickname: '에이', saved: 0 });
  assert.deepEqual(parseJoin({ result: 'check', id: 'i', nickname: '에이', check_code: '1234' }), { kind: 'check', id: 'i', nickname: '에이', checkCode: '1234' });
  for (const v of [null, {}, { result: 'connected' }, { result: 'check', id: 'i' }, { result: 'other' }]) assert.equal(parseJoin(v), null);
});

test('수락 응답을 잃으면 한 번만 이어서 다시 부른다', async () => {
  const ok: FriendResultLike<JoinResult> = { ok: true, value: { kind: 'connected', pairId: 'p', nickname: 'a', saved: 0 } };
  const lost: FriendResultLike<JoinResult> = { ok: false, error: 'network' };
  const run = async (list: FriendResultLike<JoinResult>[]) => { let n = 0; const r = await joinOnce(async () => list[n++]); return [r, n] as const; };
  assert.deepEqual(await run([ok]), [ok, 1]);
  assert.deepEqual(await run([lost, ok]), [ok, 2]);
  assert.deepEqual(await run([lost, lost, ok]), [lost, 2]);
  assert.deepEqual(await run([{ ok: false, error: 'not_found' }, ok]), [{ ok: false, error: 'not_found' }, 1]);
});

test('초대에 붙일 곳: 후보를 읽고 앞의 다섯 곳까지 보낸다', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ place_id: `p${i}`, place_name: `가게 ${i}`, area: i ? '서울 성동구' : null, category: null }));
  const c = parseInviteCandidates([...rows, { place_id: 'x' }]);
  assert.equal(c?.length, INVITE_PLACES_MAX);
  assert.deepEqual(c?.slice(0, 2), [{ placeId: 'p0', placeName: '가게 0', detail: null }, { placeId: 'p1', placeName: '가게 1', detail: '서울 성동구' }]);
  assert.equal(parseInviteCandidates({}), null);
  // 붙일 곳이 없으면 인자를 보내지 않는다 (장소를 받지 않는 서버에서도 동작)
  assert.deepEqual(inviteArgs([]), {});
  assert.deepEqual(inviteArgs(['a']), { p_place_ids: ['a'] });
});

test('이름 채우기: 카카오 닉네임이 규칙에 맞을 때만', () => {
  assert.equal(suggestNickname(' 성수 탐험가 '), '성수 탐험가');
  for (const v of ['김철수🌷', '가'.repeat(13), 'a@b.com', '']) assert.equal(suggestNickname(v), '');
});

test('새로 연결된 친구: 확인하기 전까지 보이고 홈에는 이름이 없다', () => {
  const s = parseFriendState(STATE)!;
  assert.deepEqual(s.friends.map((f) => f.isNew), [true]);
  assert.deepEqual(s.invites.map((i) => i.direct), [true, false]);
  assert.equal(homeFriendLine(s), '초대한 친구와 연결됐어요. 둘 다 찜한 곳을 확인해 보세요.');
  assert.ok(!homeFriendLine(s).includes('비이'));
  const old = parseFriendState({ ...STATE, friends: [{ id: 'p', nickname: '비이', overlap_count: 2 }] })!;
  assert.equal(old.friends[0].isNew, false);
  assert.ok(!homeFriendLine(old).includes('연결됐어요'));
  assert.deepEqual(freshFriends({ ...s, friends: [] }, s).map((f) => f.id), ['p']);
  assert.deepEqual(freshFriends(s, s), []);
  assert.deepEqual(freshFriends(null, s), []);
});

test('기다리는 초대: 바로 연결하는 초대에는 확인 숫자를 말하지 않는다', () => {
  const s = parseFriendState(STATE)!;
  assert.equal(waitingInviteNote(s.invites[0]), '친구가 수락하면 바로 연결되고 이 화면과 홈에서 알 수 있어요. 12월 5일 토요일까지 쓸 수 있어요.');
  assert.match(waitingInviteNote(s.invites[1]), /숫자 네 자리/);
});

test('친구 초대에서 저장한 게시물: 분석 응답의 플랫폼은 아니고 저장 목록에는 보인다', () => {
  assert.equal(isPlatform('friend'), false);
  assert.equal(isSavedPlatform('friend'), true);
  assert.equal(isSavedPlatform('other'), false);
  assert.equal(PLATFORM_LABEL.friend, '친구');
  const post = toSavedPost({ id: 'x', source_platform: 'friend', source_url: '', caption: '', thumbnail_path: null, thumbnail_source_url: null, created_at: '2026-12-03T00:00:00Z', places: [] }, 'https://a.supabase.co');
  assert.deepEqual([post?.platform, post?.sourceUrl, post?.caption, post?.thumbnailUrl], ['friend', null, '', null]);
  assert.equal(postHeading('friend'), '친구 초대에서 저장한 곳');
  assert.equal(postHeading('tiktok'), 'TikTok 게시물');
  const c = toReminderCandidates([{ id: 'p', post_id: 'x', place_name: '곳간', created_at: '2026-12-03T00:00:00Z', posts: { id: 'x', source_platform: 'friend', source_url: '' } }], null);
  assert.deepEqual([c[0]?.platform, c[0]?.sourceUrl], ['friend', null]);
});
