import { useCallback, useEffect, useRef, useState } from 'react';
import { Stack, router } from 'expo-router';
import { ActivityIndicator, Alert, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { DrawerRow } from '@/components/DrawerRow';
import { Message } from '@/components/Message';
import { LoginPrompt } from '@/components/LoginPrompt';
import { LinkRow, TextLink } from '@/components/friends/FriendUi';
import { PressableScale } from '@/components/PressableScale';
import { useSession } from '@/lib/auth';
import { applySchedule, drawerSections, splitDrawer, type DrawerItem } from '@/lib/drawer';
import { loadSavedPosts, takeOutPlaces, type HoldSource } from '@/lib/drawerClient';
import { refreshDrawerNudges, syncDrawerNudges } from '@/lib/drawerNudgeSync';
import { writeLastSeen } from '@/lib/drawerStorage';
import { alertFailure, haptic } from '@/lib/haptics';
import type { SavedPost } from '@/lib/myPosts';
import { OPTIONS_MAX } from '@/lib/polls';
import { askTogether } from '@/lib/togetherPlan';
import { loadErrorText } from '@/lib/loadError';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { drawerMotion, fontSize, fontWeight, lineHeight, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 서랍 (/drawer): 안 간 채 내려간 곳을 동네별로 보고 하나씩 또는 한꺼번에 꺼낸다. 설계 docs/product/bookmark-drawer.md */
export default function DrawerScreen() {
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const userId = session?.user.id ?? null;
  const [posts, setPosts] = useState<SavedPost[] | null>(null);
  const [holds, setHolds] = useState<HoldSource>('fresh');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  // 방금 꺼낸 곳. 화면을 다시 열면 보여 주지 않는다
  const [taken, setTaken] = useState<DrawerItem[]>([]);
  const visible = useRef(true);
  /** 꺼내는 동안 다시 읽은 목록이 사라지는 줄을 되살리지 않게 한다 */
  const changing = useRef(false);
  const turn = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const load = useCallback(async () => {
    if (!userId) return;
    const mine = ++turn.current;
    const r = await loadSavedPosts(userId);
    if (mine !== turn.current || changing.current) return;
    setError(r.error === null ? null : loadErrorText(r.error));
    if (r.error === null) {
      setPosts(r.posts);
      setHolds(r.holds);
      if (r.holds === 'fresh') {
        void syncDrawerNudges(userId, r.posts, r.seq);
        void writeLastSeen(userId, new Date());
      }
    }
  }, [userId]);

  const enter = useCallback(() => {
    visible.current = true;
    void load();
  }, [load]);
  const leave = useCallback(() => {
    visible.current = false;
  }, []);
  useForegroundFocus(enter, leave);

  const { items } = splitDrawer(posts ?? [], new Date());
  const sections = drawerSections(items);

  const working = busy || leaving.size > 0;

  const takeOut = async (list: readonly DrawerItem[]) => {
    const ids = list.flatMap((i) => (i.place.id ? [i.place.id] : []));
    if (busy || leaving.size > 0 || ids.length === 0 || !posts || !userId) return;
    setBusy(true);
    changing.current = true;
    const rows = await takeOutPlaces(ids);
    setBusy(false);
    if (rows === null) {
      changing.current = false;
      alertFailure('꺼내지 못했어요', '연결을 확인하고 다시 시도해 주세요.');
      void load();
      return;
    }
    haptic('success');
    void refreshDrawerNudges();
    setLeaving(new Set(ids));
    setTaken(rows.length === ids.length ? [...list] : []);
    // 카드가 올라가며 사라진 뒤 목록에서 뺀다. 화면 밖의 카드도 함께 빠져야 하므로 애니메이션 완료 대신 시간으로 판정한다
    timer.current = setTimeout(() => {
      setPosts((prev) => (prev ? applySchedule(prev, rows) : prev));
      setLeaving(new Set());
      changing.current = false;
      if (rows.length < ids.length) void load();
    }, drawerMotion.ms);
  };

  const ask = () =>
    askTogether(
      taken.flatMap(({ place: p }) => (p.id ? [{ id: p.id, name: p.place_name ?? '이름 없는 장소', kakaoMapUrl: p.kakao_map_url, naverMapUrl: p.naver_map_url }] : [])),
      () => visible.current,
    );

  const confirmTakeOut = (list: readonly DrawerItem[], where: string) => {
    Alert.alert(`${where} ${list.length}곳을 꺼낼까요?`, '내 장소로 돌아가고 시듦이 처음부터 시작돼요. 다시 내려갈 때는 하루에 최대 5곳씩 나눠 내려가요.', [
      { text: '취소', style: 'cancel' },
      { text: '꺼내기', onPress: () => void takeOut(list) },
    ]);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  return (
    <>
      <Stack.Screen options={{ title: '서랍' }} />
      <SectionList
        style={styles.flex}
        contentContainerStyle={styles.content}
        sections={sections.map((sec) => ({ title: sec.title, data: sec.items }))}
        keyExtractor={(item, i) => item.place.id ?? `${item.post.id}-${i}`}
        stickySectionHeadersEnabled={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
        ListHeaderComponent={
          items.length > 0 || taken.length > 0 ? (
            <View style={styles.header}>
              {taken.length > 0 ? (
                <View>
                  <Text style={styles.lead} accessibilityLiveRegion="polite">
                    {taken.length === 1 ? `꺼냈어요: ${taken[0].place.place_name ?? '이름 없는 장소'}` : `${taken.length}곳을 꺼냈어요.`}
                  </Text>
                  <LinkRow>
                    {taken.length <= OPTIONS_MAX ? <TextLink label={taken.length > 1 ? '투표로 정하기' : '같이 가자고 하기'} accessibilityLabel={taken.length > 1 ? '꺼낸 곳 중에 투표로 정하기' : '꺼낸 곳으로 같이 가자고 하기'} onPress={() => void ask()} /> : null}
                    <TextLink label="닫기" accessibilityLabel="꺼낸 곳 안내 닫기" onPress={() => setTaken([])} />
                  </LinkRow>
                </View>
              ) : null}
              {items.length > 0 ? (
                <>
                  <Text style={styles.lead}>꺼내면 내 장소로 돌아가고 시듦이 처음부터 시작돼요.</Text>
                  <Button label={`모두 꺼내기 (${items.length}곳)`} variant="secondary" disabled={working} onPress={() => confirmTakeOut(items, '서랍에 있는')} />
                </>
              ) : null}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          session === null ? (
            <LoginPrompt path="/drawer" body="카카오로 로그인하면 서랍에 있는 곳을 다시 꺼낼 수 있어요." />
          ) : error && posts === null ? (
            <Message tone="error" title="서랍을 열지 못했어요" body="연결을 확인하고 다시 시도해 주세요.">
              <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
            </Message>
          ) : posts === null ? (
            <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />
          ) : holds === 'unknown' ? (
            <Message title="서랍을 확인하지 못했어요" body="코스와 투표 약속을 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.">
              <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
            </Message>
          ) : (
            <Message title="서랍이 비어 있어요" body="저장하고 한 달 넘게 안 간 곳이 이곳으로 내려와요. 지우지 않으니 언제든 다시 꺼낼 수 있어요.">
              <Button label="내 장소 보기" variant="secondary" onPress={() => router.dismissTo('/my')} />
            </Message>
          )
        }
        renderSectionHeader={({ section }) => (
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {section.title} {section.data.length}
            </Text>
            {section.data.length > 1 ? (
              <PressableScale
                feedback="link"
                accessibilityRole="button"
                accessibilityLabel={`${section.title} ${section.data.length}곳 모두 꺼내기`}
                accessibilityState={{ disabled: working }}
                disabled={working}
                onPress={() => confirmTakeOut(section.data, section.title)}
                hitSlop={spacing.xs}
                style={styles.sectionAction}
              >
                <Text style={styles.link}>모두 꺼내기</Text>
              </PressableScale>
            ) : null}
          </View>
        )}
        renderItem={({ item }) => {
          const id = item.place.id ?? '';
          return (
            <DrawerRow
              item={item}
              leaving={leaving.has(id)}
              disabled={working || id === ''}
              onOpen={() => router.push({ pathname: '/post/[id]', params: { id: item.post.id, ...(id ? { place: id } : {}) } })}
              onTakeOut={() => void takeOut([item])}
            />
          );
        }}
        ItemSeparatorComponent={RowGap}
      />
    </>
  );
}

function RowGap() {
  const styles = useThemedStyles(makeStyles);
  return <View style={styles.rowGap} />;
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    content: { padding: spacing.xl },
    lead: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    header: { gap: spacing.lg },
    rowGap: { height: spacing.sm },
    sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', minHeight: size.minTouch, marginTop: spacing.lg },
    sectionTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    sectionAction: { minHeight: size.minTouch, justifyContent: 'center' },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
  });
