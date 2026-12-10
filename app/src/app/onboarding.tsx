import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, Keyboard, StyleSheet, Text, TextInput, useWindowDimensions, View, type ScrollViewInstance, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { FriendLogin } from '@/components/friends/FriendLogin';
import { FriendErrorMessage } from '@/components/friends/FriendUi';
import { InviteComposer } from '@/components/friends/InviteComposer';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { PressableScale } from '@/components/PressableScale';
import { authDeps, useSession } from '@/lib/auth';
import { extractFirstUrl } from '@/lib/extractUrl';
import type { FriendError, FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { ONBOARDING_INTRO, ONBOARDING_INVITE } from '@/lib/firstDay';
import { haptic } from '@/lib/haptics';
import { naverEntryVisible } from '@/lib/naverList';
import { ONBOARDING_STEPS, sampleAnalyzePath } from '@/lib/onboarding';
import { setWizardActive, takeWizardStep } from '@/lib/onboardingFlow';
import { markOnboardingDone, readOnboardingState, readOnboardingStep, saveOnboardingStep } from '@/lib/onboardingStorage';
import { placesClient } from '@/lib/placesClient';
import { authAvailable, supabase } from '@/lib/supabase';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, lineHeight, onboarding, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 첫 실행 마법사 (/onboarding, 루트 Stack). 1 소개와 로그인 → 2 첫 저장 → 3 친구에게 보내기.
 * 단계는 기기에 남겨 중간에 닫아도 이어지고, 어느 단계든 건너뛸 수 있다. 알림 권한은 묻지 않는다.
 * 분석 결과와 초대 화면은 이 화면 위에 쌓이고 돌아오면 이어진다. 설정 탭의 "처음 안내 다시 보기"로도 연다.
 * 2단계의 "네이버 지도에 모아 둔 곳이 있어요"가 네이버 리스트 가져오기의 유일한 버튼 입구다 (공유·붙여 넣기는 따로 받는다).
 * 서버 스위치(naver-list-status)가 켜져 있다고 답할 때만 보인다 (docs/product/naver-list-import.md 3절).
 */
export default function OnboardingScreen() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const session = useSession();
  const [step, setStep] = useState<number | null>(null);
  /** 마친 뒤 다시 보는 중인지. 단계를 남기지 않는다 */
  const review = useRef(false);
  const leaving = useRef(false);
  const scroll = useRef<ScrollViewInstance>(null);

  useEffect(() => {
    setWizardActive(true);
    let alive = true;
    void (async () => {
      const [state, saved] = await Promise.all([readOnboardingState(), readOnboardingStep()]);
      if (!alive) return;
      review.current = state === 'done';
      setStep(saved);
    })();
    return () => {
      alive = false;
      setWizardActive(false);
    };
  }, []);

  const goTo = useCallback((next: number) => {
    Keyboard.dismiss();
    setStep(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
    if (!review.current) void saveOnboardingStep(next);
  }, []);

  // 로그인하면 이어서 첫 저장으로 간다
  const userId = session === undefined ? undefined : (session?.user.id ?? null);
  const before = useRef(userId);
  useEffect(() => {
    if (before.current === null && userId && step === 0) goTo(1);
    if (userId !== undefined) before.current = userId;
  }, [userId, step, goTo]);

  // 분석 결과에서 돌아왔거나 다른 앱에서 공유해 저장했으면 다음 단계로 간다
  const baseline = useRef<number | null>(null);
  const check = useCallback(() => {
    const put = takeWizardStep();
    if (put !== null) return goTo(put);
    if (step !== 1 || !userId || !supabase) return;
    void supabase
      .from('posts')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .then(({ count, error }) => {
        if (error || count === null || leaving.current) return;
        baseline.current ??= review.current ? count : 0;
        if (count > baseline.current) {
          haptic('success');
          goTo(2);
        }
      });
  }, [step, userId, goTo]);
  useForegroundFocus(check, noop);

  /** 마법사를 마치고 닫는다 */
  const finish = () => {
    if (leaving.current) return;
    leaving.current = true;
    void markOnboardingDone();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  if (step === null) return <View style={styles.container} />;

  return (
    <View style={[styles.container, { paddingTop: insets.top, paddingBottom: insets.bottom + spacing.md }]}>
      <View style={styles.topBar}>
        <Dots index={step} />
        <PressableScale
          feedback="link"
          accessibilityRole="button"
          accessibilityLabel="안내 건너뛰기"
          accessibilityHint="안내를 닫고 홈으로 가요"
          hitSlop={spacing.sm}
          onPress={finish}
          style={styles.skip}
        >
          <Text style={styles.skipText}>건너뛰기</Text>
        </PressableScale>
      </View>

      {/* 큰 글씨 설정에서도 잘리지 않게 버튼까지 함께 스크롤된다 */}
      <KeyboardFormScroll ref={scroll} style={styles.flex} contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
        {step === 0 ? (
          <>
            <Illustration>
              <FeedIllustration active />
            </Illustration>
            <Copy title={ONBOARDING_INTRO.title} body={ONBOARDING_INTRO.body} />
            <View style={styles.actions}>
              {userId || !authAvailable ? (
                <Button label="다음" onPress={() => goTo(1)} />
              ) : (
                <>
                  <FriendLogin label="카카오로 시작" onSignedIn={() => goTo(1)} />
                  <Button label="나중에 하기" variant="secondary" onPress={() => goTo(1)} accessibilityHint="로그인하지 않고 둘러봐요" />
                </>
              )}
              {authAvailable ? <Link label="친구에게 초대를 받았어요" onPress={() => router.push('/friends/join')} /> : null}
            </View>
          </>
        ) : step === 1 ? (
          <>
            <Illustration>
              <ShareIllustration active />
            </Illustration>
            <Copy title="첫 저장을 해 볼까요" body="YouTube, Instagram, TikTok에서 공유를 누르고 Life Curation을 고르면 저장돼요.">
              {userId === null && authAvailable ? <Text style={styles.note}>로그인하지 않으면 장소를 찾기만 하고 저장하지 않아요.</Text> : null}
            </Copy>
            <FirstSave />
            <NaverEntry />
            <Link label="다음에 하기" onPress={() => goTo(2)} />
          </>
        ) : (
          <>
            <Copy title={ONBOARDING_INVITE.title} body={ONBOARDING_INVITE.body} />
            {userId ? <InviteFriend key={userId} onDone={finish} /> : authAvailable ? <FriendLogin label="카카오로 로그인하고 보내기" /> : null}
            <Link label="건너뛰고 시작하기" onPress={finish} />
          </>
        )}
      </KeyboardFormScroll>
    </View>
  );
}

const noop = () => {};

/** 예시 영상이나 붙여 넣은 링크로 첫 저장. 복사한 링크를 스스로 읽지 않는다 */
function FirstSave() {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [pasting, setPasting] = useState(false);
  const [input, setInput] = useState('');
  const [wrong, setWrong] = useState(false);

  const open = () => {
    const url = extractFirstUrl(input);
    setWrong(!url);
    if (!url) return;
    Keyboard.dismiss();
    router.push({ pathname: '/handle-share', params: { url } });
  };

  return (
    <View style={styles.actions}>
      <Button label="예시 영상으로 해 보기" onPress={() => router.push(sampleAnalyzePath())} accessibilityHint="부산 가게를 소개한 릴스에서 장소를 찾아요" />
      {pasting ? (
        <KeyboardBlock style={styles.actions}>
          <TextInput
            value={input}
            onChangeText={(t) => {
              setInput(t);
              setWrong(false);
            }}
            placeholder="영상 링크를 붙여 넣으세요"
            placeholderTextColor={colors.textTertiary}
            selectionColor={colors.accent}
            keyboardAppearance={scheme}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            keyboardType="url"
            returnKeyType="go"
            onSubmitEditing={open}
            accessibilityLabel="영상 링크"
            style={styles.input}
          />
          {wrong ? (
            <Text style={styles.error} accessibilityRole="alert">
              링크를 찾지 못했어요. https:// 로 시작하는 영상 링크를 붙여 넣어 주세요.
            </Text>
          ) : null}
          <Button label="장소 찾기" variant="secondary" disabled={input.trim() === ''} onPress={open} />
        </KeyboardBlock>
      ) : (
        <Button label="링크 붙여 넣기" variant="secondary" onPress={() => setPasting(true)} />
      )}
    </View>
  );
}

/** 저장한 곳을 담은 초대. 보내고 나면 시작한다 */
function InviteFriend({ onDone }: { onDone: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [state, setState] = useState<FriendState | null>(null);
  const [error, setError] = useState<FriendError | null>(null);
  const [sent, setSent] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setError(null);
    const r = await friendsApi.state();
    if (!alive.current) return;
    if (r.ok) setState(r.value);
    else setError(r.error);
  }, []);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  if (error) return <FriendErrorMessage error={error} onRetry={() => void load()} />;
  if (!state) return <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />;
  if (sent) {
    return (
      <View style={styles.actions}>
        <Text style={styles.body}>친구가 수락하면 홈에서 알려 드려요. 초대를 다시 보내려면 새로 만들어 주세요.</Text>
        <Button label="시작하기" onPress={onDone} />
      </View>
    );
  }
  return (
    <Card>
      <InviteComposer profile={state.profile} onSent={() => setSent(true)} />
    </Card>
  );
}

/**
 * 네이버 지도 리스트 가져오기 입구. 상태를 확인하는 동안과 실패·시간 초과(3초)·꺼짐이면 그리지 않는다.
 * 로그인은 가져오기 화면이 그 자리에서 받는다 (LoginPrompt)
 */
function NaverEntry() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!authAvailable) return;
    let alive = true;
    void (async () => {
      const token = await authDeps.getAccessToken().catch(() => null);
      const r = await placesClient.naverListStatus(token);
      if (!r.ok) console.log(`[onboarding] naver-list-status error=${r.error.code}`);
      if (alive) setVisible(naverEntryVisible(r));
    })();
    return () => {
      alive = false;
    };
  }, []);
  if (!visible) return null;
  return <Link label="네이버 지도에 모아 둔 곳이 있어요" onPress={() => router.push('/import/naver')} />;
}

