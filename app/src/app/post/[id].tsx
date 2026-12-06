import { useCallback, useEffect, useRef, useState } from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Alert, Linking, RefreshControl, StyleSheet, Text, View, type HostInstance, type ScrollViewInstance } from 'react-native';
import { LayoutAnimationConfig } from 'react-native-reanimated';

import { VisitBookmark } from '@/components/Bookmark';
import { Button } from '@/components/Button';
import { KeepSection } from '@/components/KeepSection';
import { KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { AnimatedCard, AnimatedLayout, HighlightFrame } from '@/components/Motion';
import { NearbySheet } from '@/components/NearbySheet';
import { PlaceRow } from '@/components/PlaceCard';
import { PlaceEditorSheet, type SubmitError } from '@/components/PlaceEditorSheet';
import { PlatformBadge } from '@/components/PlatformBadge';
import { PressableScale } from '@/components/PressableScale';
import { Thumbnail } from '@/components/Thumbnail';
import { VisitSection, type VisitComposer, type VisitNotice } from '@/components/VisitSection';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { authDeps, useSession } from '@/lib/auth';
import { loadSavedPosts } from '@/lib/drawerClient';
import { refreshDrawerNudges } from '@/lib/drawerNudgeSync';
import { readPlanEndsNote, refreshPlanReminders } from '@/lib/planReminderSync';
import { fadeBadgeLabel } from '@/lib/fading';
import { alertFailure, haptic } from '@/lib/haptics';
import { canShowNearby } from '@/lib/nearby';
import { readPlaceDeadlineOf } from '@/lib/placeDeadline';
import { OPEN_ALL_MAX, POST_PLACE_PAGE } from '@/lib/placeList';
import { formatSavedDate, postHeading, sourceLinkText, THUMBNAIL_BUCKET, userPlaceLabel, type SavedPlace, type SavedPost } from '@/lib/myPosts';
import {
  changesPlace,
  describePlacesFailure,
  LIMITS,
  placeInputFromSearchResult,
  placesClient,
  withPlacesAuth,
  type NearbySuggestion,
  type PlaceInput,
  type PlacesFailure,
} from '@/lib/placesClient';
import {
  checkVisitNote,
  describeVisitError,
  isVisited,
  optimisticVisit,
  setPlaceVisit,
  visitOf,
  withVisit,
  type VisitOutcome,
} from '@/lib/placeVisit';
import { supabase } from '@/lib/supabase';
import { askTogether } from '@/lib/togetherPlan';
import { loadErrorText } from '@/lib/loadError';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { duration, fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 요약 카드에 보여 줄 캡션 앞부분 */
const CAPTION_PREVIEW_LINES = 3;

type Editor = { mode: 'add' } | { mode: 'edit'; place: SavedPlace };
/** 주변 보기의 기준 장소 (좌표가 있는 저장된 장소) */
type NearbyTarget = { placeId: string; placeName: string };

/**
 * 게시물 상세 (My Page 에서 진입): 요약 + 장소 목록(수정·삭제) + 장소 추가.
 * 장소 카드는 머리(번호·이름·카테고리·지역)만 보이고 눌러서 상세·가 봤어요·주변 보기·수정·삭제를 펼친다 (PlaceRow).
 * 장소가 2곳 이하면 처음부터 펼쳐 두고, 수정·추가한 장소는 펼친다.
 * 장소가 많으면(네이버 지도 리스트, 최대 500곳) 앞 POST_PLACE_PAGE 곳만 그리고 "N곳 더 보기"로 이어 그린다.
 * 조회·삭제는 supabase-js 직접(RLS), 추가·수정·검색은 places 함수 (docs/api-contract.md).
 * 쿼리 `place=<id>` 이면 그 장소를 펼치고 그곳으로 옮긴다 (알림, 서랍, 코스에서 진입. 이 게시물의 장소일 때만).
 * `place`와 `note=1`이 함께 오면 다녀온 그 장소의 한 줄 기록 입력칸을 바로 연다.
 * 쿼리 `add=1` 이면 열자마자 추가 시트를 연다 (My Page 의 "장소 추가" 안내에서 진입).
 * 좌표가 있는 장소는 "주변 보기" 시트(places nearby)를 연다. 검색으로 좌표 있는 장소를 추가하면 그 카드 아래에 한 줄 안내를 띄운다.
 * "가 봤어요"는 rpc/set_place_visit 를 supabase-js 로 직접 부른다. 화면을 먼저 바꾸고 실패하면 되돌린다.
 */
export default function PostScreen() {
  const params = useLocalSearchParams<{ id: string; add?: string; place?: string; note?: string }>();
  /** 한 줄 기록 입력칸까지 연다 */
  const noteParam = params.note === '1';
  const placeParam = typeof params.place === 'string' ? params.place : null;
  const postId = typeof params.id === 'string' ? params.id : '';
  const session = useSession();
  const userId = session?.user.id ?? null;
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [post, setPost] = useState<SavedPost | null | undefined>(undefined); // undefined = 읽는 중, null = 없음
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [autoAddDone, setAutoAddDone] = useState(params.add !== '1');
  // 방금 수정한 장소: 카드 테두리를 잠깐 강조한다 (key 가 바뀔 때마다 다시 강조)
  const [highlight, setHighlight] = useState<{ id: string; key: number } | null>(null);
  // 지우는 중인 장소: 화면(날아가는 카드)용 상태와 중복 삭제 방지용 ref
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(() => new Set());
  const deletingRef = useRef<Set<string>>(new Set());
  const router = useRouter();
  const [nearby, setNearby] = useState<NearbyTarget | null>(null);
  const [nearbyKey, setNearbyKey] = useState(0);
  // 방금 추가한 장소: 카드 아래에 "근처 가 볼 만한 곳도 볼까요?" (시트는 자동으로 띄우지 않는다)
  const [nearbyHint, setNearbyHint] = useState<NearbyTarget | null>(null);
  // 주변 보기 시트에서 담은 장소가 있으면 시트를 닫을 때 목록을 다시 읽는다.
  // 시트를 닫은 뒤에 담기 요청이 끝나면 그때 바로 다시 읽는다 (nearbyOpenRef 로 판단)
  const nearbyAddedRef = useRef(false);
  const nearbyOpenRef = useRef(false);
  // 가 봤어요: 요청 중인 장소, 한 줄 기록 입력칸(한 번에 하나), 카드 아래 안내
  const [visitBusy, setVisitBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [composer, setComposer] = useState<({ placeId: string } & VisitComposer) | null>(null);
  const [visitNotice, setVisitNotice] = useState<({ placeId: string } & VisitNotice) | null>(null);
  const [deletingPost, setDeletingPost] = useState(false);
  // 펼친 장소 카드 (place id). 처음 읽을 때 장소가 OPEN_ALL_MAX 곳 이하면 모두 펼친다. 수정·추가한 장소는 펼친다
  const [openIds, setOpenIds] = useState<ReadonlySet<string> | null>(null);
  // 그리는 장소 수. 네이버 지도 리스트는 한 게시물에 500곳까지 있어 POST_PLACE_PAGE 곳씩 더 그린다
  const [shownCount, setShownCount] = useState(POST_PLACE_PAGE);

  const scroll = useRef<ScrollViewInstance | null>(null);
  const target = useRef<HostInstance>(null);
  const placeParamDone = useRef(false);
  const visible = useRef(true);
  const asking = useRef(false);
  /** 늦게 온 앞 목록이 새 목록을 덮어쓰지 않게 하는 요청 번호 */
  const turn = useRef(0);
  /** 화면에 먼저 반영한 변경. 그 사이에 읽은 목록은 버리고 요청이 끝난 뒤 다시 읽는다 */
  const local = useRef({ changes: 0, pending: 0, reload: false });

  const load = useCallback(async () => {
    if (!userId || !postId) return;
    const mine = ++turn.current;
    const before = local.current.changes;
    const r = await loadSavedPosts(userId, { postId });
    if (mine !== turn.current) return;
    if (local.current.pending > 0 || before !== local.current.changes) {
      local.current.reload = true;
      return;
    }
    if (r.error !== null) {
      console.log(`[post] load error=${r.error}`);
      setError(loadErrorText(r.error));
      return;
    }
    setError(null);
    const next = r.posts[0] ?? null;
    // 지우는 중인 장소는 서버에 아직 있어도 다시 보여 주지 않는다
    setPost(next && deletingRef.current.size > 0 ? { ...next, places: next.places.filter((p) => !p.id || !deletingRef.current.has(p.id)) } : next);
    // 처음 한 번만 정한다 (다시 읽어도 사용자가 접고 편 상태를 지킨다)
    setOpenIds((prev) =>
      prev ?? new Set(next && next.places.length <= OPEN_ALL_MAX ? next.places.flatMap((p) => (p.id ? [p.id] : [])) : []),
    );
  }, [postId, userId]);

  // 처음 열 때, 다른 화면에서 돌아올 때, 앱이 앞으로 돌아올 때 최신으로. 열린 시트와 입력은 그대로 둔다
  const enter = useCallback(() => {
    visible.current = true;
    void load();
  }, [load]);
  const leave = useCallback(() => {
    visible.current = false;
  }, []);
  useForegroundFocus(enter, leave);

  // 장소를 정해 열었으면 그 장소를 펼치고 그곳으로 옮긴다
  useEffect(() => {
    if (!post || placeParam === null || placeParamDone.current) return;
    placeParamDone.current = true;
    const openedAt = post.places.findIndex((p) => p.id === placeParam);
    if (openedAt < 0) return;
    const opened = post.places[openedAt];
    // 아직 그리지 않은 뒤쪽 장소면 그곳까지 그린다
    setShownCount((n) => Math.max(n, openedAt + 1));
    setOpenIds((prev) => new Set(prev ?? []).add(placeParam));
    setHighlight((h) => ({ id: placeParam, key: (h?.key ?? 0) + 1 }));
    // 입력칸에 초점이 오면 KeyboardFormScroll 이 보이는 곳으로 옮긴다
    if (noteParam && isVisited(opened)) return setComposer({ placeId: placeParam, error: null, saving: false, focus: true });
    // 펼쳐진 뒤의 위치로 옮긴다. 다시 읽어도 취소하지 않는다
    setTimeout(() => {
      const list = scroll.current;
      target.current?.measureInWindow((_x, y) => {
        list?.measureInWindow((_lx, top) => list.scrollTo({ y: Math.max(0, y - top - spacing.lg), animated: true }));
      });
    }, duration.slow);
  }, [post, placeParam, noteParam]);

  const toggleOpen = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openEditor = (e: Editor) => {
    setEditorKey((k) => k + 1);
    setEditor(e);
  };

  const openNearby = (target: NearbyTarget) => {
    setNearbyHint(null);
    nearbyAddedRef.current = false;
    nearbyOpenRef.current = true;
    setNearbyKey((k) => k + 1);
    setNearby(target);
  };

  const closeNearby = () => {
    nearbyOpenRef.current = false;
    setNearby(null);
    if (nearbyAddedRef.current) {
      nearbyAddedRef.current = false;
      void load();
    }
  };

  useEffect(() => {
    if (!autoAddDone && post) {
      setAutoAddDone(true);
      if (post.places.length < LIMITS.placesPerPost) openEditor({ mode: 'add' });
    }
  }, [autoAddDone, post]);

  if (!supabase) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Message tone="error" title="앱 설정(Supabase 주소·키)이 비어 있어요" />
      </View>
    );
  }
  if (session === undefined || (session && post === undefined && !error)) {
    return (
      <View style={[styles.flex, styles.centerFill]}>
        <Stack.Screen options={{ title: '게시물' }} />
        <ActivityIndicator color={colors.accent} accessibilityLabel="불러오는 중" />
      </View>
    );
  }
  if (!session) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Stack.Screen options={{ title: '게시물' }} />
        <LoginPrompt path={`/post/${postId}${placeParam ? `?place=${placeParam}` : ''}`} body="카카오로 로그인하면 이 게시물을 이어서 볼 수 있어요." />
      </View>
    );
  }
  if (!post) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Stack.Screen options={{ title: '게시물' }} />
        {error ? (
          <Message tone="error" title="게시물을 불러오지 못했어요" body={error}>
            <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
          </Message>
        ) : (
          <Message title="게시물을 찾을 수 없어요" body="이미 삭제됐을 수 있어요.">
            <Button label="내 장소 보기" variant="secondary" onPress={() => router.dismissTo('/my')} />
          </Message>
        )}
      </View>
    );
  }

  const platformLabel = PLATFORM_LABEL[post.platform] ?? post.platform;
  const date = formatSavedDate(post.createdAt);
  const full = post.places.length >= LIMITS.placesPerPost;

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const openSource = () => {
    if (post.sourceUrl) Linking.openURL(post.sourceUrl).catch(() => console.log('[post] source open failed'));
  };

  const ask = async (p: SavedPlace) => {
    if (!p.id || asking.current) return;
    asking.current = true;
    await askTogether([{ id: p.id, name: p.place_name ?? '이 장소', kakaoMapUrl: p.kakao_map_url, naverMapUrl: p.naver_map_url }], () => visible.current);
    asking.current = false;
  };

  const toSubmitError = (f: PlacesFailure): SubmitError => {
    const d = describePlacesFailure(f);
    return { title: d.title, message: d.message };
  };

  const confirmEdit = (note: string) =>
    new Promise<boolean>((resolve) => {
      Alert.alert('이 장소를 고칠까요?', note, [
        { text: '취소', style: 'cancel', onPress: () => resolve(false) },
        { text: '고치기', style: 'destructive', onPress: () => resolve(true) },
      ], { cancelable: false });
    });

  const onSubmit = async (input: PlaceInput): Promise<SubmitError> => {
    if (!editor) return null;
    const target = editor;
    if (target.mode === 'edit' && target.place.id && changesPlace(target.place, input)) {
      const note = await readPlanEndsNote([target.place.id]);
      if (note !== null && !(await confirmEdit(note))) return { title: '아직 저장하지 않았어요', message: '약속을 그대로 두려면 닫기를 눌러 주세요.' };
    }
    const r =
      target.mode === 'add'
        ? await withPlacesAuth((t) => placesClient.add(post.id, input, t), authDeps)
        : target.place.id
          ? await withPlacesAuth((t) => placesClient.update(target.place.id as string, input, t), authDeps)
          : null;
    if (r === null) return { title: '이 장소는 고칠 수 없어요', message: '목록을 새로 고친 뒤 다시 시도해 주세요.' };
    if (!r.ok) {
      console.log(`[post] ${target.mode} error=${r.error.code}`);
      return toSubmitError(r);
    }
    haptic('success');
    setEditor(null);
    await load();
    if (target.mode === 'add') {
      setNearbyHint(canShowNearby(r.place) ? { placeId: r.place.id as string, placeName: r.place.place_name ?? '이 장소' } : null);
    }
    if (target.mode === 'edit' && target.place.id) {
      const id = target.place.id;
      refreshPlanReminders();
      setHighlight((h) => ({ id, key: (h?.key ?? 0) + 1 }));
      setOpenIds((prev) => new Set(prev ?? []).add(id));
    }
    return null;
  };

  const onAddSuggestion = async (s: NearbySuggestion) => {
    const r = await withPlacesAuth((t) => placesClient.add(post.id, placeInputFromSearchResult(s), t), authDeps);
    if (!r.ok) {
      console.log(`[post] nearby add error=${r.error.code}`);
      return toSubmitError(r);
    }
    // 시트가 열려 있으면 닫을 때 다시 읽고, 이미 닫혔으면 지금 다시 읽는다
    if (nearbyOpenRef.current) nearbyAddedRef.current = true;
    else void load();
    return null;
  };

  const onOpenNearbyPost = (targetPostId: string) => {
    closeNearby();
    router.push({ pathname: '/post/[id]', params: { id: targetPostId } });
  };

  /** 끝나는 약속을 확인한 뒤 확인 창을 표시한다. 확인하는 동안 다시 누르거나 화면을 떠나면 표시하지 않는다 */
  const withPlanNote = async (placeIds: readonly string[], body: string, show: (body: string) => void) => {
    if (asking.current) return;
    asking.current = true;
    const note = await readPlanEndsNote(placeIds);
    asking.current = false;
    if (visible.current) show(note === null ? body : `${body}\n\n${note}`);
  };

  const onDeletePlace = (place: SavedPlace) => {
    if (!place.id) return;
    const placeId = place.id;
    void withPlanNote([placeId], '이 게시물에서만 빠지고, 게시물은 그대로 남아요.', (body) => Alert.alert(`'${place.place_name}' 장소를 삭제할까요?`, body, [
      { text: '취소', style: 'cancel' },
      {
        text: '삭제',
        style: 'destructive',
        // 누르는 즉시 서버에서 지우고, 카드는 날아간 뒤 onPlaceCardRemoved 가 목록에서 뺀다
        onPress: () => void startDeletePlace(placeId),
      },
    ]));
  };

  const onDeletePost = () =>
    void withPlanNote(post.places.flatMap((p) => p.id ?? []), '이 게시물에서 찾은 장소와 서랍에 있는 장소도 함께 삭제돼요.', (body) => Alert.alert('게시물을 삭제할까요?', body, [
      { text: '취소', style: 'cancel' },
      { text: '삭제', style: 'destructive', onPress: () => void deletePost() },
    ]));

  const deletePost = async () => {
    if (!supabase || deletingPost) return;
    setDeletingPost(true);
    const { error: e } = await supabase.from('posts').delete().eq('id', post.id);
    if (e) {
      console.log(`[post] delete error=${e.message}`);
      setDeletingPost(false);
      alertFailure('삭제하지 못했어요', '잠시 뒤 다시 시도해 주세요.');
      return;
    }
    if (post.thumbnailPath) {
      // 파일 삭제 실패는 화면에 영향 없음
      void supabase.storage.from(THUMBNAIL_BUCKET).remove([post.thumbnailPath]).then(({ error: se }) => {
        if (se) console.log(`[post] thumbnail remove error=${se.message}`);
      });
    }
    void refreshDrawerNudges();
    refreshPlanReminders();
    if (visible.current) router.dismissTo('/my');
  };

  const setRemoving = (placeId: string, on: boolean) =>
    setRemovingIds((prev) => {
      if (prev.has(placeId) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(placeId);
      else next.delete(placeId);
      return next;
    });

  const startDeletePlace = async (placeId: string) => {
    if (!supabase || deletingRef.current.has(placeId)) return; // 같은 장소를 두 번 지우지 않는다
    deletingRef.current.add(placeId);
    setRemoving(placeId, true);
    setNearbyHint((h) => (h && h.placeId === placeId ? null : h));
    const { error: e } = await supabase.from('places').delete().eq('id', placeId);
    deletingRef.current.delete(placeId);
    if (e) {
      console.log(`[post] place delete error=${e.message}`);
      // 카드를 제자리로 돌리고 서버 상태로 다시 읽는다
      setRemoving(placeId, false);
      alertFailure('삭제하지 못했어요', '잠시 뒤 다시 시도해 주세요.');
      await load();
    } else refreshPlanReminders();
    // 성공: 카드는 계속 날아가고, 끝나면 onPlaceCardRemoved 가 목록에서 뺀다
  };

  /** 카드가 날아간 뒤 목록에서만 뺀다 (서버 삭제는 startDeletePlace 가 이미 시작했다) */
  const onPlaceCardRemoved = (placeId: string) => {
    setPost((prev) => (prev ? { ...prev, places: prev.places.filter((x) => x.id !== placeId) } : prev));
    setRemoving(placeId, false);
  };

  const markBusy = (placeId: string, on: boolean) =>
    setVisitBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(placeId);
      else next.delete(placeId);
      return next;
    });

  /**
   * 방문 상태를 바꾼다: 화면을 먼저 바꾸고 → RPC → 응답 행으로 맞추거나, 실패하면 되돌린다.
   * 장소가 없어졌으면(not_found) 목록을 다시 읽는다. 안내는 부른 쪽이 정한다.
   */
  const changeVisit = async (place: SavedPlace, visited: boolean, note: string | null): Promise<VisitOutcome> => {
    const placeId = place.id as string;
    const before = visitOf(place);
    local.current.changes += 1;
    local.current.pending += 1;
    markBusy(placeId, true);
    setPost((prev) => (prev ? withVisit(prev, placeId, optimisticVisit(before, visited, note)) : prev));
    const r = await setPlaceVisit((fn, args) => (supabase ? supabase.rpc(fn, args) : Promise.reject(new Error('no client'))), placeId, visited, note);
    local.current.pending -= 1;
    markBusy(placeId, false);
    if (local.current.reload && local.current.pending === 0) {
      local.current.reload = false;
      void load();
    }
    if (r.ok) {
      // 서랍 열이 없는 서버의 응답이면 예정일은 바꾸기 전 값을 사용한다
      setPost((prev) => (prev ? withVisit(prev, placeId, { ...before, ...r.visit }) : prev));
      void refreshDrawerNudges();
      refreshPlanReminders();
      return r;
    }
    console.log(`[post] visit error=${r.kind}`);
    setPost((prev) => (prev ? withVisit(prev, placeId, before) : prev));
    if (r.kind === 'not_found') void load();
    return r;
  };

  const showVisitNotice = (placeId: string, kind: Parameters<typeof describeVisitError>[0]) => {
    haptic('error');
    setVisitNotice({ placeId, ...describeVisitError(kind) });
  };

  const onToggleVisit = (place: SavedPlace) => {
    if (!place.id || visitBusy.has(place.id)) return;
    const placeId = place.id;
    setVisitNotice(null);
    if (!isVisited(place)) {
      void changeVisit(place, true, null).then((r) => {
        if (!r.ok) return showVisitNotice(placeId, r.kind);
        haptic('success');
        AccessibilityInfo.announceForAccessibility('다녀온 곳으로 표시했어요');
        setComposer({ placeId, error: null, saving: false });
      });
      return;
    }
    Alert.alert('다녀온 기록을 지울까요?', place.visitNote ? '남긴 한 줄 기록도 함께 지워져요.' : undefined, [
      { text: '취소', style: 'cancel' },
      {
        text: '지우기',
        style: 'destructive',
        onPress: () => {
          setComposer((c) => (c && c.placeId === placeId ? null : c));
          void changeVisit(place, false, null).then((r) => {
            if (!r.ok) showVisitNotice(placeId, r.kind);
          });
        },
      },
    ]);
  };

  const onSubmitNote = (place: SavedPlace, text: string) => {
    if (!place.id) return;
    const placeId = place.id;
    const check = checkVisitNote(text);
    if (!check.ok) {
      setComposer({ placeId, error: check.message, saving: false });
      return;
    }
    // 바뀐 게 없으면 요청하지 않고 닫는다
    if (check.note === (place.visitNote ?? null)) {
      setComposer(null);
      return;
    }
    setComposer({ placeId, error: null, saving: true });
    void changeVisit(place, true, check.note).then((r) => {
      if (r.ok) {
        setComposer((c) => (c && c.placeId === placeId ? null : c));
        return;
      }
      if (r.kind === 'bad_request' || r.kind === 'retry') {
        const d = describeVisitError(r.kind);
        setComposer((c) => (c && c.placeId === placeId ? { placeId, error: d.message, saving: false } : c));
        return;
      }
      setComposer((c) => (c && c.placeId === placeId ? null : c));
      showVisitNotice(placeId, r.kind);
    });
  };

  return (
    <>
      <Stack.Screen options={{ title: postHeading(post.platform) }} />
      <KeyboardFormScroll
        ref={scroll}
        style={styles.flex}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
      >
        {error ? <Message tone="error" title="최신 내용을 불러오지 못했어요" body={error} /> : null}

        <View style={styles.card}>
          <View style={styles.sourceRow}>
            <Thumbnail uri={post.thumbnailUrl} label={`${platformLabel} 게시물 썸네일`} />
            <View style={styles.sourceInfo}>
              <PlatformBadge platform={post.platform} />
              <Text style={styles.summaryText}>{post.places.length > 0 ? `장소 ${post.places.length}곳` : '찾은 장소 없음'}</Text>
              {date ? <Text style={styles.meta}>{date} 저장</Text> : null}
              {post.sourceUrl ? (
                <PressableScale
                  feedback="link"
                  accessibilityRole="link"
                  accessibilityLabel={post.platform === 'naver_list' ? sourceLinkText(post.platform).long : `${platformLabel} ${sourceLinkText(post.platform).long}`}
                  onPress={openSource}
                  style={styles.sourceLink}
                >
                  <Text style={styles.link}>{sourceLinkText(post.platform).long}</Text>
                </PressableScale>
              ) : null}
            </View>
          </View>
          {post.caption ? (
            <Text style={styles.caption} numberOfLines={CAPTION_PREVIEW_LINES} accessibilityLabel={`캡션: ${post.caption}`}>
              {post.caption}
            </Text>
          ) : null}
        </View>

        {/* 처음 그릴 때는 등장 애니메이션 없이, 이후 추가·삭제·수정만 움직인다 */}
        <LayoutAnimationConfig skipEntering>
          {post.places.length === 0 ? (
            <AnimatedCard>
              <Message title="이 게시물에서 장소를 찾지 못했어요" body="가게 이름으로 검색해서 직접 추가해 보세요." />
            </AnimatedCard>
          ) : null}

          {post.places.slice(0, shownCount).map((p, i) => (
            <AnimatedCard
              key={p.id ?? `${i}-${p.place_name}`}
              style={styles.placeBlock}
              removing={!!p.id && removingIds.has(p.id)}
              onRemoved={() => p.id && onPlaceCardRemoved(p.id)}
            >
              <View ref={p.id !== null && p.id === placeParam ? target : undefined} collapsable={false}>
              <HighlightFrame highlightKey={highlight && highlight.id === p.id ? highlight.key : 0}>
                <PlaceRow
                  variant="card"
                  place={p}
                  index={post.places.length > 1 ? i + 1 : null}
                  expanded={p.id ? (openIds?.has(p.id) ?? false) : true}
                  onToggle={() => p.id && toggleOpen(p.id)}
                  badge={isVisited(p) ? { label: '다녀옴', tone: 'accent', a11yLabel: '다녀온 장소' } : fadeBadgeLabel(post, p, new Date())}
                  deadline={readPlaceDeadlineOf(p)}
                >
                  {p.id ? (
                    <VisitSection
                      place={p}
                      busy={visitBusy.has(p.id)}
                      composer={composer && composer.placeId === p.id ? composer : null}
                      notice={visitNotice && visitNotice.placeId === p.id ? visitNotice : null}
                      onToggle={() => onToggleVisit(p)}
                      onOpenComposer={() => p.id && setComposer({ placeId: p.id, error: null, saving: false, focus: true })}
                      onSubmitNote={(text) => onSubmitNote(p, text)}
                      onSkipNote={() => setComposer(null)}
                      onDismissNotice={() => setVisitNotice(null)}
                    />
                  ) : null}
                  <KeepSection post={post} place={p} onChange={(change) => {
                    local.current.changes += 1;
                    setPost((prev) => (prev ? change(prev) : prev));
                  }} />
                  {p.id ? (
                    <View style={styles.placeActions}>
                      {p.origin === 'user' ? <Text style={styles.meta}>{userPlaceLabel(p)}</Text> : <View />}
                      <View style={styles.actionButtons}>
                        <PressableScale
                          feedback="link"
                          accessibilityRole="button"
                          accessibilityLabel={`${p.place_name}, 같이 가자고 하기`}
                          accessibilityHint="날짜와 친구를 골라 이곳으로 약속을 보내요"
                          onPress={() => void ask(p)}
                          hitSlop={spacing.sm}
                          style={styles.textButton}
                        >
                          <Text style={styles.link}>같이 가자고 하기</Text>
                        </PressableScale>
                        {canShowNearby(p) ? (
                          <PressableScale
                            feedback="link"
                            accessibilityRole="button"
                            accessibilityLabel={`${p.place_name} 주변 보기`}
                            accessibilityHint="근처에 저장한 장소와 가 볼 만한 곳을 보여 줘요"
                            onPress={() => openNearby({ placeId: p.id as string, placeName: p.place_name ?? '이 장소' })}
                            hitSlop={spacing.sm}
                            style={styles.textButton}
                          >
                            <Text style={styles.link}>주변 보기</Text>
                          </PressableScale>
                        ) : null}
                        <PressableScale
                          feedback="link"
                          accessibilityRole="button"
                          accessibilityLabel={`${p.place_name} 수정`}
                          onPress={() => openEditor({ mode: 'edit', place: p })}
                          hitSlop={spacing.sm}
                          style={styles.textButton}
                        >
                          <Text style={styles.link}>수정</Text>
                        </PressableScale>
                        <PressableScale
                          feedback="link"
                          accessibilityRole="button"
                          accessibilityLabel={`${p.place_name} 삭제`}
                          onPress={() => onDeletePlace(p)}
                          hitSlop={spacing.sm}
                          style={styles.textButton}
                        >
                          <Text style={styles.deleteText}>삭제</Text>
                        </PressableScale>
                      </View>
                    </View>
                  ) : null}
                </PlaceRow>
                {p.id ? <VisitBookmark visited={isVisited(p)} /> : null}
              </HighlightFrame>
              </View>
              {nearbyHint && p.id === nearbyHint.placeId ? (
                <View style={styles.hint}>
                  <PressableScale
                    feedback="row"
                    accessibilityRole="button"
                    accessibilityLabel={`근처 가 볼 만한 곳도 볼까요? ${nearbyHint.placeName} 주변 보기`}
                    onPress={() => openNearby(nearbyHint)}
                    style={styles.hintMain}
                  >
                    <Text style={styles.hintText} numberOfLines={1}>
                      근처 가 볼 만한 곳도 볼까요?
                    </Text>
                  </PressableScale>
                  <PressableScale
                    feedback="link"
                    accessibilityRole="button"
                    accessibilityLabel="주변 보기 안내 닫기"
                    onPress={() => setNearbyHint(null)}
                    hitSlop={spacing.sm}
                    style={styles.hintClose}
                  >
                    <Text style={styles.hintCloseText}>닫기</Text>
                  </PressableScale>
                </View>
              ) : null}
            </AnimatedCard>
          ))}
        </LayoutAnimationConfig>

        {post.places.length > shownCount ? (
          <Button
            label={`${Math.min(POST_PLACE_PAGE, post.places.length - shownCount)}곳 더 보기`}
            variant="secondary"
            onPress={() => setShownCount((n) => n + POST_PLACE_PAGE)}
            accessibilityHint={`아직 ${post.places.length - shownCount}곳이 더 있어요`}
          />
        ) : null}

        <AnimatedLayout style={styles.placeBlock}>
          <Button
            label="장소 추가"
            onPress={() => openEditor({ mode: 'add' })}
            disabled={full}
            accessibilityHint={
              full ? `게시물 하나에는 장소를 ${LIMITS.placesPerPost}곳까지 저장할 수 있어요` : '가게 이름으로 검색해서 추가해요'
            }
          />
          {full ? <Text style={styles.meta}>게시물 하나에는 장소를 {LIMITS.placesPerPost}곳까지 저장할 수 있어요.</Text> : null}
          <PressableScale
            feedback="link"
            accessibilityRole="button"
            accessibilityState={{ disabled: deletingPost, busy: deletingPost }}
            disabled={deletingPost}
            onPress={onDeletePost}
            style={styles.deletePost}
          >
            <Text style={styles.deleteText}>{deletingPost ? '삭제하는 중…' : '게시물 삭제'}</Text>
          </PressableScale>
        </AnimatedLayout>
      </KeyboardFormScroll>

      {editor ? (
        <PlaceEditorSheet
          key={editorKey}
          visible
          mode={editor.mode}
          place={editor.mode === 'edit' ? editor.place : null}
          onClose={() => setEditor(null)}
          onSubmit={onSubmit}
          search={(q) => withPlacesAuth((t) => placesClient.search(q, t), authDeps)}
        />
      ) : null}

      {nearby ? (
        <NearbySheet
          key={nearbyKey}
          visible
          placeName={nearby.placeName}
          capacity={Math.max(0, LIMITS.placesPerPost - post.places.length)}
          load={() => withPlacesAuth((t) => placesClient.nearby(nearby.placeId, t), authDeps)}
          onAdd={onAddSuggestion}
          onOpenPost={onOpenNearbyPost}
          onClose={closeNearby}
        />
      ) : null}
    </>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    centerFill: { alignItems: 'center', justifyContent: 'center' },
    content: { padding: spacing.xl, gap: spacing.lg },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.xl,
      gap: spacing.lg,
    },
    sourceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    sourceInfo: { flex: 1, gap: spacing.sm },
    sourceLink: { minHeight: size.minTouch, justifyContent: 'center', alignSelf: 'flex-start' },
    summaryText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    caption: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    placeBlock: { gap: spacing.sm },
    placeActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.sm, rowGap: spacing.xs, paddingHorizontal: spacing.sm },
    actionButtons: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.xs, rowGap: spacing.xs },
    textButton: { paddingVertical: spacing.sm, paddingHorizontal: spacing.sm },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    deleteText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
    deletePost: { minHeight: size.minTouch, alignItems: 'center', justifyContent: 'center' },
    hint: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: size.minTouch,
      paddingLeft: spacing.lg,
      paddingRight: spacing.md,
      borderRadius: radius.md,
      backgroundColor: c.accentMuted,
    },
    hintMain: { flex: 1, minHeight: size.minTouch, justifyContent: 'center' },
    hintText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
    hintClose: { paddingVertical: spacing.sm, paddingHorizontal: spacing.sm },
    hintCloseText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentOnMuted },
  });
