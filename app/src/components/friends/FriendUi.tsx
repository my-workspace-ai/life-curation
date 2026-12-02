import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { Stack } from 'expo-router';

import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { PressableScale } from '@/components/PressableScale';
import { Message } from '@/components/Message';
import { useSession } from '@/lib/auth';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

import { FriendLogin } from './FriendLogin';

/** 친구 화면 공통 틀: 제목, 로그인 확인, 스크롤. 로그인하면 같은 화면이 이어진다 */
export function FriendScreen({ title, children }: { title: string; children: ReactNode }) {
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <>
      <Stack.Screen options={{ title }} />
      <KeyboardFormScroll style={styles.flex} contentContainerStyle={styles.container}>
        {session === undefined ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
        ) : session === null ? (
          <Message title="로그인이 필요해요" body="카카오로 로그인하면 친구와 둘 다 찜한 곳을 볼 수 있어요.">
            <FriendLogin />
          </Message>
        ) : (
          // 계정을 바꾸면 앞 계정의 상태가 남지 않게 새로 그린다
          <View key={session.user.id} style={styles.body}>
            {children}
          </View>
        )}
      </KeyboardFormScroll>
    </>
  );
}

export function FriendSection({ title, children }: { title: string; children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

export function FriendRow({ label, value, onPress, hint }: { label: string; value?: string; onPress: () => void; hint?: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <PressableScale feedback="row" accessibilityRole="button" accessibilityLabel={value ? `${label}, ${value}` : label} accessibilityHint={hint} onPress={onPress} style={styles.row}>
      <View style={styles.grow}>
        <Text style={styles.rowLabel}>{label}</Text>
        {value ? <Text style={styles.meta}>{value}</Text> : null}
      </View>
      <Text style={styles.chevron} importantForAccessibility="no" accessibilityElementsHidden>
        ›
      </Text>
    </PressableScale>
  );
}

export function TextLink({ label, onPress, danger = false, disabled = false, accessibilityLabel }: { label: string; onPress: () => void; danger?: boolean; disabled?: boolean; accessibilityLabel?: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={styles.link}>
      <Text style={[styles.linkText, danger && styles.danger, disabled && styles.linkDisabled]}>{label}</Text>
    </PressableScale>
  );
}

/** 글자 버튼 여러 개를 한 줄로. 글자가 크면 다음 줄로 넘어간다 */
export function LinkRow({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return <View style={styles.links}>{children}</View>;
}

/** 입력칸과 그 아래 버튼. 버튼까지 키보드 위로 올라온다 */
export function FieldGroup({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return <KeyboardBlock style={styles.group}>{children}</KeyboardBlock>;
}

export function Field(props: TextInputProps) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return <TextInput placeholderTextColor={colors.textTertiary} selectionColor={colors.accent} keyboardAppearance={scheme} autoCorrect={false} {...props} style={styles.input} />;
}

export function Muted({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={styles.muted} lineBreakStrategyIOS="hangul-word">{children}</Text>;
}

export function Name({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={styles.name} lineBreakStrategyIOS="hangul-word">{children}</Text>;
}

/** 친구에게 알려 줄 확인 숫자 */
export function CheckCode({ code }: { code: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Text style={styles.code} numberOfLines={1} adjustsFontSizeToFit accessibilityLabel={`확인 숫자 ${code.split('').join(' ')}`}>
      {code}
    </Text>
  );
}

export function Divider() {
  const styles = useThemedStyles(makeStyles);
  return <View style={styles.divider} />;
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl },
    body: { gap: spacing.xl },
    section: { gap: spacing.sm },
    sectionTitle: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary, paddingHorizontal: spacing.xs },
    card: { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.lg, gap: spacing.md },
    group: { gap: spacing.md },
    row: { minHeight: size.minTouch, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    grow: { flex: 1, gap: spacing.xs },
    rowLabel: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    meta: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
    chevron: { fontSize: fontSize.bodyLarge, color: c.textTertiary },
    link: { maxWidth: '100%', minHeight: size.minTouch, justifyContent: 'center', alignSelf: 'flex-start', paddingRight: spacing.lg },
    links: { flexDirection: 'row', flexWrap: 'wrap' },
    linkText: { flexShrink: 1, fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    linkDisabled: { color: c.textTertiary },
    danger: { color: c.danger },
    input: { minHeight: size.minTouch, borderRadius: radius.md, backgroundColor: c.surfaceMuted, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, fontSize: fontSize.body, color: c.textPrimary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    name: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    code: { fontSize: fontSize.display, lineHeight: lineHeight.display, fontWeight: fontWeight.bold, color: c.textPrimary, letterSpacing: spacing.sm },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border },
  });
