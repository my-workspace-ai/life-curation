import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { TextLink } from '@/components/friends/FriendUi';
import { useSession } from '@/lib/auth';
import { NOTICE_INTERVAL_MS, noticeCopy, PENDING_RETRY_MS, type NoticeCopy } from '@/lib/friendAlerts';
import { friendsApi } from '@/lib/friendsApi';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 저장 결과 아래의 겹침 안내. 저장이 끝난 뒤 따로 물어보므로 저장을 늦추지 않는다.
 * 겹치지 않았거나 확인하지 못했으면(서버 미반영 포함) 아무것도 그리지 않는다.
 */
export function SavedOverlapCard({ postId }: { postId: string }) {
  const [copy, setCopy] = useState<NoticeCopy | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const load = async (turn: number) => {
      const r = await friendsApi.savedOverlaps(postId);
      if (!alive || !r.ok) return;
      setCopy(noticeCopy(r.value.notices, 'post'));
      if (r.value.notices.length > 0) void friendsApi.ackNotices(r.value.notices);
      if (r.value.pending && turn < PENDING_RETRY_MS.length) timer = setTimeout(() => void load(turn + 1), PENDING_RETRY_MS[turn]);
    };
    void load(0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [postId]);

  return copy ? <NoticeCard copy={copy} /> : null;
}

function NoticeCard({ copy, onClose }: { copy: NoticeCopy; onClose?: () => void }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Card>
      <View accessible accessibilityLiveRegion="polite" accessibilityLabel={`${copy.title}. ${copy.body}`} style={styles.texts}>
        <Text style={styles.title}>{copy.title}</Text>
        <Text style={styles.body}>{copy.body}</Text>
      </View>
      <Button
        label="둘 다 찜한 곳 보기"
        variant="secondary"
        onPress={() => {
          onClose?.();
          router.push(copy.route as never);
        }}
      />
      {onClose ? <TextLink label="닫기" accessibilityLabel="겹침 안내 닫기" onPress={onClose} /> : null}
    </Card>
  );
}

/**
 * 앱을 열지 않고 저장한 곳(공유 확장)이 겹쳤으면 다음에 앱을 열 때 알린다.
 * 저장 결과 화면과 친구 화면에서는 그리지 않는다.
 */
export function FriendNoticeBanner() {
  const session = useSession();
  return session ? <UnseenNotice key={session.user.id} /> : null;
}

function UnseenNotice() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const pathname = usePathname();
  const [copy, setCopy] = useState<NoticeCopy | null>(null);
  const lastAt = useRef(0);
  const alive = useRef(true);
  const blocked = pathname.startsWith('/handle-share') || pathname.startsWith('/friends') || pathname.startsWith('/onboarding');
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  const check = useCallback(async () => {
    // 바로 그릴 수 있을 때만 묻는다
    if (blockedRef.current || AppState.currentState !== 'active' || Date.now() - lastAt.current < NOTICE_INTERVAL_MS) return;
    lastAt.current = Date.now();
    const r = await friendsApi.savedOverlaps(null);
    if (!r.ok || !alive.current) return;
    setCopy((now) => noticeCopy(r.value.notices, 'unseen') ?? now);
    // 그릴 수 없으면 본 것으로 기록하지 않아 다음에 다시 안내한다
    if (r.value.notices.length > 0 && !blockedRef.current) void friendsApi.ackNotices(r.value.notices);
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void check();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void check();
    });
    return () => sub.remove();
  }, [check, blocked]);

  if (!copy || blocked) return null;
  return (
    <View style={[styles.banner, { top: insets.top + spacing.sm }]} pointerEvents="box-none">
      <ScrollView style={{ maxHeight: height - insets.top - insets.bottom - spacing.xl }} bounces={false}>
        <NoticeCard copy={copy} onClose={() => setCopy(null)} />
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    texts: { gap: spacing.xs },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    banner: { position: 'absolute', left: spacing.lg, right: spacing.lg },
  });
