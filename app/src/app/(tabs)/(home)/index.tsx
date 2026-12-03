import { useState } from 'react';
import { Keyboard, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ClipboardSuggestion } from '@/components/ClipboardSuggestion';
import { KeyboardFormScroll } from '@/components/KeyboardForm';
import { PromptCard } from '@/components/PromptCard';
import { FriendRow } from '@/components/friends/FriendUi';
import { devLog } from '@/lib/devLog';
import { displayNameOf, useSession } from '@/lib/auth';
import { extractFirstUrl } from '@/lib/extractUrl';
import { authAvailable } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

export default function Home() {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const session = useSession();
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
    router.push({ pathname: '/handle-share', params: { url } });
  };

  return (
    <View style={styles.flex}>
      <KeyboardFormScroll
        avoid="resize"
        // 배경만 그리는 바깥 View 가 네이티브에서 앞 형제가 되어 react-native-screens 가 이 ScrollView 를 찾지 못한다. 탭 바 여백을 직접 켠다
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.container}
      >
        <ClipboardSuggestion />
        <View style={styles.hero}>
          <Text style={styles.title} accessibilityRole="header">
            본 영상 속 장소를{'\n'}한 번에 정리해요
          </Text>
          <Text style={styles.subtitle}>쇼츠, 릴스, 틱톡 링크를 넣으면 캡션에서 장소를 찾아 카드로 보여 드려요.</Text>
        </View>

        {authAvailable ? <PromptCard userId={session?.user.id ?? null} /> : null}

        {authAvailable ? (
          <View style={styles.friendRow}>
            <FriendRow
              label="둘 다 찜한 곳"
              value="서로 동의한 친구와 겹친 곳만 보여요. 시들기 전에, 같이 가요."
              hint="친구를 연결하고 둘 다 찜한 곳을 봐요"
              onPress={() => {
                Keyboard.dismiss();
                router.push('/friends');
              }}
            />
          </View>
        ) : null}

        <Card style={styles.inputCard}>
          <Text style={styles.cardTitle} accessibilityRole="header">
            영상 링크로 분석하기
          </Text>
          <TextInput
            value={input}
            onChangeText={(t) => {
              setInput(t);
              if (inputError) setInputError(null);
            }}
            placeholder="영상 링크를 붙여 넣으세요"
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
            multiline
            submitBehavior="blurAndSubmit"
            style={[styles.input, inputError ? styles.inputError : null]}
          />
          {inputError ? (
            <Text style={styles.error} accessibilityRole="alert">
              {inputError}
            </Text>
          ) : null}
          <Button label="장소 찾기" onPress={onAnalyze} disabled={input.trim().length === 0} />
        </Card>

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
    friendRow: { paddingHorizontal: spacing.xl },
    inputCard: { gap: spacing.md },
    compactCard: { gap: spacing.sm },
    cardTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    step: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    input: {
      minHeight: size.inputMinHeight,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surfaceMuted,
      padding: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
      textAlignVertical: 'top',
    },
    inputError: { borderColor: c.danger },
    error: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.danger },
  });
