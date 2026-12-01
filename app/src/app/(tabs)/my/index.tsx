import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, Linking, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Caption } from '@/components/Caption';
import { CollectionRow } from '@/components/CollectionRow';
import { FilterChips } from '@/components/FilterChips';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { AnimatedCard, cardLayout } from '@/components/Motion';
import { PlaceCard } from '@/components/PlaceCard';
import { PlatformBadge } from '@/components/PlatformBadge';
import { Thumbnail } from '@/components/Thumbnail';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { signInWithKakao, useSession } from '@/lib/auth';
import {
  buildCollectionCards,
  refKey,
  repeatBadgeLabel,
  repeatCountByRef,
  repeatedPlaces,
  type CollectionCard,
} from '@/lib/collections';
import { formatSavedDate, selectPostsWithFallback, THUMBNAIL_BUCKET, toSavedPosts, type SavedPost } from '@/lib/myPosts';
import {
  categoryOptions,
  filterPosts,
  isFiltering,
  isVisited,
  regionOptions,
  visitOptions,
  type VisitStatus,
} from '@/lib/postFilter';
import { SUPABASE_URL, supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 내 장소 탭 (/my): 카카오 로그인 안내 / 저장한 게시물 목록·검색·필터·삭제.
 * 검색창 아래에 묶음 카드 줄(여러 번 본 곳·동네·카테고리·아직 안 간 곳·가 본 곳, lib/collections)을 두고, 누르면 해당 필터를 건다.
 * 칩 줄: 상태(아직 안 간 곳·가 본 곳) / 카테고리 / 지역. 다녀온 장소는 카드에 "다녀옴" 배지를 단다.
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
    <View style={[styles.flex, styles.padded]}>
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
    </View>
  );
}

