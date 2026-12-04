import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { KeyboardBlock } from '@/components/KeyboardForm';
import { fadeEntering, fadeExiting, noticeEntering } from '@/components/Motion';
import { PressableScale } from '@/components/PressableScale';
import type { SavedPlace } from '@/lib/myPosts';
import { checkVisitNote, codePointLength, formatVisitedLabel, isVisited, VISIT_NOTE_MAX } from '@/lib/placeVisit';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, visitNoteInput, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 접근성 큰 글자부터 (iOS accessibility-medium 은 1.64) */
const LARGE_TEXT_SCALE = 1.6;

/** focus: 한 줄을 남기려고 열었을 때 바로 쓸 수 있게 입력칸에 초점을 맞춘다 */
export type VisitComposer = { error: string | null; saving: boolean; focus?: boolean };
export type VisitNotice = { title: string; message: string };

/**
 * 장소 카드 아래 "가 봤어요" 줄.
 * - 토글: 안 간 곳이면 다녀온 곳으로, 다녀온 곳이면 (화면이 확인을 받은 뒤) 기록을 지운다
 * - 다녀온 곳: 날짜 + 한 줄 기록(누르면 고치기) 또는 "한 줄 남기기"
 * - composer 가 있으면 한 줄 기록 입력칸 (건너뛸 수 있음)
 */
