import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';

import { Button } from '@/components/Button';
import { extractFirstUrl } from '@/lib/extractUrl';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

export default function Home() {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);

  const onAnalyze = () => {
    const url = extractFirstUrl(input);
    if (!url) {
      setInputError('http(s) 링크를 찾지 못했어요.');
      return;
    }
    setInputError(null);
    console.log(`[home] manual url=${url}`);
    router.push({ pathname: '/handle-share', params: { url } });
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>본 영상 속 장소를{'\n'}한 번에 정리해요</Text>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>사용 방법</Text>
          <Text style={styles.step}>1. YouTube · TikTok · Instagram에서 영상을 열어요</Text>
          <Text style={styles.step}>2. 공유 버튼을 눌러요</Text>
          <Text style={styles.step}>3. 공유 목록에서 Life Curation을 선택하세요</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>테스트: 링크 직접 붙여넣기</Text>
          <TextInput
            value={input}
            onChangeText={(t) => {
              setInput(t);
              if (inputError) setInputError(null);
            }}
            placeholder="https://vt.tiktok.com/..."
            placeholderTextColor={colors.textTertiary}
            selectionColor={colors.accent}
            keyboardAppearance={scheme}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            multiline
            style={styles.input}
          />
          {inputError ? <Text style={styles.error}>{inputError}</Text> : null}
          <Button label="분석하기" onPress={onAnalyze} disabled={input.trim().length === 0} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.lg },
    title: {
      fontSize: fontSize.title,
      lineHeight: lineHeight.title,
      fontWeight: fontWeight.bold,
      color: c.textPrimary,
      marginBottom: spacing.sm,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.sm,
    },
    sectionLabel: {
      fontSize: fontSize.caption,
      fontWeight: fontWeight.semibold,
      color: c.textTertiary,
      marginBottom: spacing.xs,
    },
    step: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    input: {
      minHeight: 72,
      borderRadius: radius.md,
      backgroundColor: c.surfaceMuted,
      padding: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
      textAlignVertical: 'top',
    },
    error: { fontSize: fontSize.caption, color: c.danger },
  });
