import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated';
import { useIncomingShare } from 'expo-sharing';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { BackgroundShareCard } from '@/components/BackgroundShareCard';
import { SaveBookmark, staggeredEntering } from '@/components/Bookmark';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { FriendLogin } from '@/components/friends/FriendLogin';
import { SavedOverlapCard } from '@/components/friends/FriendNotice';
import { ForgottenReminderCard } from '@/components/ForgottenReminderCard';
import { Caption } from '@/components/Caption';
import { Message } from '@/components/Message';
import { PlaceGroup } from '@/components/PlaceGroup';
import { PlatformBadge } from '@/components/PlatformBadge';
import { PressableScale } from '@/components/PressableScale';
import { Thumbnail } from '@/components/Thumbnail';
import { devLog } from '@/lib/devLog';
import { analyze, describeFailure, PLATFORM_LABEL, TIMEOUT_MS, type AnalyzeOutcome, type AnalyzeSuccess } from '@/lib/analyzeClient';
import { authDeps, signInWithKakao, useSession } from '@/lib/auth';
import { rememberAnalyzedLink } from '@/lib/clipboardLink';
import { analyzeWithAuth } from '@/lib/analyzeWithAuth';
import { LINK_SOURCE, shortLinkLabel } from '@/lib/analyzeDeepLink';
import { alertFailure, haptic } from '@/lib/haptics';
import { OPEN_ALL_MAX } from '@/lib/placeList';
import { putWizardStep, wizardActive } from '@/lib/onboardingFlow';
import { loadSavedPosts, takeOutPost } from '@/lib/drawerClient';
import { refreshDrawerNudges } from '@/lib/drawerNudgeSync';
import { extractUrlFromPayloads } from '@/lib/extractUrl';
import { isKakaoMapLink, isNaverMapLink } from '@/lib/naverList';
import { loadForgottenReminder, type ForgottenReminder } from '@/lib/forgottenReminder';
import { markReminderShown } from '@/lib/reminderLogStorage';
import { absorbShareReminderUsage, syncShareReminders } from '@/lib/shareReminderSync';
import { withNetworkRetry } from '@/lib/networkRetry';
import { formatSavedDate, type SavedPlace } from '@/lib/myPosts';
import { alreadySaved, type AlreadySaved } from '@/lib/samePlace';
import { saveNoticeOf, type SaveNotice } from '@/lib/saveNotice';
import { authAvailable } from '@/lib/supabase';
import { bookmark, fontSize, fontWeight, lineHeight, momentMotion, radius, size, skeletonWidth, spacing, timing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 공유 수신 화면.
 * - 다른 앱에서 공유 → +native-intent.ts 가 /handle-share?shareAt=... 로 라우팅 → useIncomingShare 로 payload 수신
 * - 화면이 떠 있는 동안 새 공유가 오면(shareAt 변경 또는 앱 복귀) payload 를 다시 읽어 새 URL 로 재분석
 * - 홈의 테스트 입력·복사한 링크 카드 → ?url= 파라미터로 진입, 바로 분석
 * - 단축어 딥링크(lifecuration://analyze) → ?url=&source=link 로 진입. 웹페이지·다른 앱도 이 링크를 열 수 있으므로
 *   바로 분석하지 않고 확인 카드("장소 찾기")를 누른 뒤에 분석한다 (사용자 모르게 저장·비용이 생기지 않게)
 * - 네이버 지도 링크(naver.me·map.naver.com)는 분석하지 않고 /import/naver 로 바꿔 연다
 * - 로그인 상태면 사용자 토큰으로 호출 → 백엔드가 자동 저장 (AUTH_INVALID 처리는 analyzeWithAuth.ts)
 * - 홈·내 장소로 갈 때는 dismissTo 로 아래에 깔린 탭으로 돌아간다 (push 하면 탭 묶음이 하나 더 쌓인다)
 * - 저장 순간: 새로 저장했으면 요약 카드에 책갈피가 꽂히고 "기억해 둘게요" + 성공 햅틱, 이미 저장한 게시물이면 옅은 책갈피만.
 *   장소 카드는 차례로 떠오른다. iOS '동작 줄이기'면 Reanimated 가 움직임을 건너뛴다
 * - 새로 저장했으면 잊은 장소 한 곳을 리마인드 카드로 함께 보여 준다 ("하나 저장하면, 잊은 하나가 돌아온다").
 *   후보가 없거나 비로그인이면 그리지 않는다. 보여 주면 노출 기록을 남기고, 공유 완료 알림용 후보도 새로 써 둔다
 */
export default function HandleShare() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const params = useLocalSearchParams<{ url?: string; shareAt?: string; source?: string; linkAt?: string }>();
  const { sharedPayloads, clearSharedPayloads, refreshSharePayloads } = useIncomingShare();

  const [targetUrl, setTargetUrl] = useState<string | null>(null);
  // 딥링크로 들어와 확인을 기다리는 링크
  const [confirmUrl, setConfirmUrl] = useState<string | null>(null);
  const [noUrlFound, setNoUrlFound] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [outcome, setOutcome] = useState<AnalyzeOutcome | null>(null);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  /** 방금 저장한 장소 가운데 다른 영상에서 이미 저장한 곳 */
  const [again, setAgain] = useState<AlreadySaved<SavedPlace>[]>([]);
  const userId = useSession()?.user.id ?? null;
  const [reminder, setReminder] = useState<ForgottenReminder | null>(null);
  const lastPayloadKey = useRef<string | null>(null);
  const currentUrl = useRef<string | null>(null);
  const canRetry = useRef(false);
  canRetry.current = !loading && ((outcome !== null && !outcome.ok) || notice?.kind === 'failed');
  /** 첫 실행 마법사 위에서 열렸는지. 저장하고 나면 마법사의 다음 단계로 이어 간다 */
  const [wizard] = useState(wizardActive);
  const saved = notice?.kind === 'saved' || notice?.kind === 'existing';

  const nextStep = () => {
    putWizardStep(2);
    router.dismissTo('/onboarding');
  };

  /** 새 URL 이면 분석 대상으로, 지금 분석 중이거나 방금 분석한 URL 이면 무시 */
  const acceptUrl = (url: string, source: string) => {
    // 네이버 지도 링크는 분석하지 않고 리스트 가져오기 화면으로 바꿔 연다 (계약 "네이버 지도 리스트 가져오기").
    // 카카오맵 링크도 같은 화면으로 보내 가져올 수 없다는 안내를 보여 준다
    if (isNaverMapLink(url) || isKakaoMapLink(url)) {
      devLog(`[handle-share] naver list url=${url} (${source})`);
      router.replace({ pathname: '/import/naver', params: { url, at: String(Date.now()) } });
      return;
    }
    if (url === currentUrl.current) {
      // 분석이나 저장에 실패한 링크를 다시 공유했으면 다시 시도한다
      if (canRetry.current) {
        console.log(`[handle-share] retry (${source})`);
        setConfirmUrl(null);
        setAttempt((n) => n + 1);
        return;
      }
      console.log(`[handle-share] skip duplicate (${source})`);
      return;
    }
    devLog(`[handle-share] url=${url} (${source})`);
    currentUrl.current = url;
    setConfirmUrl(null);
    // 홈의 "복사한 링크" 카드가 이미 찾아본 링크인지 알 수 있게 기억해 둔다
    void rememberAnalyzedLink(AsyncStorage, url);
    setNoUrlFound(false);
    setTargetUrl(url);
  };

  // 홈에서 직접 입력한 URL은 바로, 딥링크로 온 URL은 확인 카드부터
  useEffect(() => {
    if (typeof params.url !== 'string' || !params.url) return;
    if (params.source === LINK_SOURCE) {
      if (params.url === currentUrl.current && !canRetry.current) return; // 이미 이 링크 결과를 보고 있다
      devLog(`[handle-share] confirm url=${params.url} (link)`);
      setConfirmUrl(params.url);
      return;
    }
    acceptUrl(params.url, 'manual');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.url, params.source, params.linkAt]);

  // 다른 앱에서 공유된 payload
  useEffect(() => {
    if (!sharedPayloads || sharedPayloads.length === 0) {
      // 비운 뒤에 온 같은 내용은 새로 공유한 것이다
      lastPayloadKey.current = null;
      return;
    }
    const key = JSON.stringify(sharedPayloads);
    if (key === lastPayloadKey.current) return; // 같은 payload 를 두 번 처리하지 않음
    lastPayloadKey.current = key;
    console.log(`[handle-share] payloads=${sharedPayloads.length}`);
    devLog('[handle-share] payloads=' + key);
    const url = extractUrlFromPayloads(sharedPayloads);
    if (url) {
      acceptUrl(url, 'share');
    } else {
      console.log('[handle-share] error=NO_URL_IN_PAYLOAD');
      currentUrl.current = null;
      setConfirmUrl(null);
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
    setReminder(null);
    setAgain([]);
    analyzeWithAuth(targetUrl, { analyze: withNetworkRetry(analyze), ...authDeps }).then(({ outcome: res, authed, signedOut }) => {
      if (cancelled) return;
      console.log(`[analyze] user=${authed ? 'authed' : 'anon'}${signedOut ? ' (signed out after AUTH_INVALID)' : ''}`);
      if (res.ok) {
        console.log(`[analyze] platform=${res.platform} places=${res.places.length} saved=${res.saved ? (res.saved.existing ? 'existing' : 'new') : 'none'}`);
        devLog('[analyze] result=' + JSON.stringify({ url: res.sourceUrl, places: res.places, saved: res.saved }));
        setNotice(saveNoticeOf(res.saved, { authed, placeCount: res.places.length, signedOut, authAvailable }));
      } else {
        console.log(`[analyze] error=${res.error.code}`);
      }
      setOutcome(res);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [targetUrl, attempt]);

  // 같은 가게를 다른 영상에서 이미 저장했으면 알려 준다. 읽지 못하면 아무것도 보이지 않는다
  useEffect(() => {
    if (!outcome?.ok || notice?.kind !== 'saved' || !outcome.saved || !userId || outcome.places.length === 0) return;
    const { postId } = outcome.saved;
    const { places } = outcome;
    let cancelled = false;
    void loadSavedPosts(userId).then(
      (r) => {
        if (!cancelled && r.error === null) setAgain(alreadySaved(places, r.posts, postId));
      },
      () => console.log('[handle-share] already saved check failed'),
    );
    return () => {
      cancelled = true;
    };
  }, [outcome, notice, userId]);

  // 새로 저장한 직후에만 잊은 장소 한 곳 (이미 저장한 게시물·비로그인·저장 실패면 없음)
  useEffect(() => {
    if (!outcome?.ok || notice?.kind !== 'saved') return;
    let cancelled = false;
    const justSaved = { postId: outcome.saved?.postId ?? null, places: outcome.places };
    void (async () => {
      // 공유 완료 알림에서 이미 보여 준 곳이 다시 나오지 않게 확장의 사용 기록부터 옮긴다
      await absorbShareReminderUsage();
      const next = await loadForgottenReminder(justSaved);
      if (cancelled) return;
      setReminder(next);
      if (next) {
        console.log(`[reminder] show reason=${next.pick.reason}`);
        await markReminderShown(next.pick.candidate.placeId);
      }
      // 방금 보여 준 곳은 재노출 간격으로 빠진 채, 다음 공유 완료 알림 후보를 새로 쓴다
      void syncShareReminders({ force: true });
    })();
    return () => {
      cancelled = true;
    };
  }, [outcome, notice]);

  // 이미 저장한 게시물을 다시 공유했으면 서랍에 있던 장소를 꺼낸다 (docs/product/bookmark-drawer.md 6절)
  const existingPostId = outcome?.ok && notice?.kind === 'existing' ? (outcome.saved?.postId ?? null) : null;
  useEffect(() => {
    if (!existingPostId) return;
    let cancelled = false;
    void takeOutPost(existingPostId).then((n) => {
      if (n > 0) void refreshDrawerNudges();
      if (n > 0 && !cancelled) setNotice({ kind: 'existing', text: `이미 저장한 게시물이에요. 서랍에 있던 ${n}곳을 꺼냈어요` });
    });
    return () => {
      cancelled = true;
    };
  }, [existingPostId]);

  const failure = outcome && !outcome.ok ? describeFailure(outcome) : null;
  const httpStatus =
    outcome && !outcome.ok && 'httpStatus' in outcome.error ? outcome.error.httpStatus : undefined;
  if (failure) devLog(`[handle-share] failure detail=${failure.message}`);

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      {confirmUrl && !loading ? (
        <ConfirmLinkCard
          url={confirmUrl}
          onConfirm={() => acceptUrl(confirmUrl, 'link')}
          onCancel={() => {
            setConfirmUrl(null);
            router.dismissTo('/');
          }}
        />
      ) : loading ? (
        <AnalyzingView />
      ) : outcome?.ok ? (
        <>
          <ResultList data={outcome} notice={notice} again={again} wizard={wizard} onSignedIn={() => setAttempt((n) => n + 1)} />
          {/* 저장 응답을 받은 뒤 따로 확인한다. 실패하거나 겹치지 않으면 아무것도 그리지 않는다 */}
          {notice?.kind === 'saved' && outcome.saved ? <SavedOverlapCard key={outcome.saved.postId} postId={outcome.saved.postId} /> : null}
          {reminder ? (
            <Animated.View entering={FadeIn.duration(momentMotion.fadeMs)}>
              <ForgottenReminderCard
                reminder={reminder}
                recordShown={false}
                onOpenPlace={() => router.push({ pathname: '/post/[id]', params: { id: reminder.pick.candidate.postId, place: reminder.pick.candidate.placeId } })}
              />
            </Animated.View>
          ) : null}
          {/* 공유로 앱이 열려 저장까지 됐다면, 다음부터 앱을 열지 않도록 알림 권한을 이 순간에 묻는다 */}
          {/* 마법사에서는 묻지 않고 다음 저장 때 묻는다 */}
          {saved && !wizard ? (
            <BackgroundShareCard show={['needs-permission', 'denied']} framed />
          ) : null}
        </>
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

      {loading || confirmUrl ? null : (
        <View style={styles.actions}>
          {notice?.kind === 'failed' ? <Button label="다시 저장하기" onPress={() => setAttempt((n) => n + 1)} /> : null}
          {failure?.retryable && targetUrl ? <Button label="다시 시도" onPress={() => setAttempt((n) => n + 1)} /> : null}
          {wizard ? (
            <>
              {outcome?.ok ? <Button label="다음: 친구에게 보내기" variant={saved && outcome.places.length > 0 ? 'primary' : 'secondary'} onPress={nextStep} /> : null}
              {saved && outcome?.ok && outcome.places.length > 0 ? null : <Button label="다른 링크로 해 보기" variant="secondary" onPress={() => router.dismissTo('/onboarding')} />}
            </>
          ) : (
            <Button label="다른 영상 분석하기" variant="secondary" onPress={() => router.dismissTo('/')} />
          )}
        </View>
      )}
    </ScrollView>
  );
}

/** 딥링크(단축어 등)로 열렸을 때: 어떤 링크인지 보여 주고 누르면 분석한다 */
function ConfirmLinkCard({ url, onConfirm, onCancel }: { url: string; onConfirm: () => void; onCancel: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const label = shortLinkLabel(url);
  return (
    <Card style={styles.confirmCard}>
      <Text style={styles.summaryTitle} accessibilityRole="header">
        이 링크에서 장소를 찾을까요?
      </Text>
      <Text style={styles.confirmLink} numberOfLines={1} accessibilityLabel={`링크 ${label}`}>
        {label}
      </Text>
      <Text style={styles.muted}>찾은 장소는 로그인돼 있으면 내 장소에 저장돼요.</Text>
      <View style={styles.confirmActions}>
        <View style={styles.confirmAction}>
          <Button label="취소" variant="secondary" onPress={onCancel} accessibilityHint="홈으로 돌아가요" />
        </View>
        <View style={styles.confirmAction}>
          <Button label="장소 찾기" onPress={onConfirm} accessibilityHint="이 링크의 캡션에서 장소를 찾아요" />
        </View>
      </View>
    </Card>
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

/** 저장 상태 한 줄. 비로그인이면 이 화면에서 로그인하고 같은 링크를 다시 분석해 저장한다 (결과는 캐시에서 읽는다) */
function SaveNoticeRow({ notice, postId, wizard, onSignedIn }: { notice: SaveNotice; postId: string | null; wizard: boolean; onSignedIn: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const login = async () => {
    setBusy(true);
    try {
      const r = await signInWithKakao();
      if (r.ok) onSignedIn();
      else if (!r.cancelled) alertFailure('로그인하지 못했어요', r.message);
    } catch {
      alertFailure('로그인하지 못했어요');
    } finally {
      setBusy(false);
    }
  };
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
        {ok && !wizard ? (
          <PressableScale feedback="link" accessibilityRole="link" onPress={() => (postId ? router.push({ pathname: '/post/[id]', params: { id: postId } }) : router.dismissTo('/my'))} style={styles.noticeLink}>
            <Text style={styles.link}>{postId ? '게시물 보기' : '내 장소 보기'}</Text>
          </PressableScale>
        ) : null}
      </View>
      {notice.kind === 'login' ? (
        <Button label="카카오로 로그인하고 저장하기" variant="secondary" disabled={busy} onPress={() => void login()} />
      ) : null}
    </View>
  );
}

/**
 * 요약 카드(장소 수·썸네일·플랫폼·저장 상태·캡션) + 찾은 장소 카드.
 * 장소는 내 장소와 같은 장소 행(PlaceGroup)으로 한 줄씩 보이고, 눌러서 주소·메뉴·지도를 펼친다. 2곳 이하면 처음부터 펼쳐 둔다.
 */
function ResultList({ data, notice, again, wizard, onSignedIn }: { data: AnalyzeSuccess; notice: SaveNotice | null; again: AlreadySaved<SavedPlace>[]; wizard: boolean; onSignedIn: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const { places } = data;

  return (
    <View style={styles.list}>
      <SummaryCard data={data} notice={notice} wizard={wizard} onSignedIn={onSignedIn} />
      {places.length === 0 ? (
        <Message
          title="캡션에서 가게 이름을 찾지 못했어요"
          body={
            data.saved
              ? '이름이 영상이나 사진 속에만 있으면 찾지 못해요. 영상에서 본 가게 이름으로 검색해 추가해 주세요.'
              : '이름이 영상이나 사진 속에만 있으면 찾지 못해요. 가게 이름을 적은 다른 영상으로 해 보세요.'
          }
        />
      ) : (
        <Card style={styles.placesCard}>
          <Text style={styles.placesTitle} accessibilityRole="header">
            찾은 장소 {places.length}곳
          </Text>
          <PlaceGroup places={places} initiallyOpen={places.length <= OPEN_ALL_MAX} itemEntering={staggeredEntering} />
        </Card>
      )}
      {again.length > 0 ? <AlreadySavedCard items={again} wizard={wizard} /> : null}
      {wizard ? null : <AddPlaceAction postId={data.saved?.postId ?? null} empty={places.length === 0} canLogin={notice?.kind === 'login'} onSignedIn={onSignedIn} />}
    </View>
  );
}

/** 같은 가게를 다른 영상에서 이미 저장했다는 안내. 합치지 않고 알려 주기만 한다 */
function AlreadySavedCard({ items, wizard }: { items: AlreadySaved<SavedPlace>[]; wizard: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Card style={styles.placesCard}>
      <Text style={styles.placesTitle} accessibilityRole="header">
        전에 저장한 곳이 있어요
      </Text>
      {items.map(({ place, postId, savedAt }) => {
        const date = savedAt ? formatSavedDate(savedAt) : null;
        const text = `${place.place_name} · ${[date ? `${date} 저장` : null, place.visitedAt ? '다녀옴' : null].filter(Boolean).join(' · ') || '다른 영상에서 저장'}`;
        return wizard ? (
          <Text key={postId + place.place_name} style={styles.muted}>{text}</Text>
        ) : (
          <PressableScale
            key={postId + place.place_name}
            feedback="link"
            accessibilityRole="link"
            accessibilityHint="먼저 저장한 게시물을 열어요"
            onPress={() => router.push({ pathname: '/post/[id]', params: place.id ? { id: postId, place: place.id } : { id: postId } })}
            style={styles.noticeLink}
          >
            <Text style={styles.link}>{text}</Text>
          </PressableScale>
        );
      })}
    </Card>
  );
}

/** 장소를 못 찾았거나 빠진 장소가 있을 때 직접 추가. 저장된 게시물이면 상세에서 추가 시트를 바로 연다 */
function AddPlaceAction({ postId, empty, canLogin, onSignedIn }: { postId: string | null; empty: boolean; canLogin: boolean; onSignedIn: () => void }) {
  const styles = useThemedStyles(makeStyles);
  if (postId) {
    const open = () => router.push({ pathname: '/post/[id]', params: { id: postId, add: '1' } });
    return empty ? (
      <Button label="장소 직접 추가하기" onPress={open} accessibilityHint="가게 이름으로 검색하거나 직접 입력해서 추가해요" />
    ) : (
      <PressableScale feedback="link" accessibilityRole="button" onPress={open} hitSlop={spacing.sm} style={styles.noticeLink}>
        <Text style={styles.link}>빠진 장소 추가하기</Text>
      </PressableScale>
    );
  }
  if (empty && canLogin) {
    return <FriendLogin label="로그인하고 장소 추가하기" onSignedIn={onSignedIn} />;
  }
  return null;
}

function SummaryCard({ data, notice, wizard, onSignedIn }: { data: AnalyzeSuccess; notice: SaveNotice | null; wizard: boolean; onSignedIn: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const { platform, places, caption, thumbnailUrl, sourceUrl } = data;
  const platformLabel = PLATFORM_LABEL[platform] ?? platform;
  // 저장 순간 연출: 새로 저장 = strong, 이미 저장했거나 장소가 없으면 weak, 그 밖(비로그인·실패) = 없음
  const moment = notice?.kind === 'saved' && places.length > 0 ? 'strong' : notice?.kind === 'saved' || notice?.kind === 'existing' ? 'weak' : null;

  // 화면에 결과가 처음 뜰 때 한 번만 (결과마다 SummaryCard 가 새로 그려진다)
  useEffect(() => {
    if (moment === 'strong') {
      haptic('success');
    } else if (moment === 'weak') {
      haptic('soft');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openSource = () => {
    Linking.openURL(sourceUrl).catch(() => console.log('[handle-share] source open failed'));
  };

  return (
    <Card>
      {moment ? <SaveBookmark strength={moment} /> : null}
      <View style={styles.sourceRow}>
        <Thumbnail uri={thumbnailUrl} label={`${platformLabel} 게시물 썸네일`} />
        <View style={[styles.sourceInfo, moment ? styles.besideBookmark : null]}>
          <PlatformBadge platform={platform} />
          <Text style={styles.summaryTitle} accessibilityRole="header">
            {places.length > 0 ? `장소 ${places.length}곳을 찾았어요` : '장소를 찾지 못했어요'}
          </Text>
          {moment === 'strong' ? (
            <Animated.Text
              entering={FadeIn.duration(momentMotion.fadeMs).delay(momentMotion.phraseDelayMs).reduceMotion(ReduceMotion.Never)}
              style={styles.momentText}
              accessibilityLiveRegion="polite"
            >
              기억해 둘게요
            </Animated.Text>
          ) : null}
          {sourceUrl ? (
            <PressableScale
              feedback="link"
              accessibilityRole="link"
              accessibilityLabel={`${platformLabel} 원본 영상 열기`}
              onPress={openSource}
              style={styles.sourceLink}
            >
              <Text style={styles.link}>원본 영상 열기</Text>
            </PressableScale>
          ) : null}
        </View>
      </View>
      {notice ? <SaveNoticeRow notice={notice} postId={data.saved?.postId ?? null} wizard={wizard} onSignedIn={onSignedIn} /> : null}
      <Caption text={caption} />
    </Card>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.lg },
    placesCard: { padding: spacing.lg, gap: spacing.md },
    placesTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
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
    besideBookmark: { paddingRight: bookmark.save.width },
    momentText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    summaryTitle: { fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    sourceLink: { minHeight: size.minTouch, justifyContent: 'center' },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.accentText },
    actions: { gap: spacing.sm },
    confirmCard: { gap: spacing.sm },
    confirmLink: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    confirmActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
    confirmAction: { flex: 1 },
  });
