import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatSavedDate,
  postHeading,
  sourceLinkText,
  isMissingColumnError,
  POSTS_SELECT,
  POSTS_SELECT_LEGACY,
  POSTS_SELECT_NO_DEADLINE,
  POSTS_SELECT_NO_DRAWER,
  POSTS_SELECT_NO_VISITS,
  selectPostsWithFallback,
  thumbnailPublicUrl,
  toSavedPost,
  toSavedPosts,
  userPlaceLabel,
} from '../myPosts.ts';

const BASE = 'https://abc.supabase.co/';

const place = (position: number, name: string, extra: Record<string, unknown> = {}) => ({
  position,
  place_name: name,
  address: '부산 해운대구',
  category: '식당',
  recommended_menu: ['갈비'],
  mood: null,
  lat: null,
  lng: null,
  naver_map_url: `https://map.naver.com/p/search/${encodeURIComponent(name)}`,
  kakao_map_url: `https://map.kakao.com/link/search/${encodeURIComponent(name)}`,
  ...extra,
});

const row = (over: Record<string, unknown> = {}) => ({
  id: 'post-1',
  source_url: 'https://www.youtube.com/shorts/abc',
  source_platform: 'youtube',
  caption: '캡션',
  thumbnail_path: 'user-1/thumb-1.jpg',
  created_at: '2026-12-01T03:00:00+00:00',
  places: [place(1, 'B'), place(0, 'A')],
  ...over,
});

test('select 문에 필요한 컬럼과 places 관계', () => {
  for (const col of ['id', 'source_url', 'source_platform', 'caption', 'thumbnail_path', 'thumbnail_source_url', 'created_at', 'places(', 'position', 'naver_map_url', 'kakao_map_url']) {
    assert.ok(POSTS_SELECT.includes(col), col);
  }
});

test('thumbnailPublicUrl: 공개 URL 조립 (끝 슬래시 정리, 조각 인코딩)', () => {
  assert.equal(
    thumbnailPublicUrl(BASE, 'user-1/a b.jpg'),
    'https://abc.supabase.co/storage/v1/object/public/thumbnails/user-1/a%20b.jpg',
  );
  assert.equal(
    thumbnailPublicUrl('http://127.0.0.1:54321', 'u/x.png'),
    'http://127.0.0.1:54321/storage/v1/object/public/thumbnails/u/x.png',
  );
});

test('thumbnailPublicUrl: 경로·주소가 이상하면 null', () => {
  for (const p of [null, undefined, '', '../x.jpg', 'u/../x', 'u//x', '/u/x', 'u\\x', 42]) {
    assert.equal(thumbnailPublicUrl(BASE, p), null, String(p));
  }
  assert.equal(thumbnailPublicUrl(null, 'u/x.jpg'), null);
  assert.equal(thumbnailPublicUrl('', 'u/x.jpg'), null);
  assert.equal(thumbnailPublicUrl('javascript:alert(1)', 'u/x.jpg'), null);
});

test('toSavedPost: 행 → 화면 모델, places 는 position 순', () => {
  const p = toSavedPost(row(), BASE)!;
  assert.equal(p.id, 'post-1');
  assert.equal(p.platform, 'youtube');
  assert.equal(p.sourceUrl, 'https://www.youtube.com/shorts/abc');
  assert.equal(p.thumbnailPath, 'user-1/thumb-1.jpg');
  assert.equal(p.thumbnailUrl, 'https://abc.supabase.co/storage/v1/object/public/thumbnails/user-1/thumb-1.jpg');
  assert.deepEqual(p.places.map((x) => x.place_name), ['A', 'B']);
  assert.equal(p.places[0].naver_map_url, 'https://map.naver.com/p/search/A');
});

test('toSavedPost: 지도 링크는 safeMapUrl 검증 (다른 호스트·http 는 null)', () => {
  const p = toSavedPost(
    row({ places: [place(0, 'A', { naver_map_url: 'https://evil.example/x', kakao_map_url: 'http://map.kakao.com/link/search/A' })] }),
    BASE,
  )!;
  assert.equal(p.places[0].naver_map_url, null);
  assert.equal(p.places[0].kakao_map_url, null);
});

