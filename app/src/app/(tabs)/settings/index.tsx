import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import Constants from 'expo-constants';
import { ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { BackgroundShareCard } from '@/components/BackgroundShareCard';
import { Button } from '@/components/Button';
import { DrawerNudgeSetting } from '@/components/DrawerNudgeSetting';
import { FasterSaveGuide } from '@/components/FasterSaveGuide';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { PressableScale } from '@/components/PressableScale';
import { useIsSuperAdmin } from '@/lib/admin';
import { hasCarStore, useHasCar } from '@/lib/carPreferenceStore';
import { displayNameOf, signInWithKakao, signOut, useSession } from '@/lib/auth';
import { COLOR_SCHEME_OPTIONS, type ColorSchemePreference } from '@/lib/colorSchemePreference';
import { feedbackSent } from '@/lib/feedbackApi';
import { authAvailable } from '@/lib/supabase';
import { setColorSchemePreference, useColorSchemePreference } from '@/theme/appearance';
import { fontSize, fontWeight, lineHeight, radius, segmentControl, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 화면 낭독기에 읽어 줄 선택지 이름 (세그먼트 글자는 짧게 둔다) */
const SCHEME_A11Y_LABEL: Record<ColorSchemePreference, string> = {
  system: '시스템 설정 따름',
  light: '라이트 모드',
  dark: '다크 모드',
};

/**
 * 설정 탭 (/settings): 계정(이름·로그아웃 또는 로그인) / 관리자 링크(최고 관리자만) / 저장 방법(앱을 열지 않고 저장, 접힌 빠른 저장 안내, 네이버 지도 가져오기) / 알림 / 코스(차로 다니는지) / 화면 모드 / 도움말(처음 안내, 의견 보내기) / 앱 버전.
 * 친구는 "같이 가기" 탭으로 옮겼다 (docs/product/ux-simplify.md 3-4절).
 */
export default function SettingsScreen() {
  const styles = useThemedStyles(makeStyles);
  const [sent, setSent] = useState(false);
  useFocusEffect(useCallback(() => setSent(feedbackSent.recent()), []));
  const version = Constants.expoConfig?.version;
  // 홈의 "더 빠르게 저장하는 방법"에서 오면 안내를 펼친 채로 보여 준다
  const { guide } = useLocalSearchParams<{ guide?: string }>();
  const [guideOpen, setGuideOpen] = useState(guide === '1');
  useEffect(() => {
    if (guide === '1') setGuideOpen(true);
  }, [guide]);

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      {authAvailable ? <AccountSection /> : null}
      <Section title="저장 방법">
        {Platform.OS === 'ios' && authAvailable ? (
          <>
            <BackgroundShareCard />
            <View style={styles.divider} />
          </>
        ) : null}
        <Row label="더 빠르게 저장하는 방법" hint="공유 목록 즐겨찾기, 링크 복사, 단축어 사용법" expanded={guideOpen} onPress={() => setGuideOpen((v) => !v)} />
        {guideOpen ? <FasterSaveGuide /> : null}
        {authAvailable ? (
          <>
            <View style={styles.divider} />
            <Row label="네이버 지도에서 가져오기" hint="네이버 지도에 저장한 리스트를 내 장소로 옮겨요" onPress={() => router.push('/import/naver')} />
          </>
        ) : null}
      </Section>
      {authAvailable ? (
        <Section title="알림">
          <DrawerNudgeSetting />
        </Section>
      ) : null}
      {authAvailable ? <CarSection /> : null}
      <SchemeSection />
      <Section title="도움말">
        <Row label="처음 안내 다시 보기" hint="공유로 장소를 저장하는 방법을 다시 보여 줘요" onPress={() => router.push('/onboarding')} />
        {authAvailable ? (
          <>
            <View style={styles.divider} />
            <Row label="의견 보내기" meta={sent ? '방금 의견을 보냈어요' : undefined} onPress={() => router.push('/feedback')} />
          </>
        ) : null}
      </Section>
      {version ? (
        <Section title="앱 정보">
          <View style={styles.row} accessible accessibilityLabel={`앱 버전 ${version}`}>
            <Text style={styles.rowLabel}>버전</Text>
            <Text style={styles.rowValue}>{version}</Text>
          </View>
        </Section>
      ) : null}
    </ScrollView>
  );
}

/** 누르면 다른 화면으로 가거나(›) 아래를 펼치는(expanded 지정 시) 한 줄 */
function Row({ label, hint, meta, expanded, onPress }: { label: string; hint?: string; meta?: string; expanded?: boolean; onPress: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const toggle = expanded !== undefined;
  return (
    <PressableScale
      feedback="row"
      accessibilityRole="button"
      accessibilityLabel={meta ? `${label}, ${meta}` : label}
      accessibilityHint={hint}
      accessibilityState={toggle ? { expanded } : undefined}
      onPress={onPress}
      style={styles.row}
    >
      <View style={styles.rowTextGroup}>
        <Text style={styles.rowLabel}>{label}</Text>
        {meta ? <Text style={styles.metaLabel}>{meta}</Text> : null}
      </View>
      <Text style={styles.chevron} importantForAccessibility="no" accessibilityElementsHidden>
        {toggle ? (expanded ? '⌃' : '⌄') : '›'}
      </Text>
    </PressableScale>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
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

function AccountSection() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  // 최고 관리자에게만 "관리자" 링크를 보인다 (데이터 권한은 DB 함수가 따로 검사)
  const isAdmin = useIsSuperAdmin(session);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await signInWithKakao();
      if (!r.ok && !r.cancelled) setError(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onSignOut = () => {
    Alert.alert('로그아웃할까요?', '저장한 장소는 다시 로그인하면 볼 수 있어요.', [
      { text: '취소', style: 'cancel' },
      { text: '로그아웃', style: 'destructive', onPress: () => void signOut() },
    ]);
  };

  return (
    <>
      <Section title="계정">
        {session === undefined ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
        ) : session ? (
          <>
            <View style={styles.account}>
              <Text style={styles.metaLabel}>카카오 계정</Text>
              <Text style={styles.userName} numberOfLines={1}>
                {displayNameOf(session)}
              </Text>
            </View>
            <Button label="로그아웃" variant="secondary" onPress={onSignOut} />
          </>
        ) : (
          <>
            <Text style={styles.muted}>카카오로 로그인하면 공유해서 분석한 게시물과 장소가 자동으로 저장돼요.</Text>
            <KakaoLoginButton onPress={onLogin} loading={busy} />
          </>
        )}
      </Section>
      {error ? <Message tone="error" title="로그인하지 못했어요" body={error} /> : null}
      {session && isAdmin === true ? (
        <Section title="관리">
          <PressableScale
            feedback="row"
            accessibilityRole="button"
            accessibilityLabel="관리자 화면 열기"
            onPress={() => router.push('/admin')}
            style={styles.row}
          >
            <Text style={styles.rowLabel}>관리자 화면</Text>
            <Text style={styles.chevron} importantForAccessibility="no" accessibilityElementsHidden>
              ›
            </Text>
          </PressableScale>
        </Section>
      ) : null}
    </>
  );
}

type SegmentOption = { key: string; label: string; a11y: string; active: boolean; onPress: () => void };

/**
 * 설정의 선택 칸 (라디오 묶음). 글자는 단어 단위로 줄바꿈하고 가운데 맞춘다.
 * 접근성 큰 글씨(segmentControl.stackFontScale 이상)면 칸을 세로로 쌓아 단어가 끊기지 않게 한다.
 */
function Segment({ label, options }: { label: string; options: readonly SegmentOption[] }) {
  const styles = useThemedStyles(makeStyles);
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale >= segmentControl.stackFontScale;
  return (
    <View style={[styles.segment, stacked && styles.segmentStacked]} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => (
        <PressableScale
          feedback="chip"
          key={o.key}
          accessibilityRole="radio"
          accessibilityState={{ checked: o.active }}
          accessibilityLabel={o.a11y}
          onPress={o.onPress}
          style={[styles.segmentItem, stacked && styles.segmentItemStacked, o.active && styles.segmentItemActive]}
        >
          <Text style={[styles.segmentText, o.active && styles.segmentTextActive]} lineBreakStrategyIOS="hangul-word">
            {o.label}
          </Text>
        </PressableScale>
      ))}
    </View>
  );
}

const CAR_OPTIONS: readonly { value: boolean; label: string; a11y: string }[] = [
  { value: true, label: '차로 다녀요', a11y: '차로 다녀요' },
  { value: false, label: '차 없이 다녀요', a11y: '차 없이 다녀요' },
];

/** 코스 만들기에서 한 번 물은 "차로 다니세요?"의 답. 기본 이동수단과 투표 코스 초안을 정한다 */
function CarSection() {
  const styles = useThemedStyles(makeStyles);
  const hasCar = useHasCar();
  return (
    <Section title="코스">
      <Segment
        label="차로 다니는지"
        options={CAR_OPTIONS.map((o) => ({ key: String(o.value), label: o.label, a11y: o.a11y, active: hasCar === o.value, onPress: () => void hasCarStore.set(o.value) }))}
      />
      <Text style={styles.metaLabel} lineBreakStrategyIOS="hangul-word">차로 다니면 코스를 차 기준으로 짜고 주차장도 함께 보여 줘요.</Text>
    </Section>
  );
}

function SchemeSection() {
  const styles = useThemedStyles(makeStyles);
  const pref = useColorSchemePreference();
  return (
    <Section title="화면 모드">
      <Segment
        label="화면 모드"
        options={COLOR_SCHEME_OPTIONS.map((o) => ({
          key: o.value,
          label: o.label,
          a11y: SCHEME_A11Y_LABEL[o.value],
          active: o.value === pref,
          onPress: () => void setColorSchemePreference(o.value),
        }))}
      />
      <Text style={styles.metaLabel} lineBreakStrategyIOS="hangul-word">시스템을 고르면 기기의 라이트·다크 설정을 따라가요.</Text>
    </Section>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.xl },
    section: { gap: spacing.sm },
    sectionTitle: {
      fontSize: fontSize.caption,
      fontWeight: fontWeight.semibold,
      color: c.textTertiary,
      paddingHorizontal: spacing.xs,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.md,
    },
    account: { gap: spacing.xs },
    metaLabel: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
    userName: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    row: {
      minHeight: size.minTouch,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    rowTextGroup: { flex: 1 },
    rowLabel: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    rowValue: { fontSize: fontSize.body, color: c.textSecondary },
    chevron: { fontSize: fontSize.bodyLarge, color: c.textTertiary },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border },
    segment: {
      flexDirection: 'row',
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      padding: spacing.xs,
      gap: spacing.xs,
    },
    segmentStacked: { flexDirection: 'column' },
    segmentItem: {
      flex: 1,
      minHeight: size.minTouch,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    segmentItemStacked: { flex: 0, alignSelf: 'stretch' },
    segmentItemActive: { backgroundColor: c.accentMuted },
    segmentText: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textSecondary, textAlign: 'center' },
    segmentTextActive: { fontWeight: fontWeight.semibold, color: c.accentOnMuted },
  });
