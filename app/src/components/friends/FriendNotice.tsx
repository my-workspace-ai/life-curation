import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, AppState, Keyboard, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router, usePathname } from 'expo-router';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { TextLink } from '@/components/friends/FriendUi';
import { useSession } from '@/lib/auth';
import { NOTICE_INTERVAL_MS, noticeCopy, PENDING_RETRY_MS, type NoticeCopy, type OverlapNotice } from '@/lib/friendAlerts';
import { friendsApi } from '@/lib/friendsApi';
import { keepNewOverlaps } from '@/lib/togetherPlan';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 저장 결과 아래의 겹침 안내. 저장이 끝난 뒤 따로 물어보므로 저장을 늦추지 않는다.
 * 겹치지 않았거나 확인하지 못했으면(서버 미반영 포함) 아무것도 그리지 않는다.
 */
export function SavedOverlapCard({ postId }: { postId: string }) {
  const [copy, setCopy] = useState<NoticeCopy | null>(null);
  const uid = useSession()?.user.id ?? null;
  const [notices, setNotices] = useState<OverlapNotice[]>([]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    let said: string | null = null;
    const load = async (turn: number) => {
      const r = await friendsApi.savedOverlaps(postId);
      if (!alive || !r.ok) return;
      const next = noticeCopy(r.value.notices, 'post');
      setCopy(next);
      setNotices(r.value.notices);
      if (next && next.title !== said) {
        said = next.title;
        announce(next);
      }
      if (r.value.notices.length > 0) void friendsApi.ackNotices(r.value.notices);
      if (r.value.pending && turn < PENDING_RETRY_MS.length) timer = setTimeout(() => void load(turn + 1), PENDING_RETRY_MS[turn]);
    };
    void load(0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [postId]);

  return copy ? <NoticeCard copy={copy} onOpen={() => uid && keepNewOverlaps(uid, notices)} /> : null;
}

function NoticeText({ copy }: { copy: NoticeCopy }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View accessible accessibilityLabel={`${copy.title}. ${copy.body}`} style={styles.texts}>
      <Text style={styles.title}>{copy.title}</Text>
      <Text style={styles.body}>{copy.body}</Text>
    </View>
  );
}

function NoticeCard({ copy, onOpen }: { copy: NoticeCopy; onOpen: () => void }) {
  return (
    <Card>
      <NoticeText copy={copy} />
      <Button label="둘 다 찜한 곳 보기" variant="secondary" onPress={() => {
          onOpen();
          router.push(copy.route as never);
        }} />
    </Card>
  );
}

/** iOS에는 accessibilityLiveRegion이 없어 직접 읽어 준다. 읽던 문장은 끊지 않는다 */
const announce = (copy: NoticeCopy) => AccessibilityInfo.announceForAccessibilityWithOptions(`${copy.title}. ${copy.body}`, { queue: true });

interface Unseen {
  copy: NoticeCopy;
  notices: OverlapNotice[];
}

const UnseenContext = createContext<{ copy: NoticeCopy; open: () => void; close: () => void } | null>(null);

/** 안내를 놓을 수 있는 화면. 탭의 첫 화면에서만 본문 위에 자리를 만든다 */
const TAB_ROOTS = ['/', '/my', '/course', '/settings'];

/**
 * 앱을 열지 않고 저장한 곳(공유 확장)이 겹쳤으면 다음에 앱을 열 때 알린다.
 * 확인과 닫기는 여기서 하고 그리는 자리는 탭의 첫 화면을 감싸는 TabNotice다.
 */
