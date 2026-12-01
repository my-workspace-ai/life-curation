import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, Alert, FlatList, Linking, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Caption } from '@/components/Caption';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { PlaceCard } from '@/components/PlaceCard';
import { PlatformBadge } from '@/components/PlatformBadge';
import { Thumbnail } from '@/components/Thumbnail';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { useIsSuperAdmin } from '@/lib/admin';
import { displayNameOf, signInWithKakao, signOut, useSession } from '@/lib/auth';
import { formatSavedDate, POSTS_SELECT, THUMBNAIL_BUCKET, toSavedPosts, type SavedPost } from '@/lib/myPosts';
import { SUPABASE_URL, supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * My Page ("내 장소"): 카카오 로그인 / 저장한 게시물 목록·삭제 / 로그아웃.
 * posts·places 는 supabase-js 로 직접 읽고 지운다 (RLS: 본인 행만). 계정 삭제는 추후.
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
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [posts, setPosts] = useState<SavedPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    const { data, error: e } = await supabase
      .from('posts')
      .select(POSTS_SELECT)
      .order('created_at', { ascending: false })
      .order('position', { referencedTable: 'places', ascending: true });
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
    load();
  }, [load, userId]);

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
          const { error: e } = await supabase.from('posts').delete().eq('id', post.id);
          if (e) {
            console.log(`[my] delete error=${e.message}`);
            Alert.alert('삭제하지 못했어요', e.message);
            return;
          }
          if (post.thumbnailPath) {
            // 파일 삭제 실패는 목록에 영향 없음 (고아 파일은 로그만)
            const { error: se } = await supabase.storage.from(THUMBNAIL_BUCKET).remove([post.thumbnailPath]);
            if (se) console.log(`[my] thumbnail remove error=${se.message}`);
          }
          setPosts((prev) => (prev ? prev.filter((p) => p.id !== post.id) : prev));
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
    <FlatList
      style={styles.flex}
      contentContainerStyle={styles.listContent}
      data={posts ?? []}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => <PostCard post={item} onDelete={() => onDelete(item)} />}
      ListHeaderComponent={
        <View style={styles.listHeader}>
          {header}
          {error ? <Message tone="error" title="저장한 장소를 불러오지 못했어요" body={error} /> : null}
        </View>
      }
      ListEmptyComponent={
        posts !== null ? (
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

function PostCard({ post, onDelete }: { post: SavedPost; onDelete: () => void }) {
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
      <View style={styles.sourceRow}>
        <Thumbnail uri={post.thumbnailUrl} label={`${platformLabel} 게시물 썸네일`} />
        <View style={styles.sourceInfo}>
          <PlatformBadge platform={post.platform} />
          <Text style={styles.summaryText}>
            {post.places.length > 0 ? `장소 ${post.places.length}곳` : '찾은 장소 없음'}
          </Text>
          {date ? <Text style={styles.metaLabel}>{date} 저장</Text> : null}
        </View>
      </View>

      <Caption text={post.caption} />

      {post.places.map((p, i) => (
        <PlaceCard key={`${i}-${p.place_name}`} place={p} index={numbered ? i + 1 : null} variant="inline" />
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
    sourceInfo: { flex: 1, gap: spacing.sm },
    summaryText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    postActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    deleteButton: { paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
    deleteText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
  });
