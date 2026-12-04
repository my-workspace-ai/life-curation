import { useCallback, useState, type ReactNode } from 'react';
import { router, useFocusEffect } from 'expo-router';
import Constants from 'expo-constants';
import { ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { BackgroundShareCard } from '@/components/BackgroundShareCard';
import { Button } from '@/components/Button';
import { DrawerNudgeSetting } from '@/components/DrawerNudgeSetting';
import { FasterSaveGuide } from '@/components/FasterSaveGuide';
import { KakaoLoginButton } from '@/components/KakaoLoginButton';
import { Message } from '@/components/Message';
import { PressableScale } from '@/components/PressableScale';
import { useIsSuperAdmin } from '@/lib/admin';
import { displayNameOf, signInWithKakao, signOut, useSession } from '@/lib/auth';
import { COLOR_SCHEME_OPTIONS, type ColorSchemePreference } from '@/lib/colorSchemePreference';
import { feedbackSent } from '@/lib/feedbackApi';
import { authAvailable } from '@/lib/supabase';
import { setColorSchemePreference, useColorSchemePreference } from '@/theme/appearance';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 화면 낭독기에 읽어 줄 선택지 이름 (세그먼트 글자는 짧게 둔다) */
const SCHEME_A11Y_LABEL: Record<ColorSchemePreference, string> = {
  system: '시스템 설정 따름',
  light: '라이트 모드',
  dark: '다크 모드',
};

/**
 * 설정 탭 (/settings): 의견 보내기 / 카카오 계정(이름·로그아웃 또는 로그인) / 관리자 링크(최고 관리자만) / 친구(둘 다 찜한 곳) / 더 빠르게 저장하기(앱을 열지 않고 저장 상태 + 안내) / 화면 모드 / 처음 안내 다시 보기 / 앱 버전.
 */
export default function SettingsScreen() {
  const styles = useThemedStyles(makeStyles);
  const [sent, setSent] = useState(false);
  useFocusEffect(useCallback(() => setSent(feedbackSent.recent()), []));
  const version = Constants.expoConfig?.version;

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      {authAvailable ? (
        <Section title="의견">
          <PressableScale feedback="row" accessibilityRole="button" accessibilityLabel={sent ? '의견 보내기, 방금 의견을 보냈어요' : '의견 보내기'} onPress={() => router.push('/feedback')} style={styles.row}>
            <View style={styles.rowTextGroup}>
              <Text style={styles.rowLabel}>의견 보내기</Text>
              {sent ? <Text style={styles.metaLabel}>방금 의견을 보냈어요</Text> : null}
            </View>
            <Text style={styles.chevron} importantForAccessibility="no" accessibilityElementsHidden>
              ›
            </Text>
          </PressableScale>
        </Section>
      ) : null}
      {authAvailable ? <AccountSection /> : null}
      {authAvailable ? (
        <Section title="친구">
          <PressableScale
            feedback="row"
            accessibilityRole="button"
            accessibilityLabel="친구, 둘 다 찜한 곳"
            accessibilityHint="친구를 연결하고 둘 다 찜한 곳을 봐요"
            onPress={() => router.push('/friends')}
            style={styles.row}
          >
            <Text style={styles.rowLabel}>둘 다 찜한 곳</Text>
            <Text style={styles.chevron} importantForAccessibility="no" accessibilityElementsHidden>
              ›
            </Text>
          </PressableScale>
        </Section>
      ) : null}
      <Section title="더 빠르게 저장하기">
        {Platform.OS === 'ios' && authAvailable ? (
          <>
            <BackgroundShareCard />
            <View style={styles.divider} />
          </>
        ) : null}
        <FasterSaveGuide />
      </Section>
      {authAvailable ? (
        <Section title="알림">
          <DrawerNudgeSetting />
        </Section>
      ) : null}
      <SchemeSection />
      <Section title="도움말">
        <PressableScale
          feedback="row"
          accessibilityRole="button"
          accessibilityLabel="처음 안내 다시 보기"
          accessibilityHint="공유로 장소를 저장하는 방법을 다시 보여 줘요"
          onPress={() => router.push('/onboarding')}
          style={styles.row}
        >
          <Text style={styles.rowLabel}>처음 안내 다시 보기</Text>
          <Text style={styles.chevron} importantForAccessibility="no" accessibilityElementsHidden>
            ›
          </Text>
        </PressableScale>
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

function SchemeSection() {
  const styles = useThemedStyles(makeStyles);
  const pref = useColorSchemePreference();
  return (
    <Section title="화면 모드">
      <View style={styles.segment} accessibilityRole="radiogroup" accessibilityLabel="화면 모드">
        {COLOR_SCHEME_OPTIONS.map((o) => {
          const active = o.value === pref;
          return (
            <PressableScale
              feedback="chip"
              key={o.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
              accessibilityLabel={SCHEME_A11Y_LABEL[o.value]}
              onPress={() => void setColorSchemePreference(o.value)}
              style={[styles.segmentItem, active && styles.segmentItemActive]}
            >
              <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{o.label}</Text>
            </PressableScale>
          );
        })}
      </View>
      <Text style={styles.metaLabel}>시스템을 고르면 기기의 라이트·다크 설정을 따라가요.</Text>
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
    segmentItem: {
      flex: 1,
      minHeight: size.minTouch,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
    },
    segmentItemActive: { backgroundColor: c.accentMuted },
    segmentText: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textSecondary },
    segmentTextActive: { fontWeight: fontWeight.semibold, color: c.accentOnMuted },
  });
