import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useIncomingShare } from 'expo-sharing';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Caption } from '@/components/Caption';
import { Message } from '@/components/Message';
import { PlaceCard } from '@/components/PlaceCard';
import { PlatformBadge } from '@/components/PlatformBadge';
import { Thumbnail } from '@/components/Thumbnail';
import { analyze, describeFailure, PLATFORM_LABEL, TIMEOUT_MS, type AnalyzeOutcome, type AnalyzeSuccess } from '@/lib/analyzeClient';
import { authDeps } from '@/lib/auth';
import { analyzeWithAuth } from '@/lib/analyzeWithAuth';
import { extractUrlFromPayloads } from '@/lib/extractUrl';
import { withNetworkRetry } from '@/lib/networkRetry';
import { saveNoticeOf, type SaveNotice } from '@/lib/saveNotice';
import { authAvailable } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, size, skeletonWidth, spacing, timing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 공유 수신 화면.
 * - 다른 앱에서 공유 → +native-intent.ts 가 /handle-share?shareAt=... 로 라우팅 → useIncomingShare 로 payload 수신
 * - 화면이 떠 있는 동안 새 공유가 오면(shareAt 변경 또는 앱 복귀) payload 를 다시 읽어 새 URL 로 재분석
 * - 홈의 테스트 입력 → ?url= 파라미터로 진입
 * - 로그인 상태면 사용자 토큰으로 호출 → 백엔드가 자동 저장 (AUTH_INVALID 처리는 analyzeWithAuth.ts)
 */