test('toSavedPost: 좌표·메뉴 정규화 (한쪽만 있는 좌표 버림, 문자열 아닌 메뉴 제거)', () => {
  const p = toSavedPost(row({ places: [place(0, 'A', { lat: 35.1, lng: null, recommended_menu: ['a', 1, ''] })] }), BASE)!;
  assert.equal(p.places[0].lat, null);
  assert.equal(p.places[0].lng, null);
  assert.deepEqual(p.places[0].recommended_menu, ['a']);
});

test('toSavedPost: 썸네일 없음·원본 URL 이상·places 없음', () => {
  const p = toSavedPost(row({ thumbnail_path: null, source_url: 'javascript:alert(1)', places: null, caption: null }), BASE)!;
  assert.equal(p.thumbnailPath, null);
  assert.equal(p.thumbnailUrl, null);
  assert.equal(p.sourceUrl, null);
  assert.deepEqual(p.places, []);
  assert.equal(p.caption, '');
});

test('toSavedPost: 이름 없는 장소는 뺀다', () => {
  const p = toSavedPost(row({ places: [place(0, ''), place(1, 'B')] }), BASE)!;
  assert.deepEqual(p.places.map((x) => x.place_name), ['B']);
});

test('toSavedPost: id·플랫폼이 없거나 이상하면 null', () => {
  assert.equal(toSavedPost(row({ id: null }), BASE), null);
  assert.equal(toSavedPost(row({ source_platform: 'naver' }), BASE), null);
  assert.equal(toSavedPost('x', BASE), null);
  assert.equal(toSavedPost(null, BASE), null);
});

test('toSavedPosts: 잘못된 행은 빼고 최신순', () => {
  const list = toSavedPosts(
    [
      row({ id: 'old', created_at: '2026-11-01T00:00:00Z' }),
      { bad: true },
      row({ id: 'new', created_at: '2026-12-01T00:00:00Z' }),
    ],
    BASE,
  );
  assert.deepEqual(list.map((p) => p.id), ['new', 'old']);
  assert.deepEqual(toSavedPosts(null, BASE), []);
});

test('formatSavedDate: 기기 시간대 기준 YYYY.MM.DD, 읽을 수 없으면 null', () => {
  const local = new Date(2026, 11, 1, 9, 30).toISOString();
  assert.equal(formatSavedDate(local), '2026.12.01');
  assert.equal(formatSavedDate('nope'), null);
  assert.equal(formatSavedDate(null), null);
});

