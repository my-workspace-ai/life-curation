import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { PressableScale } from '@/components/PressableScale';
import { ANALYZE_DEEP_LINK_PREFIX } from '@/lib/analyzeDeepLink';
import { haptic } from '@/lib/haptics';
import {
  feedbackTiming,
  fontSize,
  fontWeight,
  lineHeight,
  monoFontFamily,
  radius,
  size,
  spacing,
  type Colors,
} from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

const isIOS = Platform.OS === 'ios';

/** 공유 시트에서 앱을 앞으로 꺼내 두는 방법 */
const SHARE_SHEET_STEPS = isIOS
  ? [
      '영상 앱에서 공유를 눌러요. Instagram은 "공유…"를 한 번 더 눌러요.',
      '앱 줄 맨 끝의 "더 보기"를 눌러요.',
      '"편집"을 누르고 Life Curation 옆 +를 눌러 즐겨찾기에 넣어요.',
      '즐겨찾기 맨 위로 끌어 올리면 앱 줄 앞쪽에 보여요.',
    ]
  : ['영상 앱에서 공유를 눌러요.', 'Life Curation을 길게 누르고 "고정"을 눌러요.'];

const COPY_LINK_STEPS = [
  '영상 앱에서 "링크 복사"를 눌러요.',
  'Life Curation을 열면 홈 위쪽에 복사한 링크 카드가 보여요.',
  '"장소 찾기"를 누르면 바로 찾아요.',
];

const SHORTCUT_STEPS = [
  '단축어 앱에서 새 단축어를 만들어요.',
  '[클립보드 가져오기] 동작을 넣어요.',
  '[URL 인코딩] 동작을 넣어요.',
  '[URL 열기] 동작을 넣고 아래 주소를 붙여 넣은 뒤, 바로 뒤에 "URL 인코딩된 텍스트"를 이어 붙여요.',
];

const SHORTCUT_TRIGGER_STEPS = [
  '동작 버튼: 설정 > 동작 버튼에서 "단축어"를 고르고 방금 만든 단축어를 지정해요.',
  '뒷면 탭: 설정 > 손쉬운 사용 > 터치 > 뒷면 탭에서 이중 탭에 단축어를 지정해요.',
  '이제 링크를 복사하고 버튼을 누른 뒤 "장소 찾기"만 누르면 돼요.',
];

/**
 * 설정 탭의 "더 빠르게 저장하기" 안내.
 * 공유 시트 즐겨찾기 / 링크 복사 후 앱 열기 / iOS 단축어(동작 버튼·뒷면 탭).
 */
export function FasterSaveGuide() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.wrap}>
      <Group title="공유 목록 앞쪽에 두기" steps={SHARE_SHEET_STEPS} />
      <Divider />
      <Group title="링크 복사하고 앱 열기" steps={COPY_LINK_STEPS}>
        {isIOS ? (
          <Text style={styles.tip}>
            설정 앱 {'>'} Life Curation {'>'} 다른 앱에서 붙여넣기를 "허용"으로 두면 매번 묻지 않아요.
          </Text>
        ) : null}
      </Group>
      {isIOS ? (
        <>
          <Divider />
          <Group title="단축어로 한 번에" steps={SHORTCUT_STEPS}>
            <PrefixCopy />
            <Text style={styles.tip}>단축어로 열면 한 번 확인을 누르면 돼요.</Text>
          </Group>
          <Group title="버튼에 단축어 지정하기" steps={SHORTCUT_TRIGGER_STEPS} />
        </>
      ) : null}
    </View>
  );
}

function Divider() {
  const styles = useThemedStyles(makeStyles);
  return <View style={styles.divider} importantForAccessibility="no" accessibilityElementsHidden />;
}

function Group({ title, steps, children }: { title: string; steps: readonly string[]; children?: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.group}>
      <Text style={styles.groupTitle} accessibilityRole="header">
        {title}
      </Text>
      {steps.map((s, i) => (
        <View key={s} style={styles.stepRow} accessible accessibilityLabel={`${i + 1}단계. ${s}`}>
          <Text style={styles.stepIndex}>{i + 1}.</Text>
          <Text style={styles.stepText}>{s}</Text>
        </View>
      ))}
      {children}
    </View>
  );
}

/** 딥링크 접두사 표시 + 복사 */
function PrefixCopy() {
  const styles = useThemedStyles(makeStyles);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const onCopy = async () => {
    try {
      await Clipboard.setStringAsync(ANALYZE_DEEP_LINK_PREFIX);
    } catch {
      return;
    }
    haptic('success');
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), feedbackTiming.copiedMs);
  };

  return (
    <View style={styles.prefixBox}>
      <Text style={styles.prefixText} selectable accessibilityLabel={`단축어에 넣을 주소 ${ANALYZE_DEEP_LINK_PREFIX}`}>
        {ANALYZE_DEEP_LINK_PREFIX}
      </Text>
      <PressableScale
        feedback="button"
        accessibilityRole="button"
        accessibilityLabel="단축어 주소 복사"
        accessibilityHint="URL 열기 동작에 붙여 넣을 주소를 복사해요"
        accessibilityLiveRegion="polite"
        onPress={() => void onCopy()}
        style={styles.copyButton}
      >
        <Text style={styles.copyLabel}>{copied ? '복사했어요' : '복사'}</Text>
      </PressableScale>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: spacing.lg },
    group: { gap: spacing.sm },
    groupTitle: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    stepRow: { flexDirection: 'row', gap: spacing.sm },
    stepIndex: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textTertiary },
    stepText: { flex: 1, fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    tip: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border },
    prefixBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      paddingLeft: spacing.md,
      paddingRight: spacing.xs,
      paddingVertical: spacing.xs,
    },
    prefixText: {
      flex: 1,
      fontSize: fontSize.caption,
      color: c.textPrimary,
      fontFamily: Platform.select(monoFontFamily),
    },
    copyButton: {
      minHeight: size.minTouch,
      minWidth: size.minTouch,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
      backgroundColor: c.accentMuted,
    },
    copyLabel: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
  });