export default function HandleShare() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const params = useLocalSearchParams<{ url?: string; shareAt?: string }>();
  const { sharedPayloads, clearSharedPayloads, refreshSharePayloads } = useIncomingShare();

  const [targetUrl, setTargetUrl] = useState<string | null>(null);
  const [noUrlFound, setNoUrlFound] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [outcome, setOutcome] = useState<AnalyzeOutcome | null>(null);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const lastPayloadKey = useRef<string | null>(null);
  const currentUrl = useRef<string | null>(null);

  /** 새 URL 이면 분석 대상으로, 지금 분석 중이거나 방금 분석한 URL 이면 무시 */
  const acceptUrl = (url: string, source: string) => {
    if (url === currentUrl.current) {
      console.log(`[handle-share] skip duplicate url=${url} (${source})`);
      return;
    }
    console.log(`[handle-share] url=${url} (${source})`);
    currentUrl.current = url;
    setNoUrlFound(false);
    setTargetUrl(url);
  };

  // 홈에서 직접 입력한 URL
  useEffect(() => {
    if (typeof params.url === 'string' && params.url) acceptUrl(params.url, 'manual');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.url]);

  // 다른 앱에서 공유된 payload
  useEffect(() => {
    if (!sharedPayloads || sharedPayloads.length === 0) return;
    const key = JSON.stringify(sharedPayloads);
    if (key === lastPayloadKey.current) return; // 같은 payload 를 두 번 처리하지 않음
    lastPayloadKey.current = key;
    console.log('[handle-share] payloads=' + key);
    const url = extractUrlFromPayloads(sharedPayloads);
    if (url) {
      acceptUrl(url, 'share');
    } else {
      console.log('[handle-share] error=NO_URL_IN_PAYLOAD');
      currentUrl.current = null;
      setTargetUrl(null);
      setOutcome(null);
      setNoUrlFound(true);
    }
    // 같은 공유가 화면 재진입 시 다시 처리되지 않도록 비운다
    clearSharedPayloads();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedPayloads, clearSharedPayloads]);

  // 화면이 떠 있는 상태에서 새 공유가 들어온 경우: 딥링크 파라미터 변경 / 앱 복귀 시 payload 다시 읽기
  useEffect(() => {
    if (params.shareAt) refreshSharePayloads();
  }, [params.shareAt, refreshSharePayloads]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshSharePayloads();
    });
    return () => sub.remove();
  }, [refreshSharePayloads]);

  // 분석 호출 (새 URL 이 오면 이전 요청 결과는 버린다)
  useEffect(() => {
    if (!targetUrl) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setOutcome(null);
    setNotice(null);
    analyzeWithAuth(targetUrl, { analyze: withNetworkRetry(analyze), ...authDeps }).then(({ outcome: res, authed, signedOut }) => {
      if (cancelled) return;
      console.log(`[analyze] user=${authed ? 'authed' : 'anon'}${signedOut ? ' (signed out after AUTH_INVALID)' : ''}`);
      if (res.ok) {
        console.log(`[analyze] platform=${res.platform} url=${res.sourceUrl}`);
        console.log('[analyze] places=' + JSON.stringify(res.places));
        console.log('[analyze] saved=' + JSON.stringify(res.saved));
        setNotice(saveNoticeOf(res.saved, { authed, signedOut, authAvailable }));
      } else {
        console.log(`[analyze] error=${res.error.code} message=${res.error.message}`);
      }
      setOutcome(res);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [targetUrl, attempt]);

  const failure = outcome && !outcome.ok ? describeFailure(outcome) : null;
  const httpStatus =
    outcome && !outcome.ok && 'httpStatus' in outcome.error ? outcome.error.httpStatus : undefined;
  if (failure) console.log(`[handle-share] failure detail=${failure.message}`);

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      {loading ? (
        <AnalyzingView />
      ) : outcome?.ok ? (
        <ResultList data={outcome} notice={notice} />
      ) : failure ? (
        <Message
          tone="error"
          title={failure.title}
          body={failure.hint}
          meta={`오류 코드 ${failure.code}${httpStatus ? ` · HTTP ${httpStatus}` : ''}`}
        />
      ) : noUrlFound ? (
        <Message tone="error" title="공유된 내용에서 링크를 찾지 못했어요" body="영상 앱의 공유 버튼에서 다시 공유해 주세요." />
      ) : (
        <Message title="공유된 링크를 기다리고 있어요" body="영상 앱에서 공유 버튼을 누르고 Life Curation을 선택하세요." />
      )}

      {loading ? null : (
        <View style={styles.actions}>
          {failure?.retryable && targetUrl ? <Button label="다시 시도" onPress={() => setAttempt((n) => n + 1)} /> : null}
          <Button label="다른 영상 분석하기" variant="secondary" onPress={() => router.replace('/')} />
        </View>
      )}
    </ScrollView>
  );
}

const ANALYZE_STEPS = ['링크 확인', '캡션 읽기', '장소 찾기'] as const;

/**
 * 분석 대기: 진행 단계 + 결과 카드 모양의 스켈레톤.
 * 서버는 단계별 진행을 알려 주지 않으므로 일정 간격으로 다음 단계를 보여 주고 마지막 단계에서 멈춘다.
 */
function AnalyzingView() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (step >= ANALYZE_STEPS.length - 1) return;
    const t = setTimeout(() => setStep((n) => n + 1), timing.analyzeStepMs);
    return () => clearTimeout(t);
  }, [step]);

  return (
    <View style={styles.list}>
      <Card>
        <View style={styles.loadingHeader}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.loadingTitle} accessibilityRole="header">
            장소를 찾고 있어요
          </Text>
        </View>
        <View style={styles.steps}>
          {ANALYZE_STEPS.map((label, i) => {
            const state = i < step ? 'done' : i === step ? 'current' : 'todo';
            return (
              <View key={label} style={styles.stepRow}>
                <View style={[styles.stepDot, state === 'todo' ? styles.stepDotTodo : styles.stepDotActive]} />
                <Text
                  style={state === 'todo' ? styles.stepTextTodo : styles.stepText}
                  accessibilityLiveRegion={state === 'current' ? 'polite' : 'none'}
                  accessibilityLabel={`${label}, ${state === 'done' ? '완료' : state === 'current' ? '진행 중' : '대기'}`}
                >
                  {label}
                </Text>
              </View>
            );
          })}
        </View>
        <Text style={styles.muted}>{`최대 ${TIMEOUT_MS / 1000}초 걸릴 수 있어요. 화면을 닫지 말고 기다려 주세요.`}</Text>
      </Card>
      <SkeletonCard />
    </View>
  );
}

function SkeletonCard() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Card style={styles.skeletonCard}>
        <View style={[styles.skeletonLine, { width: skeletonWidth.medium }]} />
        <View style={[styles.skeletonLine, { width: skeletonWidth.long }]} />
        <View style={[styles.skeletonLine, { width: skeletonWidth.short }]} />
      </Card>
    </View>
  );
}

