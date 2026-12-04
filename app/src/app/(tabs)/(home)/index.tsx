import { useCallback, useRef, useState } from 'react';
import { Keyboard, RefreshControl, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import { router } from 'expo-router';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ClipboardSuggestion } from '@/components/ClipboardSuggestion';
import { HomeNext, type HomeNextHandle } from '@/components/HomeNext';
import { KeyboardFormScroll } from '@/components/KeyboardForm';
import { TextLink } from '@/components/friends/FriendUi';
import { PromptCard } from '@/components/PromptCard';
import { devLog } from '@/lib/devLog';
import { displayNameOf, useSession } from '@/lib/auth';
import { loadSavedPosts } from '@/lib/drawerClient';
import { extractFirstUrl } from '@/lib/extractUrl';
import { alertFailure } from '@/lib/haptics';
import { loadErrorText } from '@/lib/loadError';
import type { SavedPost } from '@/lib/myPosts';
import { sampleAnalyzePath } from '@/lib/onboarding';
import { authAvailable } from '@/lib/supabase';
import { useTabScrollTop } from '@/lib/useTabPress';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 홈을 다시 열 때 배치가 바뀌지 않게 앱이 켜져 있는 동안 기억한다 */
let remembered: { uid: string; posts: SavedPost[] } | null = null;

/**
 * 저장한 곳이 있는 회원은 다음 할 일부터 본다. 소개 문구와 설명은 처음 쓰는 사람(로그인 전, 저장 0개)에게만 보인다.
 * 처음 쓰는 사람에게는 링크 칸을 먼저 보여 준다. 당기면 저장한 곳과 다음 할 일을 새로 읽는다.
 * 저장했는지 확인하기 전이거나 읽지 못하면 소개 문구를 보이지 않는다.
 */
