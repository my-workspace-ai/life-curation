import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, Keyboard, Platform, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type FlatListInstance } from 'react-native';
import Animated from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-screens/experimental';

import { Button } from '@/components/Button';
import { CollectionRow } from '@/components/CollectionRow';
import { DrawerEntry } from '@/components/DrawerEntry';
import { DrawerIntroCard } from '@/components/DrawerIntroCard';
import { FilterChips } from '@/components/FilterChips';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { AnimatedCard, cardEntering, cardLayout } from '@/components/Motion';
import { PostCard } from '@/components/PostCard';
import { PressableScale } from '@/components/PressableScale';
import { SavedMap } from '@/components/SavedMap';
import { SavedPlaceCard } from '@/components/SavedPlaceCard';
import { signInWithKakao, useSession } from '@/lib/auth';
import { timingParamOf } from '@/lib/backgroundShare';
import {
  buildCollectionCards,
  refKey,
  repeatBadgeLabel,
  repeatCountByRef,
  repeatedPlaces,
  timingCollectionCards,
  type CollectionCard,
} from '@/lib/collections';
import { courseMapSupported } from '@/lib/courseMap';
import { drawerIntro, droppedSince, splitDrawer, todayDate } from '@/lib/drawer';
import { loadSavedPosts } from '@/lib/drawerClient';
import { syncDrawerNudges } from '@/lib/drawerNudgeSync';
import { dismissIntro, readIntroDismissed, readLastSeen, writeLastSeen } from '@/lib/drawerStorage';
import { fadeBadgeLabel } from '@/lib/fading';
import { alertFailure } from '@/lib/haptics';
import { THUMBNAIL_BUCKET, type SavedPlace, type SavedPost } from '@/lib/myPosts';
import { importDoneTitle, importNoticeBox, NAVER_LIST_PRIVATE_AGAIN, type ImportNotice } from '@/lib/naverList';
import {
  categoryOptions,
  emptyPostHits,
  filterPlaces,
  isFiltering,
  isVisited,
  regionOptions,
  savedSpots,
  timingOptions,
  visitOptions,
  type PlaceHit,
  type TimingStatus,
  type VisitStatus,
} from '@/lib/postFilter';
import { mapSpots, unmappedLabel } from '@/lib/savedMap';
import { syncShareReminders } from '@/lib/shareReminderSync';
import { sampleAnalyzePath } from '@/lib/onboarding';
import { supabase } from '@/lib/supabase';
import { loadErrorText } from '@/lib/loadError';
import { readPlanEndsNote, refreshPlanReminders } from '@/lib/planReminderSync';
import { askTogether } from '@/lib/togetherPlan';
import { useTabLeave, useTabScrollTop } from '@/lib/useTabPress';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { useVisitToggle } from '@/lib/useVisitToggle';
import { fontSize, fontWeight, lineHeight, radius, savedMap, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 내 장소 탭 (/my): 카카오 로그인 안내 / 저장한 게시물 목록·검색·필터·삭제.
 * 위에서부터: 검색창 + "필터" 버튼 → 묶음 카드 줄(여러 번 본 곳·동네·카테고리·아직 안 간 곳·가 본 곳, lib/collections) → 게시물 수 머리글.
 * 칩 줄(상태·카테고리·지역)은 "필터" 버튼으로 펼칠 때만 보여 첫 화면의 밀도를 낮춘다. 묶음 카드를 누르면 해당 칩을 걸고 칩 줄을 펼친다.
 * 조건이 없으면 게시물 카드(PostCard) 목록이고, 검색·필터 중에는 조건에 맞는 장소만 한 줄씩(SavedPlaceCard) 보인다. 수는 어디서나 서로 다른 장소 수다 (lib/postFilter.ts).
 * "지도"를 누르면 같은 조건의 장소를 지도로 본다 (iOS, SavedMap). 핀을 누르면 장소 카드를 아래에 표시한다.
 * 다녀온 장소는 장소 행에 "다녀옴" 배지를 단다. 안 간 장소는 저장 후 경과일에 따라 책갈피·강조 띠가 옅어지고(lib/fading.ts),
 * 서랍으로 내려가기 7일 전부터 "N일 뒤 서랍" 배지를 단다. 마감일이 있으면 마감 배지를 단다.
 * 서랍으로 내려간 장소는 목록·묶음·칩에서 빠지고 서랍 줄(DrawerEntry → /drawer)에 모인다. 검색할 때는 함께 찾는다 (lib/drawer.ts).
 * 묶음·칩 맨 앞에 시기(곧 끝나요·곧 잊힐 곳)를 둔다.
 * 목록을 읽을 때마다 공유 완료 알림에 붙일 리마인드 후보를 공유 키체인에 다시 써 둔다 (lib/shareReminderSync.ts, 5분 간격).
 * 계정(이름·로그아웃)과 관리자 링크는 설정 탭(/settings)에 있다.
 * posts·places 는 supabase-js 로 직접 읽고 지운다 (RLS: 본인 행만). 계정 삭제는 추후.
 * 게시물을 누르면 /post/[id] (장소 수정·삭제·추가). 돌아오면 다시 읽어 최신으로 보여 준다.
 * "네이버 지도에서 가져오기"는 /import/naver 를 연다. 가져온 뒤 돌아오면 저장한 수와 비공개로 돌려도 된다는 안내를 맨 위에 한 번 보여 준다.
 */
export default function MyPage() {
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  if (!supabase) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Message
          tone="error"
          title="앱 설정(Supabase 주소·키)이 비어 있어요"
          body=".env 에 EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY 를 설정한 뒤 앱을 다시 빌드하세요."
        />
      </View>
    );
  }
  if (session === undefined) {
    return (
      <View style={[styles.flex, styles.centerFill]}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
      </View>
    );
  }
  return session ? <SavedList userId={session.user.id} /> : <LoginPanel />;
}

