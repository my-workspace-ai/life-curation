import { useCallback, useEffect, useState } from 'react';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LayoutAnimationConfig } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Message } from '@/components/Message';
import { AnimatedCard, AnimatedLayout, HighlightFrame } from '@/components/Motion';
import { PlaceCard } from '@/components/PlaceCard';
import { PlaceEditorSheet, type SubmitError } from '@/components/PlaceEditorSheet';
import { PlatformBadge } from '@/components/PlatformBadge';
import { Thumbnail } from '@/components/Thumbnail';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { authDeps, useSession } from '@/lib/auth';
import { formatSavedDate, selectPostsWithFallback, toSavedPosts, type SavedPlace, type SavedPost } from '@/lib/myPosts';
import { describePlacesFailure, LIMITS, placesClient, withPlacesAuth, type PlaceInput, type PlacesFailure } from '@/lib/placesClient';
import { SUPABASE_URL, supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 요약 카드에 보여 줄 캡션 앞부분 */
const CAPTION_PREVIEW_LINES = 3;

type Editor = { mode: 'add' } | { mode: 'edit'; place: SavedPlace };

/**
 * 게시물 상세 (My Page 에서 진입): 요약 + 장소 목록(수정·삭제) + 장소 추가.
 * 조회·삭제는 supabase-js 직접(RLS), 추가·수정·검색은 places 함수 (docs/api-contract.md).
 * 쿼리 `add=1` 이면 열자마자 추가 시트를 연다 (My Page 의 "장소 추가" 안내에서 진입).
 */
export default function PostScreen() {
  const params = useLocalSearchParams<{ id: string; add?: string }>();
  const postId = typeof params.id === 'string' ? params.id : '';
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [post, setPost] = useState<SavedPost | null | undefined>(undefined); // undefined = 읽는 중, null = 없음
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [autoAddDone, setAutoAddDone] = useState(params.add !== '1');
  // 방금 수정한 장소: 카드 테두리를 잠깐 강조한다 (key 가 바뀔 때마다 다시 강조)
  const [highlight, setHighlight] = useState<{ id: string; key: number } | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !postId) return;
    const client = supabase;
    const { data, error: e } = await selectPostsWithFallback((select) =>
      client.from('posts').select(select).eq('id', postId).order('position', { referencedTable: 'places', ascending: true }),
    );
    if (e) {
      console.log(`[post] load error=${e.message}`);
      setError(e.message);
      return;
    }
    setError(null);
    setPost(toSavedPosts(data, SUPABASE_URL)[0] ?? null);
  }, [postId]);

  // 처음 열 때와 다른 화면에서 돌아올 때마다 최신으로
  useFocusEffect(
    useCallback(() => {
      if (session) void load();
    }, [load, session]),
  );

  const openEditor = (e: Editor) => {
    setEditorKey((k) => k + 1);
    setEditor(e);
  };

  useEffect(() => {
    if (!autoAddDone && post) {
      setAutoAddDone(true);
      if (post.places.length < LIMITS.placesPerPost) openEditor({ mode: 'add' });
    }
  }, [autoAddDone, post]);

  if (!supabase) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Message tone="error" title="앱 설정(Supabase 주소·키)이 비어 있어요" />
      </View>
    );
  }
  if (session === undefined || (session && post === undefined && !error)) {
    return (
      <View style={[styles.flex, styles.centerFill]}>
        <Stack.Screen options={{ title: '게시물' }} />
        <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />
      </View>
    );
  }
  if (!session) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Stack.Screen options={{ title: '게시물' }} />
        <Message title="로그인이 필요해요" body="내 장소 화면에서 카카오로 로그인해 주세요." />
      </View>
    );
  }
  if (!post) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Stack.Screen options={{ title: '게시물' }} />
        {error ? (
          <Message tone="error" title="게시물을 불러오지 못했어요" body={error}>
            <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
          </Message>
        ) : (
          <Message title="게시물을 찾을 수 없어요" body="이미 삭제됐을 수 있어요." />
        )}
      </View>
    );
  }

  const platformLabel = PLATFORM_LABEL[post.platform] ?? post.platform;
  const date = formatSavedDate(post.createdAt);
  const full = post.places.length >= LIMITS.placesPerPost;

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const toSubmitError = (f: PlacesFailure): SubmitError => {
    const d = describePlacesFailure(f);
    return { title: d.title, message: d.message };
  };

  const onSubmit = async (input: PlaceInput): Promise<SubmitError> => {
    if (!editor) return null;
    const target = editor;
    const r =
      target.mode === 'add'
        ? await withPlacesAuth((t) => placesClient.add(post.id, input, t), authDeps)
        : target.place.id
          ? await withPlacesAuth((t) => placesClient.update(target.place.id as string, input, t), authDeps)
          : null;
    if (r === null) return { title: '이 장소는 고칠 수 없어요', message: '목록을 새로 고친 뒤 다시 시도해 주세요.' };
    if (!r.ok) {
      console.log(`[post] ${target.mode} error=${r.error.code}`);
      return toSubmitError(r);
    }
    setEditor(null);
    await load();
    if (target.mode === 'edit' && target.place.id) {
      const id = target.place.id;
      setHighlight((h) => ({ id, key: (h?.key ?? 0) + 1 }));
    }
    return null;
  };

  const onDeletePlace = (place: SavedPlace) => {
    if (!place.id) return;
    const placeId = place.id;
    Alert.alert(`'${place.place_name}'을(를) 삭제할까요?`, '이 게시물에서만 빠지고, 게시물은 그대로 남아요.', [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        onPress: async () => {
          if (!supabase) return;
          // 목록에서 먼저 빼서 카드가 바로 사라지게 한다. 실패하면 서버 상태로 되돌린다
          setPost((prev) => (prev ? { ...prev, places: prev.places.filter((x) => x.id !== placeId) } : prev));
          const { error: e } = await supabase.from('places').delete().eq('id', placeId);
          if (e) {
            console.log(`[post] place delete error=${e.message}`);
            Alert.alert('삭제하지 못했어요', e.message);
          }
          await load();
        },
      },
    ]);
  };

  return (
    <>
      <Stack.Screen options={{ title: `${platformLabel} 게시물` }} />
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
      >
        {error ? <Message tone="error" title="최신 내용을 불러오지 못했어요" body={error} /> : null}

        <View style={styles.card}>
          <View style={styles.sourceRow}>
            <Thumbnail uri={post.thumbnailUrl} label={`${platformLabel} 게시물 썸네일`} />
            <View style={styles.sourceInfo}>
              <PlatformBadge platform={post.platform} />
              <Text style={styles.summaryText}>{post.places.length > 0 ? `장소 ${post.places.length}곳` : '찾은 장소 없음'}</Text>
              {date ? <Text style={styles.meta}>{date} 저장</Text> : null}
            </View>
          </View>
          {post.caption ? (
            <Text style={styles.caption} numberOfLines={CAPTION_PREVIEW_LINES} accessibilityLabel={`캡션: ${post.caption}`}>
              {post.caption}
            </Text>
          ) : null}
        </View>

        {/* 처음 그릴 때는 등장 애니메이션 없이, 이후 추가·삭제·수정만 움직인다 */}
        <LayoutAnimationConfig skipEntering>
          {post.places.length === 0 ? (
            <AnimatedCard>
              <Message title="이 게시물에서 장소를 찾지 못했어요" body="가게 이름으로 검색해서 직접 추가해 보세요." />
            </AnimatedCard>
          ) : null}

          {post.places.map((p, i) => (
            <AnimatedCard key={p.id ?? `${i}-${p.place_name}`} style={styles.placeBlock}>
              <HighlightFrame highlightKey={highlight && highlight.id === p.id ? highlight.key : 0}>
                <PlaceCard place={p} index={post.places.length > 1 ? i + 1 : null} />
              </HighlightFrame>
              {p.id ? (
                <View style={styles.placeActions}>
                  {p.origin === 'user' ? <Text style={styles.meta}>직접 고친 장소</Text> : <View />}
                  <View style={styles.actionButtons}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${p.place_name} 수정`}
                      onPress={() => openEditor({ mode: 'edit', place: p })}
                      hitSlop={spacing.sm}
                      style={styles.textButton}
                    >
                      <Text style={styles.link}>수정</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${p.place_name} 삭제`}
                      onPress={() => onDeletePlace(p)}
                      hitSlop={spacing.sm}
                      style={styles.textButton}
                    >
                      <Text style={styles.deleteText}>삭제</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </AnimatedCard>
          ))}
        </LayoutAnimationConfig>

        <AnimatedLayout style={styles.placeBlock}>
          <Button
            label="장소 추가"
            onPress={() => openEditor({ mode: 'add' })}
            disabled={full}
            accessibilityHint={
              full ? `게시물 하나에는 장소를 ${LIMITS.placesPerPost}곳까지 저장할 수 있어요` : '가게 이름으로 검색해서 추가해요'
            }
          />
          {full ? <Text style={styles.meta}>게시물 하나에는 장소를 {LIMITS.placesPerPost}곳까지 저장할 수 있어요.</Text> : null}
        </AnimatedLayout>
      </ScrollView>

      {editor ? (
        <PlaceEditorSheet
          key={editorKey}
          visible
          mode={editor.mode}
          place={editor.mode === 'edit' ? editor.place : null}
          onClose={() => setEditor(null)}
          onSubmit={onSubmit}
          search={(q) => withPlacesAuth((t) => placesClient.search(q, t), authDeps)}
        />
      ) : null}
    </>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    centerFill: { alignItems: 'center', justifyContent: 'center' },
    content: { padding: spacing.xl, gap: spacing.lg },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.xl,
      gap: spacing.lg,
    },
    sourceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    sourceInfo: { flex: 1, gap: spacing.sm },
    summaryText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    caption: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    placeBlock: { gap: spacing.sm },
    placeActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.sm },
    actionButtons: { flexDirection: 'row', gap: spacing.lg },
    textButton: { paddingVertical: spacing.sm, paddingHorizontal: spacing.sm },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    deleteText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
  });