/** 저장 상태 한 줄. 비로그인이면 My Page(로그인) 이동 버튼 */
function SaveNoticeRow({ notice }: { notice: SaveNotice }) {
  const styles = useThemedStyles(makeStyles);
  const ok = notice.kind === 'saved' || notice.kind === 'existing';
  const icon = ok ? '✓' : notice.kind === 'failed' ? '!' : 'i';
  const iconTone = ok ? styles.noticeTextSuccess : notice.kind === 'failed' ? styles.noticeTextError : styles.noticeTextNeutral;
  return (
    <View style={styles.notice} accessibilityRole={notice.kind === 'failed' ? 'alert' : 'summary'}>
      <View style={styles.noticeRow}>
        <View style={styles.noticeIcon} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Text style={[styles.noticeIconText, iconTone]}>{icon}</Text>
        </View>
        <Text style={styles.noticeText}>{notice.text}</Text>
        {ok ? (
          <Pressable accessibilityRole="link" onPress={() => router.push('/my')} style={styles.noticeLink}>
            <Text style={styles.link}>내 장소 보기</Text>
          </Pressable>
        ) : null}
      </View>
      {notice.kind === 'login' ? (
        <Button label="카카오로 로그인하고 저장하기" variant="secondary" onPress={() => router.push('/my')} />
      ) : null}
    </View>
  );
}

/** 요약 카드(장소 수·썸네일·플랫폼·저장 상태·캡션) + 장소 카드들 */
function ResultList({ data, notice }: { data: AnalyzeSuccess; notice: SaveNotice | null }) {
  const styles = useThemedStyles(makeStyles);
  const { places } = data;
  const numbered = places.length > 1;

  return (
    <View style={styles.list}>
      <SummaryCard data={data} notice={notice} />
      {places.length === 0 ? (
        <Message title="캡션에서 장소를 찾지 못했어요" body="가게 이름이 캡션이 아닌 영상·사진 속에만 있으면 찾지 못할 수 있어요." />
      ) : (
        places.map((p, i) => <PlaceCard key={`${i}-${p.place_name}`} place={p} index={numbered ? i + 1 : null} />)
      )}
    </View>
  );
}

function SummaryCard({ data, notice }: { data: AnalyzeSuccess; notice: SaveNotice | null }) {
  const styles = useThemedStyles(makeStyles);
  const { platform, places, caption, thumbnailUrl, sourceUrl } = data;
  const platformLabel = PLATFORM_LABEL[platform] ?? platform;

  const openSource = () => {
    Linking.openURL(sourceUrl).catch((e) => console.log(`[handle-share] source open failed: ${String(e)}`));
  };

  return (
    <Card>
      <View style={styles.sourceRow}>
        <Thumbnail uri={thumbnailUrl} label={`${platformLabel} 게시물 썸네일`} />
        <View style={styles.sourceInfo}>
          <PlatformBadge platform={platform} />
          <Text style={styles.summaryTitle} accessibilityRole="header">
            {places.length > 0 ? `장소 ${places.length}곳을 찾았어요` : '장소를 찾지 못했어요'}
          </Text>
          {sourceUrl ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`${platformLabel} 원본 영상 열기`}
              onPress={openSource}
              style={styles.sourceLink}
            >
              <Text style={styles.link}>원본 영상 열기</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {notice ? <SaveNoticeRow notice={notice} /> : null}
      <Caption text={caption} />
    </Card>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.lg },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    list: { gap: spacing.lg },
    loadingHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    loadingTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    steps: { gap: spacing.sm },
    stepRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    stepDot: { width: size.stepDot, height: size.stepDot, borderRadius: radius.pill },
    stepDotActive: { backgroundColor: c.accent },
    stepDotTodo: { backgroundColor: c.border },
    stepText: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    stepTextTodo: { fontSize: fontSize.body, color: c.textTertiary },
    skeletonCard: { gap: spacing.md },
    skeletonLine: { height: size.skeletonLine, borderRadius: radius.sm, backgroundColor: c.surfaceMuted },
    notice: {
      borderRadius: radius.md,
      backgroundColor: c.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      gap: spacing.sm,
    },
    noticeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: size.minTouch },
    noticeIcon: {
      width: size.statusIcon,
      height: size.statusIcon,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surface,
    },
    noticeIconText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold },
    noticeTextSuccess: { color: c.success },
    noticeTextError: { color: c.danger },
    noticeTextNeutral: { color: c.textSecondary },
    noticeText: { flex: 1, fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    noticeLink: { minHeight: size.minTouch, justifyContent: 'center' },
    sourceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    sourceInfo: { flex: 1, gap: spacing.xs, alignItems: 'flex-start' },
    summaryTitle: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    sourceLink: { minHeight: size.minTouch, justifyContent: 'center' },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.accentText },
    actions: { gap: spacing.sm },
  });