export function VisitSection({
  place,
  busy,
  composer,
  notice,
  onToggle,
  onOpenComposer,
  onSubmitNote,
  onSkipNote,
  onDismissNotice,
}: {
  place: SavedPlace;
  busy: boolean;
  composer: VisitComposer | null;
  notice: VisitNotice | null;
  onToggle: () => void;
  onOpenComposer: () => void;
  onSubmitNote: (text: string) => void;
  onSkipNote: () => void;
  onDismissNotice: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const visited = isVisited(place);
  const name = place.place_name ?? '이 장소';
  const label = visited ? formatVisitedLabel(place.visitedAt) : '가 봤어요';

  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <PressableScale
          feedback="chip"
          haptic={null}
          accessibilityRole="switch"
          accessibilityLabel={`${name} 가 봤어요`}
          accessibilityState={{ checked: visited, busy, disabled: busy }}
          accessibilityValue={visited ? { text: label } : undefined}
          accessibilityHint={visited ? '다시 누르면 다녀온 기록을 지워요' : '다녀온 곳으로 표시해요'}
          onPress={onToggle}
          disabled={busy}
          hitSlop={spacing.xs}
          style={[styles.toggle, visited ? styles.toggleOn : styles.toggleOff]}
        >
          <Text style={visited ? styles.toggleTextOn : styles.toggleTextOff}>{visited ? `✓ ${label}` : label}</Text>
        </PressableScale>
        {busy ? <ActivityIndicator size="small" color={colors.textTertiary} accessibilityLabel="기록하는 중" /> : null}
        {visited && !composer && !busy ? (
          place.visitNote ? null : (
            <PressableScale
              feedback="link"
              accessibilityRole="button"
              accessibilityLabel={`${name} 한 줄 기록 남기기`}
              onPress={onOpenComposer}
              hitSlop={spacing.sm}
              style={styles.textButton}
            >
              <Text style={styles.link}>한 줄 남기기</Text>
            </PressableScale>
          )
        ) : null}
      </View>

      {visited && place.visitNote && !composer ? (
        <PressableScale
          feedback="card"
          accessibilityRole="button"
          accessibilityLabel={`한 줄 기록: ${place.visitNote}`}
          accessibilityHint="눌러서 고쳐요"
          onPress={onOpenComposer}
          style={styles.note}
        >
          <Text style={styles.noteText}>{place.visitNote}</Text>
        </PressableScale>
      ) : null}

      {composer && visited ? (
        <NoteComposer
          key={place.id ?? name}
          initial={place.visitNote ?? ''}
          composer={composer}
          onSubmit={onSubmitNote}
          onSkip={onSkipNote}
        />
      ) : null}

      {notice ? (
        <Animated.View entering={noticeEntering} exiting={fadeExiting} style={styles.notice} accessibilityRole="alert">
          <View style={styles.noticeBody}>
            <Text style={styles.noticeTitle}>{notice.title}</Text>
            <Text style={styles.noticeMessage}>{notice.message}</Text>
          </View>
          <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel="안내 닫기" onPress={onDismissNotice} hitSlop={spacing.sm} style={styles.textButton}>
            <Text style={styles.closeText}>닫기</Text>
          </PressableScale>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** 한 줄 기록 입력칸. 비워 두고 남기면 기록 없음, "건너뛰기"는 아무것도 바꾸지 않는다 */
function NoteComposer({
  initial,
  composer,
  onSubmit,
  onSkip,
}: {
  initial: string;
  composer: VisitComposer;
  onSubmit: (text: string) => void;
  onSkip: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [text, setText] = useState(initial);
  const count = codePointLength(text.trim());
  const check = checkVisitNote(text);
  const error = check.ok ? composer.error : check.message;
  // 글자를 크게 키우면 줄이 나뉘어 "남기기"가 키보드 뒤로 가므로 입력칸 바로 아래에 둔다
  const large = useWindowDimensions().fontScale >= LARGE_TEXT_SCALE;

  return (
    <Animated.View entering={fadeEntering}>
      <KeyboardBlock style={styles.composer}>
        <Text style={styles.prompt}>어땠는지 한 줄 남겨 둘까요?</Text>
        <TextInput
          value={text}
          onChangeText={setText}
          autoFocus={composer.focus === true}
          placeholder={large ? '한 줄 기록' : '예: 창가 자리가 좋았어요'}
          placeholderTextColor={colors.textTertiary}
          style={styles.input}
          multiline
          submitBehavior="blurAndSubmit"
          returnKeyType="done"
          onSubmitEditing={() => check.ok && onSubmit(text)}
          editable={!composer.saving}
          accessibilityLabel="한 줄 기록"
          accessibilityHint={`${VISIT_NOTE_MAX}자까지 남길 수 있어요`}
        />
        <View style={[styles.composerFooter, large && !error && styles.footerReversed]}>
          <Text style={error ? styles.errorText : styles.counter} accessibilityLiveRegion="polite">
            {error ?? `${count}/${VISIT_NOTE_MAX}`}
          </Text>
          <View style={[styles.composerButtons, large && styles.buttonsReversed]}>
            <PressableScale feedback="link" accessibilityRole="button" onPress={onSkip} hitSlop={spacing.sm} style={styles.textButton} disabled={composer.saving}>
              <Text style={styles.skipText}>건너뛰기</Text>
            </PressableScale>
            <PressableScale
              feedback="link"
              accessibilityRole="button"
              accessibilityState={{ disabled: !check.ok || composer.saving, busy: composer.saving }}
              onPress={() => onSubmit(text)}
              disabled={!check.ok || composer.saving}
              hitSlop={spacing.sm}
              style={styles.textButton}
            >
              {composer.saving ? (
                <ActivityIndicator size="small" color={colors.accent} accessibilityLabel="남기는 중" />
              ) : (
                <Text style={check.ok ? styles.link : styles.disabledText}>남기기</Text>
              )}
            </PressableScale>
          </View>
        </View>
      </KeyboardBlock>
    </Animated.View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    section: { gap: spacing.sm, paddingHorizontal: spacing.sm },
    // 글자를 키우면 버튼이 다음 줄로 내려간다
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.md, rowGap: spacing.xs, minHeight: size.minTouch },
    toggle: {
      flexShrink: 1,
      minHeight: size.minTouch,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.pill,
      justifyContent: 'center',
    },
    toggleOff: { backgroundColor: c.surfaceMuted },
    toggleOn: { backgroundColor: c.accentMuted },
    toggleTextOff: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    toggleTextOn: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    textButton: { paddingVertical: spacing.sm, paddingHorizontal: spacing.sm, minHeight: size.minTouch, justifyContent: 'center' },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    disabledText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textTertiary },
    skipText: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textSecondary },
    note: {
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
      borderLeftWidth: spacing.xs,
      borderLeftColor: c.accentMuted,
    },
    noteText: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    composer: {
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      backgroundColor: c.surfaceMuted,
    },
    prompt: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    input: {
      minHeight: visitNoteInput.minHeight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: c.surface,
      fontSize: fontSize.body,
      lineHeight: lineHeight.body,
      color: c.textPrimary,
    },
    composerFooter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.sm, rowGap: spacing.xs },
    composerButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.xs, rowGap: spacing.xs },
    footerReversed: { flexDirection: 'column-reverse', alignItems: 'flex-start' },
    buttonsReversed: { flexDirection: 'column-reverse', alignItems: 'flex-start' },
    counter: { flexShrink: 1, fontSize: fontSize.caption, color: c.textTertiary },
    errorText: { flexShrink: 1, fontSize: fontSize.caption, color: c.danger },
    notice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingLeft: spacing.md,
      paddingRight: spacing.xs,
      paddingVertical: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: c.surfaceMuted,
    },
    noticeBody: { flex: 1, gap: spacing.xs },
    noticeTitle: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    noticeMessage: { fontSize: fontSize.caption, color: c.textSecondary },
    closeText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
  });