function LoginPanel() {
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await signInWithKakao();
      if (!r.ok && !r.cancelled) setError(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.padded}
      // 탭 바 여백은 아래 목록과 같은 이유로 직접 켠다
      contentInsetAdjustmentBehavior="automatic"
      alwaysBounceVertical={false}
    >
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">
          본 영상 속 장소를{'\n'}내 장소에 모아 두세요
        </Text>
        <Text style={styles.muted}>
          카카오로 로그인하면 공유해서 분석한 게시물과 장소가 자동으로 저장돼요. 로그인하지 않아도 분석은 할 수 있어요.
        </Text>
        <KakaoLoginButton onPress={onLogin} loading={busy} />
      </View>
      {error ? <Message tone="error" title="로그인하지 못했어요" body={error} /> : null}
    </ScrollView>
  );
}

function SavedList({ userId }: { userId: string }) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [allPosts, setPosts] = useState<SavedPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [region, setRegion] = useState<string | null>(null);
  const [visit, setVisit] = useState<VisitStatus | null>(null);
  const [timing, setTiming] = useState<TimingStatus | null>(null);
  // "여러 번 본 곳" 묶음 필터 (RepeatedPlace.key)
  const [repeatKey, setRepeatKey] = useState<string | null>(null);
  // 지우는 중인 게시물: 화면(날아가는 카드)용 상태와 중복 삭제 방지용 ref
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(() => new Set());
  const navigation = useNavigation();
  /** 끝나는 약속을 확인하는 동안 확인 창을 두 번 표시하지 않는다 */
  const askingDelete = useRef(false);
  const deletingRef = useRef<Set<string>>(new Set());
  // "외 N곳 더 보기"를 펼친 게시물 (이 탭을 보는 동안만 기억한다. 앱을 다시 열면 모두 접힌 상태)
  const [expandedPosts, setExpandedPosts] = useState<ReadonlySet<string>>(() => new Set());
  // 칩 필터 줄(방문·카테고리·지역)을 펼쳤는지. 접어도 고른 칩은 "필터 N" 버튼에 수로 남는다
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [onMap, setOnMap] = useState(false);
  /** 지도에서 고른 장소 */
  const [selected, setSelected] = useState<string[]>([]);
  const [mapHeight, setMapHeight] = useState(0);
  const [cardHeight, setCardHeight] = useState(0);

  const [introDismissed, setIntroDismissed] = useState(true);
  // 지난번에 본 뒤 서랍으로 내려간 곳 수 (이 화면을 보는 동안 유지)
  const [dropped, setDropped] = useState(0);

  /** 늦게 온 앞 목록이 새 목록을 덮어쓰지 않게 하는 요청 번호 */
  const turn = useRef(0);
  const reload = useRef<() => void>(NOOP);
  const list = useRef<FlatListInstance | null>(null);
  const scrolled = useRef(0);
  const toTop = useCallback((animated = true) => list.current?.scrollToOffset({ offset: 0, animated }), []);
  useTabScrollTop(toTop);
  useTabLeave('my', useCallback(() => setQuery(''), []));
  const visitToggle = useVisitToggle(
    (change) => setPosts((prev) => (prev ? change(prev) : prev)),
    () => reload.current(),
  );
  const { beginRead, release } = visitToggle;
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const current = beginRead();
    const r = await loadSavedPosts(userId, { start: true });
    if (mine !== turn.current) return;
    if (r.error !== null) {
      console.log(`[my] load error=${r.error}`);
      setError(loadErrorText(r.error));
      return;
    }
    const at = new Date();
    const [lastSeen, dismissed] = await Promise.all([readLastSeen(userId, at), readIntroDismissed(userId)]);
    if (mine !== turn.current) return;
    setIntroDismissed(dismissed);
    // 약속을 방금 확인했을 때만 내려간 곳을 알리고 알림을 예약한다
    if (r.holds === 'fresh') {
      const fell = droppedSince(r.posts, lastSeen, at).length;
      if (fell > 0 || lastSeen !== todayDate(at)) setDropped(fell);
      void writeLastSeen(userId, at);
      void syncDrawerNudges(userId, r.posts, r.seq);
    }
    setError(null);
    // 읽는 동안 가 봤어요를 눌렀으면 앞서 읽은 목록으로 덮어쓰지 않는다
    if (!current()) return;
    // 지우는 중인 게시물은 서버에 아직 있어도 다시 보여 주지 않는다
    setPosts(r.posts.filter((p) => !deletingRef.current.has(p.id)));
    // 다음 공유 완료 알림에 붙일 잊은 곳 후보 (iOS, 실패해도 목록과 무관)
    void syncShareReminders();
  }, [userId, beginRead]);
  reload.current = () => void load();

  useEffect(() => {
    setPosts(null);
  }, [userId]);

  // 처음 열 때, 게시물 화면에서 돌아올 때, 앱이 앞으로 돌아올 때 다시 읽는다 (장소 수정·삭제, 앱 밖에서 저장한 게시물). 검색어와 필터는 그대로 둔다
  useForegroundFocus(load, NOOP);

  // 네이버 지도 리스트를 가져온 뒤 돌아왔으면 결과를 맨 위에 보여 준다
  const [imported, setImported] = useState<ImportNotice | null>(null);
  useFocusEffect(
    useCallback(() => {
      const notice = importNoticeBox.take();
      if (!notice) return;
      setImported(notice);
      toTop(false);
      AccessibilityInfo.announceForAccessibility(`${importDoneTitle(notice.added, notice.again)}. ${NAVER_LIST_PRIVATE_AGAIN}`);
    }, [toTop]),
  );
  const openNaverImport = () => {
    Keyboard.dismiss();
    setImported(null);
    router.push('/import/naver');
  };

  // 알림에서 왔으면 시기 필터를 걸어 해당하는 곳만 보여 준다. 해당하는 곳이 없으면 필터는 걸리지 않는다
  const { timing: timingParam } = useLocalSearchParams<{ timing?: string }>();
  useEffect(() => {
    const t = timingParamOf(timingParam);
    if (t === null || allPosts === null) return;
    router.setParams({ timing: undefined });
    if (!timingOptions(splitDrawer(allPosts, new Date()).active, new Date()).some((o) => o.value === t)) return;
    setQuery('');
    setCategory(null);
    setRegion(null);
    setVisit(null);
    setRepeatKey(null);
    setTiming(t);
    setFiltersOpen(true);
  }, [timingParam, allPosts]);

  // 시기와 서랍은 지금 날짜 기준. 목록을 다시 읽을 때 기준 시각도 갱신한다
  const now = useMemo(() => new Date(), [allPosts]);
  const drawer = useMemo(() => splitDrawer(allPosts ?? [], now), [allPosts, now]);
  // 이름을 아는 곳은 서랍에 있어도 찾을 수 있게 검색 대상에 포함한다
  const searching = query.trim() !== '';
  const posts = allPosts === null ? null : searching ? allPosts : drawer.active;
  const intro = useMemo(() => drawerIntro(allPosts ?? [], now), [allPosts, now]);
  const categories = useMemo(() => categoryOptions(posts ?? []), [posts]);
  const regions = useMemo(() => regionOptions(posts ?? []), [posts]);
  const visits = useMemo(() => visitOptions(posts ?? []), [posts]);
  const timings = useMemo(() => timingOptions(posts ?? [], now), [posts, now]);
  const activeTiming = timing !== null && timings.some((o) => o.value === timing) ? timing : null;
  // 장소가 모두 사라지면 상태 칩도 없으니 전체로 되돌린다
  const activeVisit = visit !== null && visits.length > 0 ? visit : null;
  // 고른 칩이 목록에서 사라지면(장소 삭제 등) 전체로 되돌린다
  const activeCategory = category !== null && categories.some((o) => o.label === category) ? category : null;
  const activeRegion = region !== null && regions.some((o) => o.label === region) ? region : null;
  const repeats = useMemo(() => repeatedPlaces(posts ?? []), [posts]);
  const repeatCounts = useMemo(() => repeatCountByRef(repeats), [repeats]);
  const collectionCards = useMemo(
    () => [...timingCollectionCards(posts ?? [], now), ...buildCollectionCards(posts ?? [])],
    [posts, now],
  );
  // 고른 묶음이 사라지면(게시물 삭제 등) 필터를 푼다
  const activeRepeat = repeatKey !== null ? (repeats.find((r) => r.key === repeatKey) ?? null) : null;
  const filter = { query, category: activeCategory, region: activeRegion, visit: activeVisit, timing: activeTiming, now };
  useEffect(release, [query, activeCategory, activeRegion, activeVisit, activeTiming, repeatKey, release]);
  const filtering = isFiltering(filter) || activeRepeat !== null;
  // 여러 번 본 곳은 저장한 영상마다 한 줄씩 보인다
  const hitsWith = (keep?: ReadonlySet<string>): PlaceHit[] => {
    if (!activeRepeat) return filterPlaces(posts ?? [], filter, keep);
    return activeRepeat.refs.flatMap((r): PlaceHit[] => {
      const post = posts?.find((p) => p.id === r.postId);
      const place = post?.places[r.index];
      if (!post || !place || filterPlaces([{ ...post, places: [place] }], filter, keep).length === 0) return [];
      return [{ key: refKey(r.postId, r.index), post, place, index: r.index, postCount: activeRepeat.count }];
    });
  };
  const hits = useMemo(
    () => hitsWith(visitToggle.fresh),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [posts, query, activeCategory, activeRegion, activeVisit, activeTiming, now, activeRepeat, visitToggle.fresh],
  );
  // 방금 다녀온 곳은 되돌릴 수 있게 남겨 두지만 칩의 수와 같도록 수에는 넣지 않는다
  const hitCount = useMemo(
    () => hitsWith().length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [posts, query, activeCategory, activeRegion, activeVisit, activeTiming, now, activeRepeat],
  );
  const bare = useMemo(
    () => (activeRepeat ? [] : emptyPostHits(posts ?? [], filter)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [posts, query, activeCategory, activeRegion, activeVisit, activeTiming, activeRepeat],
  );
  const rows: Row[] = filtering
    ? [...hits.map((hit): Row => ({ key: `place-${hit.key}`, hit })), ...bare.map((post): Row => ({ key: post.id, post }))]
    : (posts ?? []).map((post) => ({ key: post.id, post }));
  const spots = useMemo(() => mapSpots(hits), [hits]);
  const chipCount = [activeTiming, activeVisit, activeCategory, activeRegion].filter((v) => v !== null).length;
  const showChips = filtersOpen;
  const placeCount = useMemo(() => savedSpots(posts ?? []).length, [posts]);
  const toggleExpanded = (id: string) =>
    setExpandedPosts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const badgesFor = (post: SavedPost) => (place: SavedPost['places'][number], index: number) => {
    const seen = repeatCounts.get(refKey(post.id, index));
    return [
      isVisited(place) ? { label: VISITED_BADGE.label, tone: 'accent' as const, a11yLabel: VISITED_BADGE.a11yLabel } : null,
      // 책갈피·띠는 그림이라 단계 이름을 글자로도 보여 준다 (화면 낭독기)
      fadeBadgeLabel(post, place, now),
      seen ? repeatBadgeLabel(seen) : null,
    ];
  };
  const hitBadges = (hit: PlaceHit) => [
    isVisited(hit.place) ? { label: VISITED_BADGE.label, tone: 'accent' as const, a11yLabel: VISITED_BADGE.a11yLabel } : null,
    fadeBadgeLabel(hit.post, hit.place, now),
    hit.postCount > 1 && !activeRepeat ? repeatBadgeLabel(hit.postCount) : null,
  ];
  const clearFilter = () => {
    Keyboard.dismiss();
    setQuery('');
    setCategory(null);
    setRegion(null);
    setVisit(null);
    setTiming(null);
    setRepeatKey(null);
  };
  const onSelectCollection = (card: CollectionCard) => {
    Keyboard.dismiss();
    if (card.kind === 'repeat') setRepeatKey(card.repeatKey);
    else if (card.kind === 'region') setRegion(card.region);
    else if (card.kind === 'visit') setVisit(card.status);
    else if (card.kind === 'timing') setTiming(card.timing);
    else setCategory(card.category);
    // 고른 묶음이 어느 칩인지 보이게 칩 줄을 펼친다 (여러 번 본 곳은 칩이 없다)
    if (card.kind !== 'repeat') setFiltersOpen(true);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const onDelete = async (post: SavedPost) => {
    if (askingDelete.current) return;
    askingDelete.current = true;
    const note = await readPlanEndsNote((allPosts?.find((p) => p.id === post.id) ?? post).places.flatMap((p) => p.id ?? []));
    askingDelete.current = false;
    if (!navigation.isFocused()) return;
    const inDrawer = drawer.countByPost.get(post.id) ?? 0;
    const body = inDrawer > 0 ? `이 게시물에서 찾은 장소와 서랍에 있는 ${inDrawer}곳도 함께 삭제돼요.` : '이 게시물에서 찾은 장소도 함께 삭제돼요.';
    Alert.alert('게시물을 삭제할까요?', note === null ? body : `${body}\n\n${note}`, [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        // 누르는 즉시 서버에서 지우고, 카드는 날아간 뒤 onCardRemoved 가 목록에서 뺀다
        onPress: () => void startDelete(post),
      },
    ]);
  };

  const setRemoving = (id: string, on: boolean) =>
    setRemovingIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const startDelete = async (post: SavedPost) => {
    if (!supabase || deletingRef.current.has(post.id)) return; // 같은 게시물을 두 번 지우지 않는다
    deletingRef.current.add(post.id);
    setRemoving(post.id, true);
    const { error: e } = await supabase.from('posts').delete().eq('id', post.id);
    if (e) {
      console.log(`[my] delete error=${e.message}`);
      // 카드를 제자리로 돌리고 서버 상태로 다시 읽는다
      deletingRef.current.delete(post.id);
      setRemoving(post.id, false);
      alertFailure('삭제하지 못했어요', '잠시 뒤 다시 시도해 주세요.');
      await load();
      return;
    }
    // 성공: 카드는 계속 날아가고, 끝나면 onCardRemoved 가 목록에서 뺀다
    refreshPlanReminders();
    deletingRef.current.delete(post.id);
    if (post.thumbnailPath) {
      // 파일 삭제 실패는 목록에 영향 없음 (고아 파일은 로그만)
      const { error: se } = await supabase.storage.from(THUMBNAIL_BUCKET).remove([post.thumbnailPath]);
      if (se) console.log(`[my] thumbnail remove error=${se.message}`);
    }
  };

  /**
   * 카드가 날아간 뒤 목록에서만 뺀다 (서버 삭제는 startDelete 가 이미 시작했다).
   * 서버 삭제가 실패하면 startDelete 가 다시 읽어 되살린다.
   */
  const onCardRemoved = (id: string) => {
    setPosts((prev) => (prev ? prev.filter((p) => p.id !== id) : prev));
    setRemovingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const openDrawer = () => {
    setDropped(0);
    router.push('/drawer');
  };

  const openPost = (post: SavedPost, extra: { add?: '1'; place?: string; note?: '1' } = {}) => {
    Keyboard.dismiss();
    router.push({ pathname: '/post/[id]', params: { id: post.id, ...extra } });
  };
  const openPlace = (post: SavedPost, place: SavedPlace) => openPost(post, place.id ? { place: place.id } : {});
  const openNote = (post: SavedPost, place: SavedPlace) => openPost(post, place.id ? { place: place.id, note: '1' } : {});

  const asking = useRef(false);
  /** 탭을 떠났으면 열지 않는다 */
  const ask = async (place: SavedPlace) => {
    if (asking.current || !place.id || !place.place_name) return;
    asking.current = true;
    await askTogether([{ id: place.id, name: place.place_name, kakaoMapUrl: place.kakao_map_url, naverMapUrl: place.naver_map_url }], () => navigation.isFocused());
    asking.current = false;
  };

  const placeCard = (hit: PlaceHit) => (
    <SavedPlaceCard hit={hit} badge={hitBadges(hit)} visit={visitToggle} onOpen={() => openPlace(hit.post, hit.place)} onNote={() => openNote(hit.post, hit.place)} onAsk={hit.place.id && hit.place.place_name ? () => void ask(hit.place) : undefined} />
  );

  const chips = (
    <>
      {timings.length > 0 ? (
        <FilterChips
          title="시기"
          options={timings}
          selected={timings.find((o) => o.value === activeTiming)?.label ?? null}
          onSelect={(label) => setTiming(timings.find((o) => o.label === label)?.value ?? null)}
        />
      ) : null}
      <FilterChips
        title="방문"
        options={visits}
        selected={visits.find((o) => o.value === activeVisit)?.label ?? null}
        onSelect={(label) => setVisit(visits.find((o) => o.label === label)?.value ?? null)}
      />
      <FilterChips title="카테고리" options={categories} selected={activeCategory} onSelect={setCategory} />
      <FilterChips title="지역" options={regions} selected={activeRegion} onSelect={setRegion} />
    </>
  );

  // 목록을 내려도 남는 줄
  const search =
    allPosts && allPosts.length > 0 ? (
      <View style={styles.searchRow}>
        <TextInput
          value={query}
          onChangeText={(t) => {
            setQuery(t);
            toTop(false);
          }}
          placeholder="장소, 주소, 캡션"
          placeholderTextColor={colors.textTertiary}
          selectionColor={colors.accent}
          keyboardAppearance={scheme}
          autoCorrect={false}
          // true(기본값)면 입력칸에서 시작한 옆 밀기가 탭 이동 대신 키보드를 올리므로 TabSwipe 에 넘긴다
          rejectResponderTermination={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
          accessibilityLabel="저장한 장소 검색, 장소 이름·주소·캡션"
          style={styles.searchInput}
        />
        {courseMapSupported(Platform.OS) && posts !== null && placeCount > 0 ? (
          <PressableScale
            feedback="chip"
            haptic={null}
            accessibilityRole="button"
            accessibilityLabel={onMap ? '목록으로 보기' : '지도로 보기'}
            onPress={() => {
              Keyboard.dismiss();
              setSelected([]);
              setOnMap((v) => !v);
            }}
            style={styles.filterButton}
          >
            <Text style={styles.filterButtonText}>{onMap ? '목록' : '지도'}</Text>
          </PressableScale>
        ) : null}
        {timings.length + visits.length + categories.length + regions.length > 0 ? (
          <PressableScale
            feedback="chip"
            haptic={null}
            accessibilityRole="button"
            accessibilityState={{ expanded: showChips }}
            accessibilityLabel={chipCount > 0 ? `필터, ${chipCount}개 적용 중` : '필터'}
            accessibilityHint={showChips ? '시기·방문·카테고리·지역 칩을 접어요' : '시기·방문·카테고리·지역 칩을 펼쳐요'}
            onPress={() => {
              Keyboard.dismiss();
                // 칩은 목록의 맨 위에 펼쳐진다. 내려서 보이지 않던 칩은 접지 않고 다시 보여 준다
              setFiltersOpen(!showChips || (!onMap && scrolled.current > size.minTouch));
              toTop(false);
            }}
            style={[styles.filterButton, chipCount > 0 && styles.filterButtonActive]}
          >
            <Text style={chipCount > 0 ? styles.filterButtonTextActive : styles.filterButtonText}>
              {chipCount > 0 ? `필터 ${chipCount}` : '필터'}
            </Text>
          </PressableScale>
        ) : null}
      </View>
    ) : null;

  const filters =
    allPosts && allPosts.length > 0 ? (
      <View style={styles.filters}>
        {/* 검색·필터 중에는 숨긴다 (묶음은 처음 열었을 때 한눈에 보는 용도) */}
        {onMap || filtering || introDismissed || intro === null ? null : (
          <DrawerIntroCard
            date={intro.date}
            dropped={intro.dropped}
            onClose={() => {
              setIntroDismissed(true);
              void dismissIntro(userId);
            }}
          />
        )}
        {onMap || filtering ? null : <CollectionRow cards={collectionCards} onSelect={onSelectCollection} />}
        {onMap || filtering || drawer.items.length === 0 ? null : (
          <DrawerEntry count={drawer.items.length} dropped={Math.min(dropped, drawer.items.length)} onPress={openDrawer} />
        )}
        {activeRepeat ? (
          <View style={styles.repeatFilter}>
            <Text style={styles.repeatFilterText} numberOfLines={2}>
              {activeRepeat.name} · {repeatBadgeLabel(activeRepeat.count)}
            </Text>
            <PressableScale
              feedback="link"
              accessibilityRole="button"
              accessibilityLabel={`${activeRepeat.name} 묶음 보기 해제, 전체 게시물 보기`}
              onPress={() => {
                Keyboard.dismiss();
                setRepeatKey(null);
              }}
              hitSlop={spacing.sm}
              style={styles.repeatFilterClear}
            >
              <Text style={styles.repeatFilterClearText}>전체 보기</Text>
            </PressableScale>
          </View>
        ) : null}
        {showChips ? (
          <Animated.View entering={cardEntering} style={onMap ? styles.chipsOnMap : undefined}>
            {onMap ? (
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chipGroups}>
                {chips}
              </ScrollView>
            ) : (
              <View style={styles.chipGroups}>{chips}</View>
            )}
          </Animated.View>
        ) : null}
        {onMap || filtering ? null : (
          <PressableScale
            feedback="link"
            accessibilityRole="button"
            accessibilityHint="네이버 지도에 저장한 리스트를 내 장소로 옮겨요"
            onPress={openNaverImport}
            hitSlop={spacing.xs}
            style={styles.importLink}
          >
            <Text style={styles.importLinkText} lineBreakStrategyIOS="hangul-word">
              네이버 지도에서 가져오기
            </Text>
          </PressableScale>
        )}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle} accessibilityRole="header" accessibilityLiveRegion="polite">
            {activeRepeat ? `저장한 영상 ${hitCount}개` : filtering ? `찾은 장소 ${hitCount}곳` : `장소 ${placeCount}곳`}
          </Text>
          <Text style={styles.sectionMeta}>
            {(onMap ? unmappedLabel(hits.length, spots.length) : filtering ? (bare.length > 0 ? `장소 없는 게시물 ${bare.length}개` : null) : `게시물 ${posts?.length ?? 0}개`) ?? ''}
          </Text>
          {filtering ? (
            <PressableScale
              feedback="link"
              accessibilityRole="button"
              accessibilityLabel="검색어와 필터 모두 지우기"
              onPress={clearFilter}
              hitSlop={spacing.sm}
              style={styles.sectionAction}
            >
              <Text style={styles.repeatFilterClearText}>모두 지우기</Text>
            </PressableScale>
          ) : null}
        </View>
      </View>
    ) : null;

  // 카드가 들어갈 공간을 만들려고 칩 줄을 접는다
  const pick = (keys: string[]) => {
    setSelected(keys);
    if (keys.length > 0) setFiltersOpen(false);
  };

  if (onMap && filters) {
    const picked = hits.filter((h) => selected.includes(h.key));
    return (
      <View style={styles.flex}>
        <View style={styles.mapHeader}>
          {error ? <Message tone="error" title="저장한 장소를 불러오지 못했어요" body={error} /> : null}
          {search}
          {filters}
        </View>
        <SafeAreaView edges={{ bottom: true }} style={styles.flex}>
          <View style={styles.flex} onLayout={(e) => setMapHeight(e.nativeEvent.layout.height)}>
            {spots.length > 0 ? (
              <SavedMap spots={spots} selected={selected} onSelect={pick} coveredBottom={picked.length > 0 ? cardHeight : 0} />
            ) : (
              <View style={styles.padded}>
                <Message title={hits.length > 0 ? '지도 위치를 아는 곳이 없어요' : '조건에 맞는 장소가 없어요'} body={hits.length > 0 ? '목록에서 볼 수 있어요.' : '검색어나 칩을 바꿔 보세요.'}>
                  {hits.length > 0 ? (
                    <Button label="목록으로 보기" variant="secondary" onPress={() => setOnMap(false)} />
                  ) : (
                    <Button label="조건 지우기" variant="secondary" onPress={clearFilter} />
                  )}
                </Message>
              </View>
            )}
            {picked.length > 0 ? (
              <ScrollView
                key={selected.join()}
                onLayout={(e) => setCardHeight(e.nativeEvent.layout.height)}
                style={[styles.mapCards, { maxHeight: mapHeight * savedMap.cardMaxRatio }]}
                contentContainerStyle={styles.mapCardsContent}
              >
                {picked.map((hit) => (
                  <View key={hit.key}>{placeCard(hit)}</View>
                ))}
              </ScrollView>
            ) : null}
          </View>
        </SafeAreaView>
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      {search ? <View style={styles.searchBar}>{search}</View> : null}
      <Animated.FlatList
        ref={list}
        onScroll={(e) => {
          scrolled.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        style={styles.flex}
        // react-native-screens 는 화면을 처음 붙일 때 있던 ScrollView 에만 탭 바 여백을 적용하므로 로그인 확인 뒤에 나타나는 본문은 직접 적용한다
        contentInsetAdjustmentBehavior="automatic"
        // 삭제·필터로 카드가 빠지면 남은 카드가 스프링으로 자리를 메운다
        itemLayoutAnimation={cardLayout}
        contentContainerStyle={[styles.listContent, search && styles.underSearch]}
        data={rows}
        keyExtractor={(r) => r.key}
        extraData={[removingIds, expandedPosts, filter, activeRepeat, now, visitToggle.busy, visitToggle.fresh]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        renderItem={({ item: { post, hit } }) =>
          hit ? (
            placeCard(hit)
          ) : (
            <AnimatedCard removing={removingIds.has(post.id)} onRemoved={() => onCardRemoved(post.id)}>
              <PostCard
                post={post}
                collapse={{ expanded: expandedPosts.has(post.id), onToggle: () => toggleExpanded(post.id) }}
                badgesFor={badgesFor(post)}
                visit={visitToggle}
                drawerCount={searching ? 0 : drawer.countByPost.get(post.id)}
                onOpen={() => openPost(post)}
                onOpenPlace={(place) => openPlace(post, place)}
                onNote={(place) => openNote(post, place)}
                onAddPlace={() => openPost(post, { add: '1' })}
                onDelete={() => void onDelete(post)}
              />
            </AnimatedCard>
          )
        }
        ListHeaderComponent={
          error || filters || imported ? (
            <View style={styles.listHeader}>
              {imported ? <ImportedNotice notice={imported} onClose={() => setImported(null)} /> : null}
              {error ? <Message tone="error" title="저장한 장소를 불러오지 못했어요" body={error} /> : null}
              {filters}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          posts !== null && !filtering && drawer.items.length > 0 ? (
            <Message title="저장한 곳이 모두 서랍에 있어요" body="위의 서랍을 열어 다시 꺼내 보세요." />
          ) : posts !== null && posts.length > 0 ? (
            <Message title="조건에 맞는 장소가 없어요" body="검색어나 칩을 바꿔 보세요.">
              <Button label="조건 지우기" variant="secondary" onPress={clearFilter} />
            </Message>
          ) : posts !== null ? (
            <Message
              title="아직 저장한 게시물이 없어요"
              body="영상 앱에서 공유 → Life Curation을 선택하면 분석한 장소가 여기에 저장돼요."
            >
              <Button label="예시 영상으로 해 보기" onPress={() => router.push(sampleAnalyzePath() as never)} />
              <Button label="홈에서 링크 붙여넣기" variant="secondary" onPress={() => router.navigate('/')} />
              <Button label="네이버 지도에서 가져오기" variant="secondary" onPress={openNaverImport} />
            </Message>
          ) : error ? undefined : (
            <View style={styles.centerBlock}>
              <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />
            </View>
          )
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
      />
    </View>
  );
}

const NOOP = () => {};

/** 네이버 지도 리스트를 가져온 결과. 닫거나 다른 곳을 누를 때까지 맨 위에 남는다 */
function ImportedNotice({ notice, onClose }: { notice: ImportNotice; onClose: () => void }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <AnimatedCard>
      <View style={styles.importNotice}>
        <View style={styles.importNoticeText}>
          <Text style={styles.importNoticeTitle} lineBreakStrategyIOS="hangul-word">
            {importDoneTitle(notice.added, notice.again)}
          </Text>
          <Text style={styles.importNoticeBody} lineBreakStrategyIOS="hangul-word">
            {NAVER_LIST_PRIVATE_AGAIN}
          </Text>
        </View>
        <PressableScale
          feedback="link"
          accessibilityRole="button"
          accessibilityLabel="가져오기 안내 닫기"
          onPress={onClose}
          hitSlop={spacing.sm}
          style={styles.repeatFilterClear}
        >
          <Text style={styles.repeatFilterClearText}>닫기</Text>
        </PressableScale>
      </View>
    </AnimatedCard>
  );
}

/** 목록 한 줄: 게시물 카드 또는 조건에 맞는 장소 */
type Row = { key: string; post: SavedPost; hit?: undefined } | { key: string; post?: undefined; hit: PlaceHit };

/** 내 장소 장소 행의 다녀온 장소 배지 */
const VISITED_BADGE = { label: '다녀옴', a11yLabel: '다녀온 장소' } as const;

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    centerFill: { alignItems: 'center', justifyContent: 'center' },
    centerBlock: { alignItems: 'center', paddingVertical: spacing.xxl },
    searchBar: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.sm },
    listContent: { padding: spacing.xl, gap: spacing.lg },
    underSearch: { paddingTop: spacing.sm },
    mapHeader: { paddingHorizontal: spacing.xl, paddingTop: spacing.xl, paddingBottom: spacing.md, gap: spacing.md },
    chipsOnMap: { maxHeight: savedMap.chipsMaxHeight },
    mapCards: { position: 'absolute', left: 0, right: 0, bottom: 0 },
    mapCardsContent: { padding: spacing.md, gap: spacing.sm },
    listHeader: { gap: spacing.lg },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.xl,
      gap: spacing.lg,
    },
    title: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    filters: { gap: spacing.md },
    searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    filterButton: {
      minHeight: size.minTouch,
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
      borderRadius: radius.md,
      backgroundColor: c.surfaceMuted,
    },
    filterButtonActive: { backgroundColor: c.accentMuted },
    filterButtonText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    filterButtonTextActive: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    chipGroups: { gap: spacing.sm },
    sectionHeader: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, paddingTop: spacing.sm },
    sectionTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    sectionMeta: { flex: 1, fontSize: fontSize.caption, color: c.textTertiary },
    sectionAction: { paddingHorizontal: spacing.xs },
    repeatFilter: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      paddingVertical: spacing.sm,
      paddingLeft: spacing.md,
    },
    repeatFilterText: { flex: 1, fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    repeatFilterClear: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.md },
    repeatFilterClearText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    importLink: { alignSelf: 'flex-start', minHeight: size.minTouch, justifyContent: 'center' },
    importLinkText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    importNotice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: c.accentMuted,
      borderRadius: radius.md,
      paddingVertical: spacing.md,
      paddingLeft: spacing.lg,
    },
    importNoticeText: { flex: 1, gap: spacing.xs },
    importNoticeTitle: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.bold, color: c.accentOnMuted },
    importNoticeBody: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.accentOnMuted },
    searchInput: {
      flex: 1,
      minHeight: size.minTouch,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
    },
  });
