import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { Button } from '@/components/Button';
import { KeyboardBlock } from '@/components/KeyboardForm';
import { PressableScale } from '@/components/PressableScale';
import { checkReview, REVIEW_BODY_MAX } from '@/lib/course';
import type { ReviewDraft } from '@/lib/reviewDraft';
import { fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 코스 한 칸의 후기 입력: 별점 1~5(필수) + 글(선택, 500자). 저장은 부모가 rpc/save_stop_review 로 한다.
 * 입력값(초안)은 부모가 칸 id 별로 보관해 다른 칸을 골라도 남는다. 저장 중에는 고칠 수 없다.
 * error 는 부모가 저장 실패 시 넘긴다.
 */
export function ReviewEditor({
  placeName,
  draft,
  onChange,
  busy,
  error,
  onFocus,
  onSubmit,
  onCancel,
}: {
  placeName: string;
  draft: ReviewDraft;
  onChange: (draft: ReviewDraft) => void;
  busy: boolean;
  error: string | null;
  /** 글 입력에 초점이 올 때 (부모가 시트를 펼친다) */
  onFocus?: () => void;
  onSubmit: (rating: number, body: string | null) => void;
  onCancel: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { rating, body } = draft;
  const [message, setMessage] = useState<string | null>(null);
  const length = [...body.trim()].length;

  const submit = () => {
    const r = checkReview(rating, body);
    if (!r.ok) {
      setMessage(r.message);
      return;
    }
    setMessage(null);
    onSubmit(r.rating, r.body);
  };

  return (
    <KeyboardBlock style={styles.box}>
      <Text style={styles.label}>별점</Text>
      <View style={styles.stars} accessibilityRole="radiogroup" accessibilityLabel={`${placeName} 별점`}>
        {[1, 2, 3, 4, 5].map((n) => {
          const on = rating !== null && n <= rating;
          return (
            <PressableScale
              feedback="chip"
              key={n}
              accessibilityRole="radio"
              accessibilityState={{ selected: rating === n, disabled: busy }}
              accessibilityLabel={`별 ${n}개`}
              disabled={busy}
              onPress={() => onChange({ ...draft, rating: n })}
              style={styles.star}
            >
              <Text style={[styles.starText, on && styles.starOn]}>{on ? '★' : '☆'}</Text>
            </PressableScale>
          );
        })}
      </View>
      <TextInput
        value={body}
        onFocus={onFocus}
        onChangeText={(text) => onChange({ ...draft, body: text })}
        editable={!busy}
        placeholder="어땠는지 남겨 두세요 (선택)"
        placeholderTextColor={colors.textTertiary}
        multiline
        maxLength={REVIEW_BODY_MAX * 2}
        style={styles.input}
        accessibilityLabel={`${placeName} 후기`}
      />
      <Text style={[styles.counter, length > REVIEW_BODY_MAX && styles.counterOver]}>
        {length}/{REVIEW_BODY_MAX}
      </Text>
      {message || error ? <Text style={styles.error}>{message ?? error}</Text> : null}
      <View style={styles.actions}>
        <View style={styles.flex1}>
          <Button label="취소" variant="secondary" onPress={onCancel} disabled={busy} />
        </View>
        <View style={styles.flex1}>
          <Button label={busy ? '저장 중…' : '후기 저장'} onPress={submit} disabled={busy} accessibilityLabel={`${placeName} 후기 저장`} />
        </View>
      </View>
    </KeyboardBlock>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    box: { gap: spacing.sm, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.md },
    label: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    stars: { flexDirection: 'row', gap: spacing.xs },
    star: { minWidth: size.minTouch, minHeight: size.minTouch, alignItems: 'center', justifyContent: 'center' },
    starText: { fontSize: fontSize.title, color: c.textTertiary },
    starOn: { color: c.accentText },
    input: {
      minHeight: size.inputMinHeight,
      backgroundColor: c.surface,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
      textAlignVertical: 'top',
    },
    counter: { alignSelf: 'flex-end', fontSize: fontSize.caption, color: c.textTertiary },
    counterOver: { color: c.danger },
    error: { fontSize: fontSize.caption, color: c.danger },
    actions: { flexDirection: 'row', gap: spacing.sm },
    flex1: { flex: 1 },
  });
