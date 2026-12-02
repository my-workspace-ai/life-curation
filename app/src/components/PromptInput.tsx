import { StyleSheet, Text, TextInput, View } from 'react-native';

import { PROMPT_MAX } from '@/lib/polls';
import { fontSize, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 처리 고지 + 추천 문장 입력칸. 글자를 키워도 버튼이 입력칸 바로 아래에 오도록 고지를 입력칸 위에 둔다. 음성은 앱이 마이크 권한을 요청하지 않도록 iPhone 키보드의 받아쓰기로 입력받는다 */
export function PromptInput({ value, onChange, onSubmit }: { value: string; onChange: (t: string) => void; onSubmit: () => void }) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.wrap}>
      <Text style={styles.meta}>키보드의 마이크를 누르면 말로 적을 수 있어요. 문장은 AI(Claude)가 조건을 찾는 데만 쓰고 앱 서버에 저장하지 않아요.</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="성수 토요일 맛집 추천해줘"
        placeholderTextColor={colors.textTertiary}
        selectionColor={colors.accent}
        keyboardAppearance={scheme}
        maxLength={PROMPT_MAX}
        // true(기본값)면 입력칸에서 시작한 옆 밀기가 탭 이동 대신 키보드를 올리므로 TabSwipe 에 넘긴다
        rejectResponderTermination={false}
        multiline
        submitBehavior="blurAndSubmit"
        returnKeyType="search"
        onSubmitEditing={() => {
          if (value.trim() !== '') onSubmit();
        }}
        accessibilityLabel="찾는 곳"
        accessibilityHint="동네, 날짜, 종류를 적어요. 키보드의 마이크로 말해도 돼요"
        style={styles.input}
      />
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: spacing.sm },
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
    meta: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
  });