test('toSavedPost: Storage 복사본이 없으면 원본 썸네일 URL(https)로 대체', () => {
  const p = toSavedPost(row({ thumbnail_path: null, thumbnail_source_url: 'https://i.ytimg.com/vi/x/hq.jpg' }), BASE)!;
  assert.equal(p.thumbnailPath, null);
  assert.equal(p.thumbnailUrl, 'https://i.ytimg.com/vi/x/hq.jpg');
  const q = toSavedPost(row({ thumbnail_path: null, thumbnail_source_url: 'http://i.ytimg.com/x.jpg' }), BASE)!;
  assert.equal(q.thumbnailUrl, null);
  // 복사본이 있으면 그쪽 우선
  const r = toSavedPost(row({ thumbnail_source_url: 'https://i.ytimg.com/vi/x/hq.jpg' }), BASE)!;
  assert.match(r.thumbnailUrl ?? '', /\/storage\/v1\/object\/public\/thumbnails\//);
});

test('select 문: 새 문은 places 의 id·origin·updated_at 포함, 대체 문은 origin·updated_at 없이 id 포함', () => {
  for (const col of ['origin', 'updated_at']) {
    assert.ok(POSTS_SELECT.includes(col), col);
    assert.ok(!POSTS_SELECT_LEGACY.includes(col), col);
  }
  assert.match(POSTS_SELECT, /places\(id, /);
  assert.match(POSTS_SELECT_LEGACY, /places\(id, /);
});

test('toSavedPost: 장소 id·origin·updatedAt (없거나 이상하면 null)', () => {
  const p = toSavedPost(
    row({
      places: [
        place(0, 'A', { id: 'pl-1', origin: 'user', updated_at: '2026-12-02T00:00:00Z' }),
        place(1, 'B', { origin: 'robot' }),
      ],
    }),
    BASE,
  )!;
  assert.equal(p.places[0].id, 'pl-1');
  assert.equal(p.places[0].origin, 'user');
  assert.equal(p.places[0].updatedAt, '2026-12-02T00:00:00Z');
  assert.equal(p.places[1].id, null);
  assert.equal(p.places[1].origin, null);
  assert.equal(p.places[1].updatedAt, null);
});

test('isMissingColumnError: 42703 이나 origin·updated_at 없음 메시지만', () => {
  assert.equal(isMissingColumnError({ code: '42703', message: 'column places_1.origin does not exist' }), true);
  assert.equal(isMissingColumnError({ message: 'column places_1.updated_at does not exist' }), true);
  assert.equal(isMissingColumnError({ code: '42501', message: 'permission denied for table posts' }), false);
  assert.equal(isMissingColumnError({ message: 'Failed to fetch' }), false);
  assert.equal(isMissingColumnError(null), false);
});

test('selectPostsWithFallback: 컬럼이 없을 때만 기존 컬럼으로 다시 조회', async () => {
  const used: string[] = [];
  const r = await selectPostsWithFallback(async (select) => {
    used.push(select);
    return select === POSTS_SELECT
      ? { data: null, error: { code: '42703', message: 'column places_1.origin does not exist' } }
      : { data: [], error: null };
  });
  assert.deepEqual(used, [POSTS_SELECT, POSTS_SELECT_LEGACY]);
  assert.equal(r.error, null);

  const used2: string[] = [];
  const r2 = await selectPostsWithFallback(async (select) => {
    used2.push(select);
    return { data: null, error: { code: '42501', message: 'permission denied' } };
  });
  assert.deepEqual(used2, [POSTS_SELECT]);
  assert.equal(r2.error?.code, '42501');

  const used3: string[] = [];
  await selectPostsWithFallback(async (select) => (used3.push(select), { data: [], error: null }));
  assert.deepEqual(used3, [POSTS_SELECT]);
});

test('select 문: 새 문만 visited_at·visit_note 포함, 중간 문은 origin·updated_at 까지', () => {
  for (const col of ['visited_at', 'visit_note']) {
    assert.ok(POSTS_SELECT.includes(col), col);
    assert.ok(!POSTS_SELECT_NO_VISITS.includes(col), col);
    assert.ok(!POSTS_SELECT_LEGACY.includes(col), col);
  }
  assert.ok(POSTS_SELECT_NO_VISITS.includes('origin'));
  assert.ok(POSTS_SELECT_NO_VISITS.includes('updated_at'));
});

test('selectPostsWithFallback: 가 봤어요 컬럼만 없으면 그 컬럼만 빼고 다시 조회', async () => {
  const used: string[] = [];
  const r = await selectPostsWithFallback(async (select) => {
    used.push(select);
    return select === POSTS_SELECT
      ? { data: null, error: { code: '42703', message: 'column places_1.visited_at does not exist' } }
      : { data: [{ id: 'x' }], error: null };
  });
  assert.deepEqual(used, [POSTS_SELECT, POSTS_SELECT_NO_VISITS]);
  assert.equal(r.error, null);
});

test('selectPostsWithFallback: 컬럼 이름 없는 42703 이 두 번이면 기존 컬럼까지 내려간다', async () => {
  const used: string[] = [];
  const r = await selectPostsWithFallback(async (select) => {
    used.push(select);
    return select === POSTS_SELECT_LEGACY ? { data: [], error: null } : { data: null, error: { code: '42703', message: 'undefined column' } };
  });
  assert.deepEqual(used, [POSTS_SELECT, POSTS_SELECT_NO_DRAWER, POSTS_SELECT_NO_DEADLINE, POSTS_SELECT_NO_VISITS, POSTS_SELECT_LEGACY]);
  assert.equal(r.error, null);

  // 중간 조회가 다른 이유로 실패하면 그 결과를 그대로 돌려준다
  const used2: string[] = [];
  const r2 = await selectPostsWithFallback(async (select) => {
    used2.push(select);
    return select === POSTS_SELECT
      ? { data: null, error: { code: '42703', message: 'column places_1.visit_note does not exist' } }
      : { data: null, error: { code: '42501', message: 'permission denied' } };
  });
  assert.deepEqual(used2, [POSTS_SELECT, POSTS_SELECT_NO_VISITS]);
  assert.equal(r2.error?.code, '42501');
});

test('isMissingColumnError: visited_at·visit_note 없음 메시지도', () => {
  assert.equal(isMissingColumnError({ message: 'column places_1.visit_note does not exist' }), true);
  assert.equal(isMissingColumnError({ message: "Could not find the 'visited_at' column" }), true);
});

test('toSavedPost: 장소 visitedAt·visitNote (없거나 빈 기록이면 null)', () => {
  const p = toSavedPost(
    row({
      places: [
        place(0, 'A', { id: 'pl-1', visited_at: '2026-12-02T00:00:00Z', visit_note: '라떼가 진했어요' }),
        place(1, 'B', { id: 'pl-2', visited_at: '2026-12-02T00:00:00Z', visit_note: '   ' }),
        place(2, 'C'),
      ],
    }),
    BASE,
  )!;
  assert.equal(p.places[0].visitedAt, '2026-12-02T00:00:00Z');
  assert.equal(p.places[0].visitNote, '라떼가 진했어요');
  assert.equal(p.places[1].visitNote, null);
  assert.equal(p.places[2].visitedAt, null);
  assert.equal(p.places[2].visitNote, null);
});

test('마감일: places 행의 ends_on·ends_reason 을 읽고, 형식이 틀리면 null', () => {
  const post = toSavedPost(
    {
      id: 'p1',
      source_platform: 'instagram',
      places: [
        place(0, '성수 팝업', { ends_on: '2026-12-31', ends_reason: 'popup' }),
        place(1, '마감 없음'),
        place(2, '잘못된 날짜', { ends_on: '2026-02-30', ends_reason: 'popup' }),
        place(3, '이유 모름', { ends_on: '2026-12-24', ends_reason: 'weird' }),
      ],
    },
    BASE,
  );
  assert.deepEqual(
    post?.places.map((p) => [p.endsOn, p.endsReason]),
    [
      ['2026-12-31', 'popup'],
      [null, null],
      [null, null],
      ['2026-12-24', null],
    ],
  );
});

test('selectPostsWithFallback: 마감일 컬럼만 없으면 NO_DEADLINE (가 봤어요 컬럼은 유지)', async () => {
  const used: string[] = [];
  const r = await selectPostsWithFallback(async (select) => {
    used.push(select);
    return select.includes('ends_on')
      ? { data: null, error: { code: '42703', message: 'column places_1.ends_on does not exist' } }
      : { data: [], error: null };
  });
  assert.deepEqual(used, [POSTS_SELECT, POSTS_SELECT_NO_DEADLINE]);
  assert.equal(r.error, null);
  assert.ok(POSTS_SELECT.includes('ends_reason'));
  assert.ok(POSTS_SELECT_NO_DEADLINE.includes('visited_at'));
  assert.ok(!POSTS_SELECT_NO_DEADLINE.includes('ends_on'));
  assert.equal(isMissingColumnError({ message: "Could not find the 'ends_reason' column" }), true);
});

test('직접 추가한 장소와 나중에 바뀐 장소의 표시를 구분한다', () => {
  const at = '2026-12-04T00:00:00+00:00';
  assert.equal(userPlaceLabel({ savedAt: at, updatedAt: at }), '직접 추가한 장소');
  assert.equal(userPlaceLabel({ savedAt: at, updatedAt: '2026-12-05T00:00:00+00:00' }), '직접 넣거나 고친 장소');
  assert.equal(userPlaceLabel({ savedAt: null, updatedAt: null }), '직접 넣거나 고친 장소');
});

test('네이버 지도 리스트 게시물: 라벨·제목·원본 링크 글자', () => {
  assert.equal(postHeading('naver_list'), '네이버 지도 리스트');
  assert.equal(postHeading('youtube'), 'YouTube 게시물');
  assert.equal(sourceLinkText('naver_list').short, '네이버 지도');
  assert.equal(sourceLinkText('instagram').short, '원본 영상');
});