export function FriendNoticeProvider({ children }: { children: ReactNode }) {
  const uid = useSession()?.user.id ?? null;
  const pathname = usePathname();
  const keyboard = useKeyboardOpen();
  const [found, setFound] = useState<{ uid: string; unseen: Unseen } | null>(null);
  const lastAt = useRef(0);
  const shown = useRef<Unseen | null>(null);
  const latest = useRef({ uid, atRoot: false });
  latest.current = { uid, atRoot: TAB_ROOTS.includes(pathname) };

  // 로그아웃하거나 계정이 바뀌면 앞 회원의 안내를 그리지 않는다
  const unseen = found !== null && found.uid === uid ? found.unseen : null;
  const current = useRef(unseen);
  current.current = unseen;
  const inFriends = pathname.startsWith('/friends');
  const visible = unseen !== null && latest.current.atRoot && !keyboard;

  const check = useCallback(async (force: boolean) => {
    const asked = latest.current.uid;
    // 바로 그릴 수 있을 때만 묻는다
    if (asked === null || !latest.current.atRoot || AppState.currentState !== 'active') return;
    if (!force && Date.now() - lastAt.current < NOTICE_INTERVAL_MS) return;
    lastAt.current = Date.now();
    const r = await friendsApi.savedOverlaps(null);
    if (latest.current.uid !== asked) return;
    const notices = r.ok ? r.value.notices : [];
    const copy = noticeCopy(notices, 'unseen');
    if (copy) setFound({ uid: asked, unseen: { copy, notices } });
    // 다시 물었는데 남은 것이 없거나 확인하지 못했으면 지금 안내가 아직 맞는지 알 수 없다
    else if (force) setFound(null);
  }, []);

  useEffect(() => {
    lastAt.current = 0;
    setFound(null);
  }, [uid]);

  useEffect(() => {
    void check(false);
  }, [check, uid, pathname]);

  useEffect(() => {
    let left = false;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') left = true;
      if (s !== 'active') return;
      void check(left && current.current !== null);
      left = false;
    });
    return () => sub.remove();
  }, [check]);

  // 친구 화면에서 봤다
  useEffect(() => {
    if (inFriends) setFound(null);
  }, [inFriends]);

  // 실제로 그린 뒤에만 본 것으로 기록한다
  useEffect(() => {
    if (!visible || unseen === null || shown.current === unseen) return;
    shown.current = unseen;
    announce(unseen.copy);
    void friendsApi.ackNotices(unseen.notices);
  }, [visible, unseen]);

  const value = useMemo(() => (visible && unseen ? { copy: unseen.copy, open: () => uid && keepNewOverlaps(uid, unseen.notices), close: () => setFound(null) } : null), [visible, unseen, uid]);
  return <UnseenContext value={value}>{children}</UnseenContext>;
}

function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(Keyboard.isVisible());
  useEffect(() => {
    const subs = [
      Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setOpen(true)),
      Keyboard.addListener('keyboardDidHide', () => setOpen(false)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);
  return open;
}

/**
 * 탭 첫 화면의 본문 위에 안내를 놓는다. 본문을 밀어내므로 조작을 가리지 않고 입력하는 동안에는 자리를 비운다.
 * 탭 바 여백은 첫 자손의 ScrollView에 적용되므로 본문이 첫 자식이고 column-reverse로 안내를 위에 놓는다.
 */
export function TabNotice({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  const notice = use(UnseenContext);
  return (
    <View style={styles.tab}>
      <View style={styles.content}>{children}</View>
      {notice ? <TabNoticeBar copy={notice.copy} onOpen={notice.open} onClose={notice.close} /> : null}
    </View>
  );
}

function TabNoticeBar({ copy, onOpen, onClose }: { copy: NoticeCopy; onOpen: () => void; onClose: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const { height } = useWindowDimensions();
  return (
    <View style={styles.bar}>
      <ScrollView style={{ flexGrow: 0, maxHeight: height * TEXT_HEIGHT_RATIO }} bounces={false}>
        <NoticeText copy={copy} />
      </ScrollView>
      <View style={styles.actions}>
        <TextLink
          label="보기"
          accessibilityLabel="둘 다 찜한 곳 보기"
          onPress={() => {
            onOpen();
            onClose();
            router.push(copy.route as never);
          }}
        />
        <TextLink label="닫기" accessibilityLabel="겹침 안내 닫기" onPress={onClose} />
      </View>
    </View>
  );
}

/** 최대 글자에서도 본문이 남도록 글 높이를 화면의 4분의 1로 제한한다. 넘치면 안에서 넘겨 읽는다 */
const TEXT_HEIGHT_RATIO = 0.25;

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    texts: { gap: spacing.xs },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    tab: { flex: 1, flexDirection: 'column-reverse' },
    content: { flex: 1 },
    bar: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, backgroundColor: c.surfaceMuted },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.lg },
  });
