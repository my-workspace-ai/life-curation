import { useCallback, useEffect, useMemo, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, Linking, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Caption } from '@/components/Caption';
import { FilterChips } from '@/components/FilterChips';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { AnimatedCard, cardLayout } from '@/components/Motion';
import { PlaceCard } from '@/components/PlaceCard';
import { PlatformBadge } from '@/components/PlatformBadge';
import { Thumbnail } from '@/components/Thumbnail';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { useIsSuperAdmin } from '@/lib/admin';
import { displayNameOf, signInWithKakao, signOut, useSession } from '@/lib/auth';
import { formatSavedDate, selectPostsWithFallback, THUMBNAIL_BUCKET, toSavedPosts, type SavedPost } from '@/lib/myPosts';
import { categoryOptions, filterPosts, isFiltering, regionOptions } from '@/lib/postFilter';
import { SUPABASE_URL, supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * My Page ("내 장소"): 카카오 로그인 / 저장한 게시물 목록·검색·필터·삭제 / 로그아웃.
 * posts·places 는 supabase-js 로 직접 읽고 지운다 (RLS: 본인 행만). 계정 삭제는 추후.
 * 게시물을 누르면 /post/[id] (장소 수정·삭제·추가). 돌아오면 다시 읽어 최신으로 보여 준다.
 */
export default function MyPage() {
  const session = useSession();
  // 최고 관리자에게만 "관리자" 링크를 보인다 (데이터 권한은 DB 함수가 따로 검사)
  const isAdmin = useIsSuperAdmin(session);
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
  return session ? <SavedList userLabel={displayNameOf(session)} userId={session.user.id} isAdmin={isAdmin === true} /> : <LoginPanel />;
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

function SavedList({ userLabel, userId, isAdmin }: { userLabel: string; userId: string; isAdmin: boolean }) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [posts, setPosts] = useState<SavedPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [region, setRegion] = useState<string | null>(null);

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
    setPosts(toSavedPosts(data, SUPABASE_URL));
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
  // 고른 칩이 목록에서 사라지면(장소 삭제 등) 전체로 되돌린다
  const activeCategory = category !== null && categories.some((o) => o.label === category) ? category : null;
  const activeRegion = region !== null && regions.some((o) => o.label === region) ? region : null;
  const filter = { query, category: activeCategory, region: activeRegion };
  const visible = useMemo(
    () => (posts ? filterPosts(posts, { query, category: activeCategory, region: activeRegion }) : []),
    [posts, query, activeCategory, activeRegion],
  );
  const filtering = isFiltering(filter);
  const clearFilter = () => {
    setQuery('');
    setCategory(null);
    setRegion(null);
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
        onPress: async () => {
          if (!supabase) return;
          // 목록에서 먼저 빼서 카드가 바로 사라지게 한다. 실패하면 서버 상태로 되돌린다
          setPosts((prev) => (prev ? prev.filter((p) => p.id !== post.id) : prev));
          const { error: e } = await supabase.from('posts').delete().eq('id', post.id);
          if (e) {
            console.log(`[my] delete error=${e.message}`);
            Alert.alert('삭제하지 못했어요', e.message);
            await load();
            return;
          }
          if (post.thumbnailPath) {
            // 파일 삭제 실패는 목록에 영향 없음 (고아 파일은 로그만)
            const { error: se } = await supabase.storage.from(THUMBNAIL_BUCKET).remove([post.thumbnailPath]);
            if (se) console.log(`[my] thumbnail remove error=${se.message}`);
          }
        },
      },
    ]);
  };

  const onSignOut = () => {
    Alert.alert('로그아웃할까요?', '저장한 장소는 다시 로그인하면 볼 수 있어요.', [
      { text: '취소', style: 'cancel' },
      { text: '로그아웃', style: 'destructive', onPress: () => void signOut() },
    ]);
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
        <FilterChips title="카테고리" options={categories} selected={activeCategory} onSelect={setCategory} />
        <FilterChips title="지역" options={regions} selected={activeRegion} onSelect={setRegion} />
        {filtering ? (
          <Text style={styles.metaLabel} accessibilityLiveRegion="polite">
            게시물 {visible.length}개
          </Text>
        ) : null}
      </View>
    ) : null;

  const header = (
    <View style={styles.headerRow}>
      <View style={styles.flexShrink}>
        <Text style={styles.metaLabel}>카카오 계정</Text>
        <Text style={styles.userName} numberOfLines={1}>
          {userLabel}
        </Text>
      </View>
      <View style={styles.headerLinks}>
        {isAdmin ? (
          <Pressable accessibilityRole="button" accessibilityLabel="관리자 화면" onPress={() => router.push('/admin')} hitSlop={spacing.sm} style={styles.linkButton}>
            <Text style={styles.link}>관리자</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel="로그아웃" onPress={onSignOut} hitSlop={spacing.sm} style={styles.linkButton}>
          <Text style={styles.link}>로그아웃</Text>
        </Pressable>
      </View>
    </View>
  );

  return (
    <Animated.FlatList
      style={styles.flex}
      // 삭제·필터로 카드가 빠지면 남은 카드가 스프링으로 자리를 메운다
      itemLayoutAnimation={cardLayout}
      contentContainerStyle={styles.listContent}
      data={visible}
      keyExtractor={(p) => p.id}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      renderItem={({ item }) => (
        <AnimatedCard>
          <PostCard post={item} onOpen={() => openPost(item)} onAddPlace={() => openPost(item, true)} onDelete={() => onDelete(item)} />
        </AnimatedCard>
      )}
      ListHeaderComponent={
        <View style={styles.listHeader}>
          {header}
          {error ? <Message tone="error" title="저장한 장소를 불러오지 못했어요" body={error} /> : null}
          {filters}
        </View>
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

function PostCard({
  post,
  onOpen,
  onAddPlace,
  onDelete,
}: {
  post: SavedPost;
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

      {post.places.map((p, i) => (
        <PlaceCard key={p.id ?? `${i}-${p.place_name}`} place={p} index={numbered ? i + 1 : null} variant="inline" />
      ))}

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
    flexShrink: { flexShrink: 1, gap: spacing.xs },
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
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.lg,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    metaLabel: { fontSize: fontSize.caption, color: c.textTertiary },
    userName: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    headerLinks: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
    linkButton: { paddingVertical: spacing.xs },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.accentText },
    sourceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    pressed: { opacity: 0.6 },
    chevron: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentText },
    emptyPlaces: { gap: spacing.md, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.lg },
    filters: { gap: spacing.md },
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
