import { useEffect, useRef, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import {
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type ViewStyle,
} from 'react-native';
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
import { PressableScale } from '@/components/PressableScale';
import { ONBOARDING_PAGE_COUNT, pageIndexFromOffset, sampleAnalyzePath } from '@/lib/onboarding';
import { markOnboardingDone } from '@/lib/onboardingStorage';
import { fontSize, fontWeight, lineHeight, onboarding, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 첫 실행 안내 (/onboarding, 루트 Stack 의 fullScreenModal).
 * 1장 약속(책갈피) → 2장 저장 방법(공유·복사 링크·단축어) → 3장 예시 영상으로 바로 해 보기.
 * 가로로 넘기거나 "다음"으로 넘긴다. "건너뛰기"·"나중에"·"해 보기" 모두 완료 플래그를 저장한다.
 * 설정 탭의 "처음 안내 다시 보기"로도 연다.
 */
export default function OnboardingScreen() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [index, setIndex] = useState(0);
  // 한 번이라도 펼친 장은 등장 모션을 다시 하지 않는다
  const [seen, setSeen] = useState<number>(0);
  const last = ONBOARDING_PAGE_COUNT - 1;
  const leaving = useRef(false);

  useEffect(() => {
    setSeen((s) => Math.max(s, index));
  }, [index]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = pageIndexFromOffset(e.nativeEvent.contentOffset.x, width);
    if (next !== index) setIndex(next);
  };

  const goTo = (i: number) => {
    scrollRef.current?.scrollTo({ x: i * width, animated: true });
    setIndex(i);
  };

  /** 안내를 닫는다. next 가 있으면 닫은 뒤 그 화면을 연다 */
  const finish = (next?: string) => {
    if (leaving.current) return;
    leaving.current = true;
    void markOnboardingDone();
    if (router.canGoBack()) router.back();
    else router.replace('/');
    if (next) router.push(next);
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top, paddingBottom: insets.bottom + spacing.lg }]}>
      <View style={styles.topBar}>
        <PressableScale
          feedback="link"
          accessibilityRole="button"
          accessibilityLabel="안내 건너뛰기"
          accessibilityHint="안내를 닫고 홈으로 가요"
          hitSlop={spacing.sm}
          onPress={() => finish()}
          style={styles.skip}
        >
          <Text style={styles.skipText}>건너뛰기</Text>
        </PressableScale>
      </View>

      <ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.flex}
      >
        <Page width={width}>
          <Illustration>
            <FeedIllustration active={seen >= 0} />
          </Illustration>
          <Copy
            active={seen >= 0}
            title="피드에서 스친 장소를 책갈피처럼 꽂아 둬요"
            body="영상 속 가게 이름과 주소를 정리해 내 장소에 모아 둘게요. 마음 놓고 다음 영상으로 넘기세요."
          />
        </Page>

        <Page width={width}>
          <Illustration>
            <ShareIllustration active={seen >= 1} />
          </Illustration>
          <Copy active={seen >= 1} title="공유 한 번이면 돼요">
            <Step n={1} text="영상 앱에서 공유를 누르고 Life Curation을 고르세요." />
            <Step n={2} text="링크를 복사한 뒤 앱을 열어도 돼요. 홈에 복사한 링크 카드가 떠요." />
            <Text style={styles.note}>단축어로 더 빠르게 저장하는 방법은 설정의 '더 빠르게 저장하기'에 있어요.</Text>
          </Copy>
        </Page>

        <Page width={width}>
          <Illustration>
            <PlaceIllustration active={seen >= 2} />
          </Illustration>
          <Copy
            active={seen >= 2}
            title="지금 한 번 해 볼까요"
            body="부산 가게를 소개한 릴스로 장소를 찾아볼게요. 몇 초면 끝나요."
          />
        </Page>
      </ScrollView>

      <View style={styles.footer}>
        <Dots index={index} />
        {index < last ? (
          <Button
            label="다음"
            variant="secondary"
            onPress={() => goTo(index + 1)}
            accessibilityHint={`${index + 2}번째 안내로 넘어가요`}
          />
        ) : (
          <View style={styles.actions}>
            <Button
              label="예시 영상으로 해 보기"
              onPress={() => finish(sampleAnalyzePath())}
              accessibilityHint="부산 가게를 소개한 릴스에서 장소를 찾아요"
            />
            <Button label="나중에" variant="secondary" onPress={() => finish()} accessibilityHint="안내를 닫아요" />
          </View>
        )}
      </View>
    </View>
  );
}