function SavedList({ userId }: { userId: string }) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [posts, setPosts] = useState<SavedPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [region, setRegion] = useState<string | null>(null);
  const [visit, setVisit] = useState<VisitStatus | null>(null);
  // "여러 번 본 곳" 묶음 필터 (RepeatedPlace.key)
  const [repeatKey, setRepeatKey] = useState<string | null>(null);
  // 지우는 중인 게시물: 화면(날아가는 카드)용 상태와 중복 삭제 방지용 ref
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(() => new Set());
  const deletingRef = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!supabase) return;
    const client = supabase;
    // 장소 편집 마이그레이션 전 서버면 origin·updated_at 없이 다시 조회 (myPosts.selectPostsWithFallback)
    const { data, error: e } = await selectPostsWithFallback((select) =>
      client
        .from('posts')
        .select(select)
        .order('created_at', { ascending: false })
        .order('position', { referencedTable: 'places', ascending: true }),
    );
    if (e) {
      console.log(`[my] load error=${e.message}`);
      setError(e.message);
      return;
    }
    setError(null);
    // 지우는 중인 게시물은 서버에 아직 있어도 다시 보여 주지 않는다
    setPosts(toSavedPosts(data, SUPABASE_URL).filter((p) => !deletingRef.current.has(p.id)));
  }, []);

  useEffect(() => {
    setPosts(null);
  }, [userId]);

  // 처음 열 때와 게시물 화면에서 돌아올 때마다 다시 읽는다 (장소 수정·삭제 반영)
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load, userId]),
  );

  const categories = useMemo(() => categoryOptions(posts ?? []), [posts]);
  const regions = useMemo(() => regionOptions(posts ?? []), [posts]);
  const visits = useMemo(() => visitOptions(posts ?? []), [posts]);
  // 장소가 모두 사라지면 상태 칩도 없으니 전체로 되돌린다
  const activeVisit = visit !== null && visits.length > 0 ? visit : null;
  // 고른 칩이 목록에서 사라지면(장소 삭제 등) 전체로 되돌린다
  const activeCategory = category !== null && categories.some((o) => o.label === category) ? category : null;
  const activeRegion = region !== null && regions.some((o) => o.label === region) ? region : null;
  const repeats = useMemo(() => repeatedPlaces(posts ?? []), [posts]);
  const repeatCounts = useMemo(() => repeatCountByRef(repeats), [repeats]);
  const collectionCards = useMemo(() => buildCollectionCards(posts ?? []), [posts]);
  // 고른 묶음이 사라지면(게시물 삭제 등) 필터를 푼다
  const activeRepeat = repeatKey !== null ? (repeats.find((r) => r.key === repeatKey) ?? null) : null;
  const filter = { query, category: activeCategory, region: activeRegion, visit: activeVisit };
  const visible = useMemo(() => {
    if (!posts) return [];
    const filtered = filterPosts(posts, { query, category: activeCategory, region: activeRegion, visit: activeVisit });
    if (!activeRepeat) return filtered;
    const ids = new Set(activeRepeat.postIds);
    return filtered.filter((p) => ids.has(p.id));
  }, [posts, query, activeCategory, activeRegion, activeVisit, activeRepeat]);
  const filtering = isFiltering(filter) || activeRepeat !== null;
  const clearFilter = () => {
    setQuery('');
    setCategory(null);
    setRegion(null);
    setVisit(null);
    setRepeatKey(null);
  };
  const onSelectCollection = (card: CollectionCard) => {
    if (card.kind === 'repeat') setRepeatKey(card.repeatKey);
    else if (card.kind === 'region') setRegion(card.region);
    else if (card.kind === 'visit') setVisit(card.status);
    else setCategory(card.category);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const onDelete = (post: SavedPost) => {
    Alert.alert('게시물을 삭제할까요?', '이 게시물에서 찾은 장소도 함께 삭제돼요.', [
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
      Alert.alert('삭제하지 못했어요', '잠시 뒤 다시 시도해 주세요.');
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

  const openPost = (post: SavedPost, add = false) => {
    router.push({ pathname: '/post/[id]', params: add ? { id: post.id, add: '1' } : { id: post.id } });
  };

  const filters =
    posts && posts.length > 0 ? (
      <View style={styles.filters}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="장소 이름·주소·캡션 검색"
          placeholderTextColor={colors.textTertiary}
          selectionColor={colors.accent}
          keyboardAppearance={scheme}
          autoCorrect={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
          accessibilityLabel="저장한 장소 검색, 장소 이름·주소·캡션"
          style={styles.searchInput}
        />
        {/* 검색·필터 중에는 숨긴다 (묶음은 처음 열었을 때 한눈에 보는 용도) */}
        {filtering ? null : <CollectionRow cards={collectionCards} onSelect={onSelectCollection} />}
        {activeRepeat ? (
          <View style={styles.repeatFilter}>
            <Text style={styles.repeatFilterText} numberOfLines={2}>
              {activeRepeat.name} · {repeatBadgeLabel(activeRepeat.count)}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${activeRepeat.name} 묶음 보기 해제, 전체 게시물 보기`}
              onPress={() => setRepeatKey(null)}
              hitSlop={spacing.sm}
              style={({ pressed }) => [styles.repeatFilterClear, pressed && styles.pressed]}
            >
              <Text style={styles.repeatFilterClearText}>전체 보기</Text>
            </Pressable>
          </View>
        ) : null}
        <FilterChips
          title="방문"
          options={visits}
          selected={visits.find((o) => o.value === activeVisit)?.label ?? null}
          onSelect={(label) => setVisit(visits.find((o) => o.label === label)?.value ?? null)}
        />
        <FilterChips title="카테고리" options={categories} selected={activeCategory} onSelect={setCategory} />
        <FilterChips title="지역" options={regions} selected={activeRegion} onSelect={setRegion} />
        {filtering ? (
          <Text style={styles.metaLabel} accessibilityLiveRegion="polite">
            게시물 {visible.length}개
          </Text>
        ) : null}
      </View>
    ) : null;

  return (
    <Animated.FlatList
      style={styles.flex}
      // 삭제·필터로 카드가 빠지면 남은 카드가 스프링으로 자리를 메운다
      itemLayoutAnimation={cardLayout}
      contentContainerStyle={styles.listContent}
      data={visible}
      keyExtractor={(p) => p.id}
      extraData={removingIds}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      renderItem={({ item }) => (
        <AnimatedCard removing={removingIds.has(item.id)} onRemoved={() => onCardRemoved(item.id)}>
          <PostCard post={item} repeatCounts={repeatCounts} onOpen={() => openPost(item)} onAddPlace={() => openPost(item, true)} onDelete={() => onDelete(item)} />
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
        posts !== null && posts.length > 0 ? (
          <Message title="조건에 맞는 게시물이 없어요" body="검색어나 칩을 바꿔 보세요.">
            <Button label="조건 지우기" variant="secondary" onPress={clearFilter} />
          </Message>
        ) : posts !== null ? (
          <Message
            title="아직 저장한 게시물이 없어요"
            body="영상 앱에서 공유 → Life Curation을 선택하면 분석한 장소가 여기에 저장돼요."
          />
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

/** 내 장소 카드의 다녀온 장소 배지 */
const VISITED_BADGE = { label: '다녀옴', a11yLabel: '다녀온 장소' } as const;

function PostCard({
  post,
  repeatCounts,
  onOpen,
  onAddPlace,
  onDelete,
}: {
  post: SavedPost;
  /** refKey(postId, index) → 이 장소를 본 게시물 수 (2 이상만) */
  repeatCounts: Map<string, number>;
  onOpen: () => void;
  onAddPlace: () => void;
  onDelete: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const platformLabel = PLATFORM_LABEL[post.platform] ?? post.platform;
  const date = formatSavedDate(post.createdAt);
  const numbered = post.places.length > 1;

  const openSource = () => {
    if (!post.sourceUrl) return;
    Linking.openURL(post.sourceUrl).catch((e) => console.log(`[my] source open failed: ${String(e)}`));
  };

  return (
    <View style={styles.card}>
      {/* 요약 줄을 누르면 게시물 화면. 카드 전체를 누를 수 있게 하면 안의 지도·삭제 버튼이 화면 낭독기에서 묶여 버린다 */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${platformLabel} 게시물, ${post.places.length > 0 ? `장소 ${post.places.length}곳` : '찾은 장소 없음'}${date ? `, ${date} 저장` : ''}`}
        accessibilityHint="게시물을 열어 장소를 수정하거나 추가해요"
        onPress={onOpen}
        style={({ pressed }) => [styles.sourceRow, pressed && styles.pressed]}
      >
        <Thumbnail uri={post.thumbnailUrl} label={`${platformLabel} 게시물 썸네일`} />
        <View style={styles.sourceInfo}>
          <PlatformBadge platform={post.platform} />
          <Text style={styles.summaryText}>
            {post.places.length > 0 ? `장소 ${post.places.length}곳` : '찾은 장소 없음'}
          </Text>
          {date ? <Text style={styles.metaLabel}>{date} 저장</Text> : null}
        </View>
        <Text style={styles.chevron}>장소 편집</Text>
      </Pressable>

      <Caption text={post.caption} />

      {post.places.length === 0 ? (
        <View style={styles.emptyPlaces}>
          <Text style={styles.muted}>이 게시물에서 장소를 찾지 못했어요. 가게 이름으로 검색해서 직접 추가해 보세요.</Text>
          <Button label="장소 추가" onPress={onAddPlace} accessibilityLabel={`${platformLabel} 게시물에 장소 추가`} />
        </View>
      ) : null}

      {post.places.map((p, i) => {
        const seen = repeatCounts.get(refKey(post.id, i));
        return (
          <PlaceCard
            key={p.id ?? `${i}-${p.place_name}`}
            place={p}
            index={numbered ? i + 1 : null}
            variant="inline"
            badge={[
              isVisited(p) ? { label: VISITED_BADGE.label, tone: 'accent' as const, a11yLabel: VISITED_BADGE.a11yLabel } : null,
              seen ? repeatBadgeLabel(seen) : null,
            ]}
          />
        );
      })}

      <View style={styles.postActions}>
        {post.sourceUrl ? (
          <View style={styles.flex1}>
            <Button
              label="원본 영상 열기"
              variant="secondary"
              onPress={openSource}
              accessibilityLabel={`${platformLabel} 원본 영상 열기`}
            />
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${platformLabel} 게시물 삭제`}
          onPress={onDelete}
          hitSlop={spacing.sm}
          style={styles.deleteButton}
        >
          <Text style={styles.deleteText}>삭제</Text>
        </Pressable>
      </View>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    flex1: { flex: 1 },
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
    metaLabel: { fontSize: fontSize.caption, color: c.textTertiary },
    sourceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    pressed: { opacity: 0.6 },
    chevron: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentText },
    emptyPlaces: { gap: spacing.md, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.lg },
    filters: { gap: spacing.md },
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
      minHeight: size.minTouch,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
    },
    sourceInfo: { flex: 1, gap: spacing.sm },
    summaryText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    postActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    deleteButton: { paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
    deleteText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
  });
