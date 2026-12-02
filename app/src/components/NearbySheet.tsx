import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Message } from '@/components/Message';
import type { SubmitError } from '@/components/PlaceEditorSheet';
import { PressableScale } from '@/components/PressableScale';
import { canAddMore, describeNearbyFailure, formatDistance, spokenDistance, suggestionKey } from '@/lib/nearby';
import { LIMITS, type NearbyOutcome, type NearbyResult, type NearbySaved, type NearbySuggestion } from '@/lib/placesClient';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ok'; data: NearbyResult }
  | { kind: 'error'; title: string; message: string; retryable: boolean };

/**
 * 주변 보기 시트 (Modal pageSheet). 계약: docs/api-contract.md "주변 추천 — `nearby` action".
 * - 예전에 저장한 근처 장소(saved): 누르면 그 게시물로 이동
 * - 근처 가 볼 만한 곳(suggestions): "담기"로 지금 게시물에 추가 (places add)
 * 열 때마다 상태를 새로 시작하도록 부모가 key 를 바꿔 준다. 담은 결과는 부모가 시트를 닫을 때 목록을 다시 읽어 보여 준다.
 */
export function NearbySheet({
  visible,
  placeName,
  capacity,
  load,
  onAdd,
  onOpenPost,
  onClose,
}: {
  visible: boolean;
  /** 기준 장소 이름 (서버 center 가 어긋나도 제목에 쓴다) */
  placeName: string;
  /** 시트를 열 때 이 게시물에 더 담을 수 있는 장소 수 */
  capacity: number;
  load: () => Promise<NearbyOutcome>;
  /** 추천 장소 담기. 성공하면 null, 실패하면 보여 줄 오류 */
  onAdd: (s: NearbySuggestion) => Promise<SubmitError>;
  onOpenPost: (postId: string) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const [adding, setAdding] = useState<string | null>(null);
  // adding 은 다음 렌더에야 반영되므로, 연속 탭으로 같은 장소가 두 번 담기지 않게 ref 로 막는다
  const addingRef = useRef(false);
  const [addError, setAddError] = useState<SubmitError>(null);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const fetchNearby = useCallback(async () => {
    setState({ kind: 'loading' });
    const r = await load();
    if (!mounted.current) return;
    if (r.ok) {
      setState({ kind: 'ok', data: { center: r.center, saved: r.saved, suggestions: r.suggestions } });
    } else {
      console.log(`[nearby] load error=${r.error.code}`);
      setState({ kind: 'error', ...describeNearbyFailure(r) });
    }
  }, [load]);

  useEffect(() => {
    void fetchNearby();
    // 시트를 열 때 한 번만 (load 는 부모가 렌더마다 새로 만든다)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const room = canAddMore(capacity, added.size);

  const add = async (s: NearbySuggestion) => {
    const key = suggestionKey(s);
    if (addingRef.current || added.has(key) || !room) return;
    addingRef.current = true;
    setAdding(key);
    setAddError(null);
    try {
      const err = await onAdd(s);
      if (!mounted.current) return;
      if (err) setAddError(err);
      else setAdded((prev) => new Set(prev).add(key));
    } finally {
      addingRef.current = false;
      if (mounted.current) setAdding(null);
    }
  };

  const title = '주변 보기';

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.flex}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={styles.headerTitle} accessibilityRole="header">
              {title}
            </Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              {placeName} 근처
            </Text>
          </View>
          <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${title} 닫기`} onPress={onClose} hitSlop={spacing.sm} style={styles.headerButton}>
            <Text style={styles.link}>닫기</Text>
          </PressableScale>
        </View>

        <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
          {state.kind === 'loading' ? (
            <View style={styles.loading}>
              <ActivityIndicator color={colors.accent} accessibilityLabel="근처 장소를 찾는 중" />
              <Text style={styles.muted}>근처 장소를 찾고 있어요…</Text>
            </View>
          ) : null}

          {state.kind === 'error' ? (
            <Message tone="error" title={state.title} body={state.message || undefined}>
              {state.retryable ? <Button label="다시 시도" variant="secondary" onPress={() => void fetchNearby()} /> : null}
            </Message>
          ) : null}

          {state.kind === 'ok' ? (
            state.data.saved.length === 0 && state.data.suggestions.length === 0 ? (
              <Message title="근처에 보여 줄 장소가 없어요" body="가까운 곳에 저장한 장소나 음식점·카페를 찾지 못했어요." />
            ) : (
              <>
                {state.data.saved.length > 0 ? (
                  <View style={styles.section}>
                    <Text style={styles.sectionTitle} accessibilityRole="header">
                      예전에 저장한 근처 장소
                    </Text>
                    <View style={styles.list}>
                      {state.data.saved.map((s) => (
                        <SavedRow key={s.id} item={s} onPress={() => onOpenPost(s.post_id)} />
                      ))}
                    </View>
                  </View>
                ) : null}

                <View style={styles.section}>
                  <Text style={styles.sectionTitle} accessibilityRole="header">
                    근처 가 볼 만한 곳
                  </Text>
                  {state.data.suggestions.length > 0 ? (
                    <>
                      <Text style={styles.meta}>담으면 이 게시물에 장소로 추가돼요.</Text>
                      <View style={styles.list}>
                        {state.data.suggestions.map((s) => {
                          const key = suggestionKey(s);
                          return (
                            <SuggestionRow
                              key={key}
                              item={s}
                              status={added.has(key) ? 'added' : adding === key ? 'adding' : 'idle'}
                              disabled={adding !== null || !room}
                              full={!room}
                              onAdd={() => void add(s)}
                            />
                          );
                        })}
                      </View>
                      {!room ? (
                        <Text style={styles.meta} accessibilityLiveRegion="polite">
                          게시물 하나에는 장소를 {LIMITS.placesPerPost}곳까지 저장할 수 있어요.
                        </Text>
                      ) : null}
                    </>
                  ) : (
                    <Text style={styles.muted}>지금은 근처 추천이 없어요.</Text>
                  )}
                </View>

                {addError ? <Message tone="error" title={addError.title} body={addError.message || undefined} /> : null}
              </>
            )
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

function details(item: { category: string | null; distance_m: number | null }): string {
  return [formatDistance(item.distance_m), item.category].filter((x): x is string => !!x).join(' · ');
}

function spokenDetails(item: { place_name: string; address: string | null; category: string | null; distance_m: number | null }): string {
  return [item.place_name, spokenDistance(item.distance_m), item.category, item.address ?? '주소 없음'].filter((x): x is string => !!x).join(', ');
}

function SavedRow({ item, onPress }: { item: NearbySaved; onPress: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const meta = details(item);
  return (
    <PressableScale
      feedback="row"
      accessibilityRole="button"
      accessibilityLabel={spokenDetails(item)}
      accessibilityHint="이 장소를 저장한 게시물로 이동해요"
      onPress={onPress}
      style={styles.row}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowName}>{item.place_name}</Text>
        {meta ? <Text style={styles.rowMeta}>{meta}</Text> : null}
        <Text style={styles.rowAddress}>{item.address ?? '주소 없음'}</Text>
      </View>
      <Text style={styles.chevron} accessibilityElementsHidden importantForAccessibility="no">
        보기
      </Text>
    </PressableScale>
  );
}

function SuggestionRow({
  item,
  status,
  disabled,
  full,
  onAdd,
}: {
  item: NearbySuggestion;
  status: 'idle' | 'adding' | 'added';
  /** 다른 장소를 담는 중이거나 자리가 없음 */
  disabled: boolean;
  /** 게시물 자리가 다 참 (흐리게 보인다) */
  full: boolean;
  onAdd: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const meta = details(item);
  const done = status === 'added';
  const blocked = done || disabled;
  return (
    <View style={styles.row} accessible={false}>
      <View style={styles.rowText} accessible accessibilityLabel={spokenDetails(item)}>
        <Text style={styles.rowName}>{item.place_name}</Text>
        {meta ? <Text style={styles.rowMeta}>{meta}</Text> : null}
        <Text style={styles.rowAddress}>{item.address ?? '주소 없음'}</Text>
      </View>
      <PressableScale
        feedback="button"
        accessibilityRole="button"
        accessibilityLabel={done ? `${item.place_name} 담았어요` : `${item.place_name} 담기`}
        accessibilityHint={done ? undefined : '이 게시물에 장소로 추가해요'}
        accessibilityState={{ disabled: blocked, busy: status === 'adding' }}
        disabled={blocked}
        onPress={onAdd}
        hitSlop={spacing.xs}
        style={[
          styles.addButton,
          done ? styles.addButtonDone : full ? styles.addButtonDisabled : styles.addButtonIdle,
        ]}
      >
        {status === 'adding' ? (
          <ActivityIndicator color={colors.accentOnMuted} accessibilityLabel="담는 중" />
        ) : (
          <Text style={[styles.addLabel, done ? styles.addLabelDone : full ? styles.addLabelDisabled : styles.addLabelIdle]}>
            {done ? '담았어요' : '담기'}
          </Text>
        )}
      </PressableScale>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      paddingHorizontal: spacing.xl,
      paddingVertical: spacing.lg,
      backgroundColor: c.chrome,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.chromeBorder,
    },
    headerText: { flex: 1, gap: spacing.xs },
    headerTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    headerSub: { fontSize: fontSize.caption, color: c.textTertiary },
    headerButton: { paddingVertical: spacing.xs },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.accentText },
    content: { padding: spacing.xl, gap: spacing.xl },
    loading: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    section: { gap: spacing.sm },
    sectionTitle: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    list: {
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: size.minTouch,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      backgroundColor: c.surface,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    rowText: { flex: 1, gap: spacing.xs },
    rowName: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    rowMeta: { fontSize: fontSize.caption, color: c.textTertiary },
    rowAddress: { fontSize: fontSize.caption, color: c.textSecondary },
    chevron: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentText },
    addButton: {
      minHeight: size.minTouch,
      minWidth: size.minTouch * 2,
      paddingHorizontal: spacing.md,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addButtonIdle: { backgroundColor: c.accentMuted },
    addButtonDone: { backgroundColor: c.successMuted },
    addButtonDisabled: { backgroundColor: c.surfaceMuted },
    addLabel: { fontSize: fontSize.body, fontWeight: fontWeight.semibold },
    addLabelIdle: { color: c.accentOnMuted },
    addLabelDone: { color: c.success },
    addLabelDisabled: { color: c.textTertiary },
  });
