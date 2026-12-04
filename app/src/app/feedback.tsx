import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Keyboard, StyleSheet, Text, TextInput } from 'react-native';
import { router, useIsFocused } from 'expo-router';

import { Button } from '@/components/Button';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { Message } from '@/components/Message';
import { signInWithKakao, useSession } from '@/lib/auth';
import { cleanFeedback, createRequestIds, describeFeedbackError, FEEDBACK_MAX, FEEDBACK_NOTICE } from '@/lib/feedback';
import { feedbackSent, sendFeedback } from '@/lib/feedbackApi';
import { haptic } from '@/lib/haptics';
import { newRequestId } from '@/lib/polls';
import { authAvailable } from '@/lib/supabase';
import { fontSize, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

const SENT = '의견을 보냈어요';
const THANKS = '고마워요. 잘 읽을게요';
/** 고맙다는 말을 읽을 시간을 두고 이전 화면으로 돌아간다 */
const LEAVE_MS = 2500;

/** 의견 보내기 (/feedback). 명세는 docs/api-contract.md "의견 보내기" */
export default function FeedbackScreen() {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  const focused = useIsFocused();
  // 보내는 중에 로그인이 끝나도 쓰던 글이 남도록 입력칸 밖에 둔다
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<'edit' | 'sending' | 'sent'>('edit');
  const [error, setError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const sending = useRef(false);
  const [requestIds] = useState(() => createRequestIds(newRequestId));
  const body = cleanFeedback(text);

  useEffect(() => {
    if (phase !== 'sent' || !focused) return;
    const timer = setTimeout(() => (router.canGoBack() ? router.back() : router.replace('/settings')), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [phase, focused]);

  const onSend = async () => {
    if (sending.current || body === null) return;
    sending.current = true;
    setPhase('sending');
    setError(null);
    const r = await sendFeedback(requestIds.of(body), body);
    sending.current = false;
    if (r.ok) {
      requestIds.done();
      feedbackSent.mark();
      haptic('success');
      Keyboard.dismiss();
      AccessibilityInfo.announceForAccessibility(`${SENT}. ${THANKS}`);
      setPhase('sent');
      return;
    }
    haptic('error');
    const message = describeFeedbackError(r.error);
    AccessibilityInfo.announceForAccessibility(message);
    setError(message);
    setPhase('edit');
  };

  const onLogin = async () => {
    setLoggingIn(true);
    setError(null);
    try {
      const r = await signInWithKakao();
      if (!r.ok && !r.cancelled) setError(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoggingIn(false);
    }
  };

  return (
    <KeyboardFormScroll style={styles.flex} contentContainerStyle={styles.container}>
      {phase === 'sent' ? (
        <Message title={`✓ ${SENT}`} body={THANKS} />
      ) : !authAvailable ? (
        <Message title="지금은 보낼 수 없어요" />
      ) : session === undefined ? (
        <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
      ) : session === null && phase !== 'sending' ? (
        <>
          <Message title="로그인하면 의견을 보낼 수 있어요" />
          <KakaoLoginButton onPress={onLogin} loading={loggingIn} />
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </>
      ) : (
        <KeyboardBlock style={styles.form}>
          <TextInput
            value={text}
            onChangeText={setText}
            editable={phase === 'edit'}
            autoFocus
            multiline
            maxLength={FEEDBACK_MAX}
            placeholder="불편했던 점이나 바라는 점을 적어 주세요"
            placeholderTextColor={colors.textTertiary}
            selectionColor={colors.accent}
            keyboardAppearance={scheme}
            accessibilityLabel="의견"
            style={styles.input}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button label={phase === 'sending' ? '보내는 중…' : '보내기'} onPress={onSend} disabled={phase === 'sending' || body === null} />
          <Text style={styles.notice}>{FEEDBACK_NOTICE}</Text>
        </KeyboardBlock>
      )}
    </KeyboardFormScroll>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.lg },
    form: { gap: spacing.md },
    input: {
      minHeight: size.inputMinHeight * 2,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surfaceMuted,
      padding: spacing.md,
      fontSize: fontSize.body,
      lineHeight: lineHeight.body,
      color: c.textPrimary,
      textAlignVertical: 'top',
    },
    error: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.danger },
    notice: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
  });