function Link({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.link}>
      <Text style={styles.skipText}>{label}</Text>
    </PressableScale>
  );
}

/** 큰 글자에서는 버튼이 먼저 보이게 그림을 빼둔다 */
function Illustration({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  const { fontScale } = useWindowDimensions();
  if (fontScale > onboarding.illustrationMaxFontScale) return null;
  return (
    <View style={styles.illustration} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {children}
    </View>
  );
}

function Copy({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Reveal active order={1} style={styles.copy}>
      <Text style={styles.title} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">
        {title}
      </Text>
      {body ? (
        <Text style={styles.body} lineBreakStrategyIOS="hangul-word">
          {body}
        </Text>
      ) : null}
      {children}
    </Reveal>
  );
}

function Dots({ index }: { index: number }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View
      style={styles.dots}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${ONBOARDING_STEPS}단계 중 ${index + 1}단계`}
    >
      {Array.from({ length: ONBOARDING_STEPS }, (_, i) => (
        <View key={i} style={[styles.dot, i === index && styles.dotActive]} />
      ))}
    </View>
  );
}

/**
 * 단계가 처음 보일 때 아래에서 살짝 떠오른다. order 만큼 늦게 시작한다.
 * 동작 줄이기를 켜면 처음부터 끝 상태로 그린다.
 */
function Reveal({
  active,
  order = 0,
  style,
  children,
}: {
  active: boolean;
  order?: number;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const progress = useSharedValue(reduced ? 1 : 0);

  useEffect(() => {
    if (!active) return;
    if (reduced) {
      progress.value = 1;
      return;
    }
    progress.value = withDelay(
      order * onboarding.revealStaggerMs,
      withTiming(1, { duration: onboarding.revealMs, easing: Easing.out(Easing.cubic) }),
    );
  }, [active, reduced, order, progress]);

  const animated = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * onboarding.revealOffset }],
  }));

  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

/** 책갈피 하나: 세로 띠 + 아래 V 홈. 홈은 놓인 면의 색(notchColor)으로 덮어 그린다 */
function Ribbon({ color, notchColor }: { color: string; notchColor: string }) {
  const { width, height, notch } = onboarding.ribbon;
  const half = width / 2;
  return (
    <View style={{ width, height, backgroundColor: color }}>
      <View
        style={[
          notchBase,
          { borderLeftWidth: half, borderRightWidth: half, borderBottomWidth: notch, borderBottomColor: notchColor },
        ]}
      />
    </View>
  );
}

/** 위에서 내려와 꽂히는 책갈피 (카드 오른쪽 위) */
function DroppingRibbon({ active, order, notchColor }: { active: boolean; order: number; notchColor: string }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const progress = useSharedValue(reduced ? 1 : 0);

  useEffect(() => {
    if (!active) return;
    if (reduced) {
      progress.value = 1;
      return;
    }
    progress.value = withDelay(
      order * onboarding.revealStaggerMs,
      withTiming(1, { duration: onboarding.revealMs, easing: Easing.out(Easing.back(1.4)) }),
    );
  }, [active, reduced, order, progress]);

  const animated = useAnimatedStyle(() => ({
    opacity: Math.min(1, progress.value * 2),
    transform: [{ translateY: (progress.value - 1) * onboarding.ribbonDrop }],
  }));

  return (
    <Animated.View style={[ribbonAnchor, animated]}>
      <Ribbon color={colors.accent} notchColor={notchColor} />
    </Animated.View>
  );
}

/** 1단계: 흘러가는 세로 영상 사이에서 한 장에만 책갈피가 꽂힌다 */
function FeedIllustration({ active }: { active: boolean }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <Reveal active={active} style={styles.feedRow}>
      <View style={[styles.feedCard, styles.feedCardSide]} />
      <View style={[styles.feedCard, styles.feedCardFocus]}>
        <View style={styles.feedLines}>
          <View style={[styles.line, styles.lineLong]} />
          <View style={[styles.line, styles.lineShort]} />
        </View>
        <DroppingRibbon active={active} order={2} notchColor={colors.surface} />
      </View>
      <View style={[styles.feedCard, styles.feedCardSide]} />
    </Reveal>
  );
}

/** 2단계: 공유 시트에서 Life Curation(책갈피 아이콘)을 고른다 */
function ShareIllustration({ active }: { active: boolean }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <Reveal active={active} style={styles.sheet}>
      <View style={styles.sheetHandle} />
      <View style={styles.sheetRow}>
        <View style={styles.shareIcon} />
        <View style={[styles.shareIcon, styles.shareIconAccent]}>
          <Ribbon color={colors.textOnAccent} notchColor={colors.accent} />
        </View>
        <View style={styles.shareIcon} />
        <View style={styles.shareIcon} />
      </View>
      <View style={styles.sheetRow}>
        <View style={[styles.line, styles.sheetLabel]} />
        <Text style={styles.sheetAppName} numberOfLines={1} adjustsFontSizeToFit allowFontScaling={false}>
          Life Curation
        </Text>
        <View style={[styles.line, styles.sheetLabel]} />
        <View style={[styles.line, styles.sheetLabel]} />
      </View>
    </Reveal>
  );
}

const notchBase: ViewStyle = {
  position: 'absolute',
  left: 0,
  bottom: 0,
  width: 0,
  height: 0,
  borderLeftColor: 'transparent',
  borderRightColor: 'transparent',
};

const ribbonAnchor: ViewStyle = { position: 'absolute', top: 0, right: spacing.md };

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1 },
    container: { flex: 1, backgroundColor: c.background },
    topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: spacing.xl, paddingRight: spacing.lg },
    skip: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.sm },
    skipText: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textSecondary },
    page: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.xl },
    illustration: {
      minHeight: onboarding.illustrationHeight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    copy: { gap: spacing.md },
    title: {
      fontSize: fontSize.title,
      lineHeight: lineHeight.title,
      fontWeight: fontWeight.bold,
      color: c.textPrimary,
    },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    note: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
    link: { minHeight: size.minTouch, justifyContent: 'center', alignSelf: 'center', paddingHorizontal: spacing.lg },
    input: {
      minHeight: size.minTouch,
      borderRadius: radius.md,
      backgroundColor: c.surfaceMuted,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
    },
    error: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.danger },
    actions: { gap: spacing.sm },
    dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
    dot: { width: onboarding.dot, height: onboarding.dot, borderRadius: radius.pill, backgroundColor: c.border },
    dotActive: { width: onboarding.dotActiveWidth, backgroundColor: c.textSecondary },

    // 그림: 면은 회색, 책갈피만 코랄
    line: { height: size.skeletonLine, borderRadius: radius.sm, backgroundColor: c.surfaceMuted },
    lineLong: { width: '80%' },
    lineShort: { width: '35%' },
    feedRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    feedCard: { borderRadius: radius.md },
    feedCardSide: {
      width: onboarding.feedCard.width,
      height: onboarding.feedCard.height,
      backgroundColor: c.surfaceMuted,
    },
    feedCardFocus: {
      width: onboarding.feedCardFocus.width,
      height: onboarding.feedCardFocus.height,
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      justifyContent: 'flex-end',
      padding: spacing.sm,
    },
    feedLines: { gap: spacing.xs },
    sheet: {
      width: onboarding.sheetWidth,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.lg,
      padding: spacing.lg,
      gap: spacing.sm,
      alignItems: 'center',
    },
    sheetHandle: {
      width: onboarding.sheetHandle.width,
      height: onboarding.sheetHandle.height,
      borderRadius: radius.pill,
      backgroundColor: c.border,
      marginBottom: spacing.sm,
    },
    sheetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', alignSelf: 'stretch' },
    shareIcon: {
      width: onboarding.shareIcon,
      height: onboarding.shareIcon,
      borderRadius: radius.md,
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    shareIconAccent: { backgroundColor: c.accent, borderColor: c.accent },
    sheetLabel: { width: onboarding.shareIcon, height: spacing.sm },
    sheetAppName: {
      width: onboarding.shareIcon + spacing.lg,
      textAlign: 'center',
      fontSize: fontSize.caption,
      fontWeight: fontWeight.semibold,
      color: c.textSecondary,
    },
  });
