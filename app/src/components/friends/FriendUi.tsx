import { createContext, use, useCallback, useRef, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View, type ScrollViewInstance, type TextInputProps } from 'react-native';
import { Stack } from 'expo-router';

import { Button } from '@/components/Button';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { PressableScale } from '@/components/PressableScale';
import { Message } from '@/components/Message';
import { useSession } from '@/lib/auth';
import { describeFriendError, type FriendError } from '@/lib/friends';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

import { FriendLogin } from './FriendLogin';

const ScrollTopContext = createContext<() => void>(() => {});

/** 화면 맨 위로 옮긴다 (내용이 바뀐 뒤 처음부터 보이게) */
export const useFriendScrollTop = (): (() => void) => use(ScrollTopContext);

/** 친구 화면 공통 틀: 제목, 로그인 확인, 스크롤. 로그인하면 같은 화면이 이어진다 */
export function FriendScreen({ title, signedOut, children }: { title: string; /** 로그인하지 않았을 때 보여 줄 내용 (없으면 로그인 안내) */ signedOut?: ReactNode; children: ReactNode }) {
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const scroll = useRef<ScrollViewInstance>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  return (
    <ScrollTopContext value={toTop}>
      <Stack.Screen options={{ title }} />
      <KeyboardFormScroll ref={scroll} style={styles.flex} contentContainerStyle={styles.container}>
        {session === undefined ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
        ) : session === null ? (
          signedOut !== undefined ? (
            <View style={styles.body}>{signedOut}</View>
          ) : (
            <Message title="로그인이 필요해요" body="카카오로 로그인하면 친구와 둘 다 찜한 곳을 볼 수 있어요.">
              <FriendLogin />
            </Message>
          )
        ) : (
          // 계정을 바꾸면 앞 계정의 상태가 남지 않게 새로 그린다
          <View key={session.user.id} style={styles.body}>
            {children}
          </View>
        )}
      </KeyboardFormScroll>
    </ScrollTopContext>
  );
}

/** 불러오지 못했을 때. 로그인을 확인하지 못한 것이면 다시 시도 대신 로그인 버튼을 보여 준다 */
export function FriendErrorMessage({ error, onRetry, children }: { error: FriendError; onRetry: () => void; children?: ReactNode }) {
  const d = describeFriendError(error);
  return (
    <Message tone="error" title={d.title} body={d.message}>
      {error === 'auth' ? <FriendLogin onSignedIn={onRetry} /> : <Button label="다시 시도" variant="secondary" onPress={onRetry} />}
      {children}
    </Message>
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
    <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.link, danger && styles.dangerLink]}>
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

/** 동의 전에 읽을 작은 글 */
export function Fine({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return <Text style={styles.meta} lineBreakStrategyIOS="hangul-word">{children}</Text>;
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
    // 코랄 글자와 위험 글자의 색이 비슷해 바탕으로도 구분한다
    dangerLink: { backgroundColor: c.dangerMuted, borderRadius: radius.md, paddingHorizontal: spacing.md },
    links: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    linkText: { flexShrink: 1, fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    linkDisabled: { color: c.textTertiary },
    danger: { color: c.danger },
    input: { minHeight: size.minTouch, borderRadius: radius.md, backgroundColor: c.surfaceMuted, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, fontSize: fontSize.body, color: c.textPrimary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    name: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    code: { fontSize: fontSize.display, lineHeight: lineHeight.display, fontWeight: fontWeight.bold, color: c.textPrimary, letterSpacing: spacing.sm },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border },
  });
