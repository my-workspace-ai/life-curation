import { ActionSheetIOS, Alert, Platform, StyleSheet, Text } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { fontSize, fontWeight, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

export interface MoreAction {
  label: string;
  onPress: () => void;
  /** 지우기처럼 되돌리기 어려운 동작. iOS 메뉴에서 빨간 글씨로 보인다 */
  destructive?: boolean;
}

/**
 * 더보기 메뉴를 연다. iOS 는 기본 동작 시트(ActionSheetIOS)를 쓰고, 그 밖에서는 Alert 로 대신한다.
 * Android Alert 는 버튼을 3개까지만 보여 주므로 Android 를 지원할 때 바꾼다.
 */
export function openMoreMenu(title: string | undefined, actions: readonly MoreAction[]) {
  if (actions.length === 0) return;
  if (Platform.OS === 'ios') {
    const destructive = actions.flatMap((a, i) => (a.destructive ? [i] : []));
    ActionSheetIOS.showActionSheetWithOptions(
      { title, options: [...actions.map((a) => a.label), '취소'], cancelButtonIndex: actions.length, destructiveButtonIndex: destructive },
      (i) => actions[i]?.onPress(),
    );
    return;
  }
  Alert.alert(title ?? '더보기', undefined, [
    ...actions.map((a) => ({ text: a.label, style: a.destructive ? ('destructive' as const) : ('default' as const), onPress: a.onPress })),
    { text: '취소', style: 'cancel' as const },
  ]);
}

/** "⋯" 버튼. 화면의 주 버튼이 아닌 동작을 한곳에 모은다 */
export function MoreButton({ accessibilityLabel, title, actions, disabled = false }: { accessibilityLabel: string; title?: string; actions: readonly MoreAction[]; disabled?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  if (actions.length === 0) return null;
  return (
    <PressableScale
      feedback="link"
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={spacing.xs}
      onPress={() => openMoreMenu(title, actions)}
      style={styles.button}
    >
      <Text style={[styles.text, disabled && styles.disabled]}>⋯</Text>
    </PressableScale>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    button: { minWidth: size.minTouch, minHeight: size.minTouch, alignItems: 'center', justifyContent: 'center' },
    text: { fontSize: fontSize.title, fontWeight: fontWeight.bold, color: c.textSecondary },
    disabled: { color: c.textTertiary },
  });
