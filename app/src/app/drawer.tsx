import { useCallback, useEffect, useRef, useState } from 'react';
import { Stack, router, useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { DrawerRow } from '@/components/DrawerRow';
import { Message } from '@/components/Message';
import { PressableScale } from '@/components/PressableScale';
import { useSession } from '@/lib/auth';
import { applySchedule, drawerSections, splitDrawer, type DrawerItem } from '@/lib/drawer';
import { loadSavedPosts, takeOutPlaces, type HoldSource } from '@/lib/drawerClient';
import { syncDrawerNudges } from '@/lib/drawerNudgeSync';
import { writeLastSeen } from '@/lib/drawerStorage';
import { alertFailure, haptic } from '@/lib/haptics';
import type { SavedPost } from '@/lib/myPosts';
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
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const load = useCallback(async () => {
    if (!userId) return;
    const r = await loadSavedPosts(userId);
    setError(r.error);
    if (r.error === null) {
      setPosts(r.posts);
      setHolds(r.holds);
      if (r.holds === 'fresh') {
        void syncDrawerNudges(userId, r.posts);
        void writeLastSeen(userId, new Date());
      }
    }
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const { items } = splitDrawer(posts ?? [], new Date());
  const sections = drawerSections(items);

  const working = busy || leaving.size > 0;

  const takeOut = async (list: readonly DrawerItem[]) => {
    const ids = list.flatMap((i) => (i.place.id ? [i.place.id] : []));
    if (busy || leaving.size > 0 || ids.length === 0 || !posts || !userId) return;
    setBusy(true);
    const rows = await takeOutPlaces(ids);
    setBusy(false);
    if (rows === null) {
      alertFailure('꺼내지 못했어요', '연결을 확인하고 다시 시도해 주세요.');
      void load();
      return;
    }
    haptic('success');
    if (holds === 'fresh') void syncDrawerNudges(userId, applySchedule(posts, rows));
    setLeaving(new Set(ids));
    // 카드가 올라가며 사라진 뒤 목록에서 뺀다. 화면 밖의 카드도 함께 빠져야 하므로 애니메이션 완료가 아니라 시간으로 센다
    timer.current = setTimeout(() => {
      setPosts((prev) => (prev ? applySchedule(prev, rows) : prev));
      setLeaving(new Set());
      if (rows.length < ids.length) void load();
    }, drawerMotion.ms);
  };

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
          items.length > 0 ? (
            <View style={styles.header}>
              <Text style={styles.lead}>꺼내면 내 장소로 돌아가고 시듦이 처음부터 시작돼요.</Text>
              <Button label={`모두 꺼내기 (${items.length}곳)`} variant="secondary" disabled={working} onPress={() => confirmTakeOut(items, '서랍에 있는')} />
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          session === null ? (
            <Message title="로그인이 필요해요" body="내 장소에서 카카오로 로그인해 주세요." />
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
            <Message title="서랍이 비어 있어요" body="저장하고 한 달 넘게 안 간 곳이 이곳으로 내려와요. 지우지 않으니 언제든 다시 꺼낼 수 있어요." />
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
              onOpen={() => router.push({ pathname: '/post/[id]', params: { id: item.post.id } })}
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