function Page({ width, children }: { width: number; children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  // 큰 글씨 설정에서도 잘리지 않게 장마다 세로로 스크롤된다
  return (
    <ScrollView style={{ width }} contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
      {children}
    </ScrollView>
  );
}

function Illustration({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.illustration} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {children}
    </View>
  );
}

function Copy({ active, title, body, children }: { active: boolean; title: string; body?: string; children?: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Reveal active={active} order={1} style={styles.copy}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      {body ? <Text style={styles.body}>{body}</Text> : null}
      {children}
    </Reveal>
  );
}

function Step({ n, text }: { n: number; text: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.step} accessible accessibilityLabel={`${n}. ${text}`}>
      <View style={styles.stepBadge}>
        <Text style={styles.stepBadgeText}>{n}</Text>
      </View>
      <Text style={styles.stepText}>{text}</Text>
    </View>
  );
}

function Dots({ index }: { index: number }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View
      style={styles.dots}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`안내 ${ONBOARDING_PAGE_COUNT}장 중 ${index + 1}장`}
    >
      {Array.from({ length: ONBOARDING_PAGE_COUNT }, (_, i) => (
        <View key={i} style={[styles.dot, i === index && styles.dotActive]} />
      ))}
    </View>
  );
}

/**
 * 장이 처음 펼쳐질 때 아래에서 살짝 떠오른다. order 만큼 늦게 시작한다.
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

/** 1장: 흘러가는 세로 영상 사이에서 한 장에만 책갈피가 꽂힌다 */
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

/** 2장: 공유 시트에서 Life Curation(책갈피 아이콘)을 고른다 */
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

/** 3장: 정리된 장소 카드 (썸네일 + 번호 + 이름·주소 줄) */
function PlaceIllustration({ active }: { active: boolean }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <Reveal active={active} style={styles.placeCard}>
      <View style={styles.placeThumb} />
      <View style={styles.placeBody}>
        <View style={styles.indexBadge}>
          <Text style={styles.indexBadgeText}>1</Text>
        </View>
        <View style={[styles.line, styles.lineLong]} />
        <View style={[styles.line, styles.lineMedium]} />
        <View style={[styles.line, styles.lineShort]} />
      </View>
      <DroppingRibbon active={active} order={2} notchColor={colors.surface} />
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
    topBar: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: spacing.lg },
    skip: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.sm },
    skipText: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textSecondary },
    page: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.xxl },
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
    step: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
    stepBadge: {
      width: size.indexBadge,
      height: size.indexBadge,
      borderRadius: radius.pill,
      backgroundColor: c.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepBadgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    stepText: { flex: 1, fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textPrimary },
    footer: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, gap: spacing.lg },
    actions: { gap: spacing.sm },
    dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
    dot: { width: onboarding.dot, height: onboarding.dot, borderRadius: radius.pill, backgroundColor: c.border },
    dotActive: { width: onboarding.dotActiveWidth, backgroundColor: c.textSecondary },

    // 그림: 면은 회색, 책갈피만 코랄
    line: { height: size.skeletonLine, borderRadius: radius.sm, backgroundColor: c.surfaceMuted },
    lineLong: { width: '80%' },
    lineMedium: { width: '55%' },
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
      width: onboarding.placeCardWidth,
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
    placeCard: {
      width: onboarding.placeCardWidth,
      flexDirection: 'row',
      gap: spacing.md,
      padding: spacing.md,
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    placeThumb: {
      width: onboarding.placeThumb.width,
      height: onboarding.placeThumb.height,
      borderRadius: radius.sm,
      backgroundColor: c.surfaceMuted,
    },
    placeBody: { flex: 1, gap: spacing.sm, justifyContent: 'center' },
    indexBadge: {
      width: size.indexBadge,
      height: size.indexBadge,
      borderRadius: radius.pill,
      backgroundColor: c.accentMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    indexBadgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.accentOnMuted },
  });