export default function Home() {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const session = useSession();
  const userId = session?.user.id ?? null;
  const [saved, setSaved] = useState(remembered);
  const turn = useRef(0);
  const next = useRef<HomeNextHandle>(null);
  const scroll = useRef<ScrollViewInstance | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** 저장한 곳을 읽는다. 읽지 못했으면 이유 */
  const read = useCallback(async (): Promise<string | null> => {
    const mine = ++turn.current;
    if (userId === null) return null;
    const r = await loadSavedPosts(userId).catch((e: unknown) => ({ error: String(e) }));
    if (mine !== turn.current) return null;
    if (r.error !== null || !('posts' in r)) {
      console.log('[home] saved load failed');
      return r.error;
    }
    remembered = { uid: userId, posts: r.posts };
    setSaved(remembered);
    return null;
  }, [userId]);
  const load = useCallback(() => void read(), [read]);
  const onRefresh = async () => {
    setRefreshing(true);
    const [error] = await Promise.all([read(), next.current?.reload().catch(() => undefined)]);
    setRefreshing(false);
    if (error !== null) alertFailure('새로 읽지 못했어요', loadErrorText(error));
  };
  useTabScrollTop(useCallback((animated: boolean) => scroll.current?.scrollTo({ y: 0, animated }), []));
  const leave = useCallback(() => {
    turn.current += 1;
  }, []);
  useForegroundFocus(load, leave);
  const posts = saved !== null && saved.uid === userId ? saved.posts : null;
  const first = session === null || posts?.length === 0;
  const loginStatus =
    session === undefined
      ? '로그인 상태 확인 중…'
      : session
        ? `${displayNameOf(session)} 님으로 로그인됨 · 분석하면 자동 저장돼요`
        : '카카오로 로그인하면 분석한 장소가 자동으로 저장돼요';

  const onAnalyze = () => {
    const url = extractFirstUrl(input);
    if (!url) {
      setInputError('링크를 찾지 못했어요. https:// 로 시작하는 영상 링크를 붙여 넣어 주세요.');
      return;
    }
    setInputError(null);
    // 초점이 남아 있으면 돌아올 때 iOS 가 키보드를 다시 올려 탭 바를 가리므로 미리 내린다
    Keyboard.dismiss();
    devLog(`[home] manual url=${url}`);
    setInput('');
    router.push({ pathname: '/handle-share', params: { url } });
  };

  const nextCard = authAvailable ? <HomeNext key="next" ref={next} userId={userId} posts={posts} /> : null;

  return (
    <View style={styles.flex}>
      <KeyboardFormScroll
        ref={scroll}
        avoid="resize"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.accent} colors={[colors.accent]} />}
        // 배경만 그리는 바깥 View 가 네이티브에서 앞 형제가 되어 react-native-screens 가 이 ScrollView 를 찾지 못한다. 탭 바 여백을 직접 켠다
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.container}
      >
        <ClipboardSuggestion />
        {first ? (
          <View style={styles.hero}>
            <Text style={styles.title} accessibilityRole="header">
              본 영상 속 장소를{'\n'}한 번에 정리해요
            </Text>
            <Text style={styles.subtitle}>쇼츠, 릴스, 틱톡 링크를 넣으면 캡션에서 장소를 찾아 카드로 보여 드려요.</Text>
          </View>
        ) : null}

        {!first ? nextCard : null}

        <Card style={styles.inputCard}>
          {first ? (
            <Text style={styles.cardTitle} accessibilityRole="header">
              영상 링크로 분석하기
            </Text>
          ) : null}
          <View style={styles.inputRow}>
            <TextInput
              value={input}
              onChangeText={(t) => {
                setInput(t);
                if (inputError) setInputError(null);
              }}
              placeholder="영상 링크 붙여 넣기"
              placeholderTextColor={colors.textTertiary}
              selectionColor={colors.accent}
              keyboardAppearance={scheme}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={onAnalyze}
              accessibilityLabel="영상 링크"
              accessibilityHint="YouTube, Instagram, TikTok 영상 링크를 붙여 넣어요"
              // true(기본값)면 입력칸에서 시작한 옆 밀기가 탭 이동 대신 키보드를 올리므로 TabSwipe 에 넘긴다
              rejectResponderTermination={false}
              style={[styles.input, inputError ? styles.inputError : null]}
            />
            <Button label="장소 찾기" onPress={onAnalyze} disabled={input.trim().length === 0} />
          </View>
          {inputError ? (
            <Text style={styles.error} accessibilityRole="alert">
              {inputError}
            </Text>
          ) : null}
          {first ? <TextLink label="예시 영상으로 해 보기" onPress={() => router.push(sampleAnalyzePath() as never)} /> : null}
        </Card>

        {first ? nextCard : null}
        {first && authAvailable ? <PromptCard userId={userId} /> : null}

        {!first && authAvailable ? <PromptCard userId={userId} compact /> : null}

        {first ? (
          <>
            <Card style={styles.compactCard}>
              <Text style={styles.cardTitle} accessibilityRole="header">
                영상 앱에서 바로 공유하기
              </Text>
              <Text style={styles.step}>1. YouTube, Instagram, TikTok에서 영상을 열어요</Text>
              <Text style={styles.step}>2. 공유 버튼을 누르고 Life Curation을 선택해요</Text>
              <Button
                label="더 빠르게 저장하는 방법"
                variant="secondary"
                onPress={() => router.navigate('/settings')}
                accessibilityHint="공유 목록 즐겨찾기, 링크 복사, 단축어 사용법을 보여 줘요"
              />
            </Card>

            {authAvailable ? (
              <Card style={styles.compactCard}>
                <Text style={styles.cardTitle} accessibilityRole="header">
                  내 장소
                </Text>
                <Text style={styles.step} accessibilityLiveRegion="polite">
                  {loginStatus}
                </Text>
                <Button
                  label={session ? '내 장소 보기' : '카카오로 로그인하고 저장하기'}
                  variant="secondary"
                  // 같은 탭 묶음 안이라 navigate 로 내 장소 탭으로 바꾼다
                  onPress={() => router.navigate('/my')}
                  accessibilityHint="저장한 게시물과 장소 목록으로 이동해요"
                />
              </Card>
            ) : null}
          </>
        ) : null}
      </KeyboardFormScroll>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.lg },
    hero: { gap: spacing.sm, marginBottom: spacing.sm },
    title: {
      fontSize: fontSize.display,
      lineHeight: lineHeight.display,
      fontWeight: fontWeight.bold,
      color: c.textPrimary,
    },
    subtitle: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    inputCard: { gap: spacing.md },
    compactCard: { gap: spacing.sm },
    cardTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    step: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    input: {
      flex: 1,
      minHeight: size.minTouch,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surfaceMuted,
      padding: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
    },
    inputError: { borderColor: c.danger },
    error: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.danger },
  });
