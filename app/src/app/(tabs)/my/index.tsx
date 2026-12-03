import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';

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
import { drawerIntro, droppedSince, splitDrawer, todayDate } from '@/lib/drawer';
import { loadSavedPosts } from '@/lib/drawerClient';
import { syncDrawerNudges } from '@/lib/drawerNudgeSync';
import { dismissIntro, readIntroDismissed, readLastSeen, writeLastSeen } from '@/lib/drawerStorage';
import { fadeBadgeLabel } from '@/lib/fading';
import { alertFailure } from '@/lib/haptics';
import { THUMBNAIL_BUCKET, type SavedPost } from '@/lib/myPosts';
import {
  categoryOptions,
  filterPosts,
  isFiltering,
  isVisited,
  matchedPlaceIndices,
  regionOptions,
  timingOptions,
  visitOptions,
  type TimingStatus,
  type VisitStatus,
} from '@/lib/postFilter';
import { syncShareReminders } from '@/lib/shareReminderSync';
import { sampleAnalyzePath } from '@/lib/onboarding';
import { supabase } from '@/lib/supabase';
import { loadErrorText } from '@/lib/loadError';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 내 장소 탭 (/my): 카카오 로그인 안내 / 저장한 게시물 목록·검색·필터·삭제.
 * 위에서부터: 검색창 + "필터" 버튼 → 묶음 카드 줄(여러 번 본 곳·동네·카테고리·아직 안 간 곳·가 본 곳, lib/collections) → 게시물 수 머리글.
 * 칩 줄(상태·카테고리·지역)은 "필터" 버튼으로 펼칠 때만 보여 첫 화면의 밀도를 낮춘다. 묶음 카드를 누르면 해당 칩을 걸고 칩 줄을 펼친다.
 * 게시물 카드(PostCard)는 장소가 많으면 앞 2곳만 보이고 "외 N곳 더 보기"로 펼친다. 검색·필터에 걸린 장소는 접혀 있어도 보인다.
 * 다녀온 장소는 장소 행에 "다녀옴" 배지를 단다. 안 간 장소는 저장 후 경과일에 따라 책갈피·강조 띠가 옅어지고(lib/fading.ts),
 * 서랍으로 내려가기 7일 전부터 "N일 뒤 서랍" 배지를 단다. 마감일이 있으면 마감 배지를 단다.
 * 서랍으로 내려간 장소는 목록·묶음·칩에서 빠지고 서랍 줄(DrawerEntry → /drawer)에 모인다. 검색할 때는 함께 찾는다 (lib/drawer.ts).
 * 묶음·칩 맨 앞에 시기(곧 끝나요·곧 잊힐 곳)를 둔다.
 * 목록을 읽을 때마다 공유 완료 알림에 붙일 리마인드 후보를 공유 키체인에 다시 써 둔다 (lib/shareReminderSync.ts, 5분 간격).
 * 계정(이름·로그아웃)과 관리자 링크는 설정 탭(/settings)에 있다.
 * posts·places 는 supabase-js 로 직접 읽고 지운다 (RLS: 본인 행만). 계정 삭제는 추후.
 * 게시물을 누르면 /post/[id] (장소 수정·삭제·추가). 돌아오면 다시 읽어 최신으로 보여 준다.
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
  const deletingRef = useRef<Set<string>>(new Set());
  // "외 N곳 더 보기"를 펼친 게시물 (이 탭을 보는 동안만 기억한다. 앱을 다시 열면 모두 접힌 상태)
  const [expandedPosts, setExpandedPosts] = useState<ReadonlySet<string>>(() => new Set());
  // 칩 필터 줄(방문·카테고리·지역)을 펼쳤는지. 접어도 고른 칩은 "필터 N" 버튼에 수로 남는다
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [introDismissed, setIntroDismissed] = useState(true);
  // 지난번에 본 뒤 서랍으로 내려간 곳 수 (이 화면을 보는 동안 유지)
  const [dropped, setDropped] = useState(0);

  /** 늦게 온 앞 목록이 새 목록을 덮어쓰지 않게 하는 요청 번호 */
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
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
    // 지우는 중인 게시물은 서버에 아직 있어도 다시 보여 주지 않는다
    setPosts(r.posts.filter((p) => !deletingRef.current.has(p.id)));
    // 다음 공유 완료 알림에 붙일 잊은 곳 후보 (iOS, 실패해도 목록과 무관)
    void syncShareReminders();
  }, [userId]);

  useEffect(() => {
    setPosts(null);
  }, [userId]);

  // 처음 열 때, 게시물 화면에서 돌아올 때, 앱이 앞으로 돌아올 때 다시 읽는다 (장소 수정·삭제, 앱 밖에서 저장한 게시물). 검색어와 필터는 그대로 둔다
  useForegroundFocus(load, NOOP);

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
  const visible = useMemo(() => {
    if (!posts) return [];
    const filtered = filterPosts(posts, {
      query,
      category: activeCategory,
      region: activeRegion,
      visit: activeVisit,
      timing: activeTiming,
      now,
    });
    if (!activeRepeat) return filtered;
    const ids = new Set(activeRepeat.postIds);
    return filtered.filter((p) => ids.has(p.id));
  }, [posts, query, activeCategory, activeRegion, activeVisit, activeTiming, now, activeRepeat]);
  const filtering = isFiltering(filter) || activeRepeat !== null;
  const chipCount = [activeTiming, activeVisit, activeCategory, activeRegion].filter((v) => v !== null).length;
  const showChips = filtersOpen;
  const placeCount = useMemo(() => visible.reduce((n, p) => n + p.places.length, 0), [visible]);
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
  // 여러 번 본 곳 묶음은 그 장소가 접혀도 보이게 한다
  const matchedIn = (post: SavedPost): number[] => {
    const hits = matchedPlaceIndices(post, filter);
    if (!activeRepeat) return hits;
    const refs = activeRepeat.refs.filter((r) => r.postId === post.id).map((r) => r.index);
    return [...new Set([...hits, ...refs])];
  };
  const clearFilter = () => {
    setQuery('');
    setCategory(null);
    setRegion(null);
    setVisit(null);
    setTiming(null);
    setRepeatKey(null);
  };
  const onSelectCollection = (card: CollectionCard) => {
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

  const onDelete = (post: SavedPost) => {
    const inDrawer = drawer.countByPost.get(post.id) ?? 0;
    const body = inDrawer > 0 ? `이 게시물에서 찾은 장소와 서랍에 있는 ${inDrawer}곳도 함께 삭제돼요.` : '이 게시물에서 찾은 장소도 함께 삭제돼요.';
    Alert.alert('게시물을 삭제할까요?', body, [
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

  const openPost = (post: SavedPost, add = false) => {
    router.push({ pathname: '/post/[id]', params: add ? { id: post.id, add: '1' } : { id: post.id } });
  };

  const filters =
    allPosts && allPosts.length > 0 ? (
      <View style={styles.filters}>
        <View style={styles.searchRow}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="장소 이름·주소·캡션 검색"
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
          {timings.length + visits.length + categories.length + regions.length > 0 ? (
            <PressableScale
              feedback="chip"
              haptic={null}
              accessibilityRole="button"
              accessibilityState={{ expanded: showChips }}
              accessibilityLabel={chipCount > 0 ? `필터, ${chipCount}개 적용 중` : '필터'}
              accessibilityHint={showChips ? '시기·방문·카테고리·지역 칩을 접어요' : '시기·방문·카테고리·지역 칩을 펼쳐요'}
              onPress={() => setFiltersOpen((v) => !v)}
              style={[styles.filterButton, chipCount > 0 && styles.filterButtonActive]}
            >
              <Text style={chipCount > 0 ? styles.filterButtonTextActive : styles.filterButtonText}>
                {chipCount > 0 ? `필터 ${chipCount}` : '필터'}
              </Text>
            </PressableScale>
          ) : null}
        </View>
        {/* 검색·필터 중에는 숨긴다 (묶음은 처음 열었을 때 한눈에 보는 용도) */}
        {filtering || introDismissed || intro === null ? null : (
          <DrawerIntroCard
            date={intro.date}
            dropped={intro.dropped}
            onClose={() => {
              setIntroDismissed(true);
              void dismissIntro(userId);
            }}
          />
        )}
        {filtering ? null : <CollectionRow cards={collectionCards} onSelect={onSelectCollection} />}
        {filtering || drawer.items.length === 0 ? null : (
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
              onPress={() => setRepeatKey(null)}
              hitSlop={spacing.sm}
              style={styles.repeatFilterClear}
            >
              <Text style={styles.repeatFilterClearText}>전체 보기</Text>
            </PressableScale>
          </View>
        ) : null}
        {showChips ? (
          <Animated.View entering={cardEntering} style={styles.chipGroups}>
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
          </Animated.View>
        ) : null}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle} accessibilityRole="header" accessibilityLiveRegion="polite">
            {filtering ? '찾은 게시물' : '저장한 게시물'} {visible.length}
          </Text>
          <Text style={styles.sectionMeta}>장소 {placeCount}곳</Text>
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

  return (
    <Animated.FlatList
      style={styles.flex}
      // react-native-screens 는 화면을 처음 붙일 때 있던 ScrollView 에만 탭 바 여백을 켠다. 로그인 확인 뒤에 나타나는 본문은 직접 켠다
      contentInsetAdjustmentBehavior="automatic"
      // 삭제·필터로 카드가 빠지면 남은 카드가 스프링으로 자리를 메운다
      itemLayoutAnimation={cardLayout}
      contentContainerStyle={styles.listContent}
      data={visible}
      keyExtractor={(p) => p.id}
      extraData={[removingIds, expandedPosts, filter, activeRepeat, now]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      renderItem={({ item }) => (
        <AnimatedCard removing={removingIds.has(item.id)} onRemoved={() => onCardRemoved(item.id)}>
          <PostCard
            post={item}
            collapse={{ expanded: expandedPosts.has(item.id), onToggle: () => toggleExpanded(item.id), matched: matchedIn(item) }}
            badgesFor={badgesFor(item)}
            drawerCount={searching ? 0 : drawer.countByPost.get(item.id)}
            onOpen={() => openPost(item)}
            onAddPlace={() => openPost(item, true)}
            onDelete={() => onDelete(item)}
          />
        </AnimatedCard>
      )}
      ListHeaderComponent={
        error || filters ? (
          <View style={styles.listHeader}>
            {error ? <Message tone="error" title="저장한 장소를 불러오지 못했어요" body={error} /> : null}
            {filters}
          </View>
        ) : undefined
      }
      ListEmptyComponent={
        posts !== null && !filtering && drawer.items.length > 0 ? (
          <Message title="저장한 곳이 모두 서랍에 있어요" body="위의 서랍을 열어 다시 꺼내 보세요." />
        ) : posts !== null && posts.length > 0 ? (
          <Message title="조건에 맞는 게시물이 없어요" body="검색어나 칩을 바꿔 보세요.">
            <Button label="조건 지우기" variant="secondary" onPress={clearFilter} />
          </Message>
        ) : posts !== null ? (
          <Message
            title="아직 저장한 게시물이 없어요"
            body="영상 앱에서 공유 → Life Curation을 선택하면 분석한 장소가 여기에 저장돼요."
          >
            <Button label="예시 영상으로 해 보기" onPress={() => router.push(sampleAnalyzePath() as never)} />
            <Button label="홈에서 링크 붙여넣기" variant="secondary" onPress={() => router.navigate('/')} />
          </Message>
        ) : error ? undefined : (
          <View style={styles.centerBlock}>
            <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />
          </View>
        )
      }
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
    />
  );
}

const NOOP = () => {};

/** 내 장소 장소 행의 다녀온 장소 배지 */
const VISITED_BADGE = { label: '다녀옴', a11yLabel: '다녀온 장소' } as const;

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    centerFill: { alignItems: 'center', justifyContent: 'center' },
    centerBlock: { alignItems: 'center', paddingVertical: spacing.xxl },
    listContent: { padding: spacing.xl, gap: spacing.lg },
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
