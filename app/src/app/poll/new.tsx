import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, Keyboard, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ChoiceChips } from '@/components/ChoiceChips';
import { DateChips } from '@/components/DateChips';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { PollPlaceCard, TextLink } from '@/components/PollPlaceCard';
import { PressableScale } from '@/components/PressableScale';
import { LinkRow, TextLink as ActionLink } from '@/components/friends/FriendUi';
import { useSendPlan, type SendChoice } from '@/components/SendPlan';
import { PromptInput } from '@/components/PromptInput';
import { authDeps, useSession } from '@/lib/auth';
import { haptic } from '@/lib/haptics';
import {
  candidateLine,
  addPick, areaNotice, clearPollDraft, conditionSummary, needsParse, describePollsFailure, EMPTY_CONDITIONS, keepPollDraft, KEYWORD_MAX, manualNames, mergeConditions, newRequestId, OPTIONS_MAX, OPTIONS_MIN, parseNotice, PINNED_COLUMNS, pinnedCandidates, POLL_KIND_LABEL, POLL_KINDS,
  pollsClient, readPollDraft, REGION_MAX, regionChoices, removePick, savedIds, swapPick, syncSaved, withoutPlanned, type OwnerPoll, takeHandoff, takeHandoffPrompt, withPinned, withPollsAuth, handoffLabel, type Candidate, type Conditions, type HandoffKind, type KakaoState, type Picks, type PollKind,
  type SignedRegion,
} from '@/lib/polls';
import { planRoute, pollRoute } from '@/lib/directPlan';
import { pickToolsOpen, pickToolsToggle } from '@/lib/pollPickEdit';
import { planSaved } from '@/lib/planReminderSync';
import { sharePoll } from '@/lib/pollShare';
import { toPostPhotos } from '@/lib/postPhotos';
import { supabase, SUPABASE_URL } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

const pinnedHint = (kind: HandoffKind, count: number): string => `${handoffLabel(kind)} ${count}곳을 후보에 넣어요.`;

/** at: 안내를 표시할 묶음. 키보드가 올라와도 보이도록 누른 버튼과 같은 묶음에 표시 */
type Notice = { title: string; message: string; at: 'find' | 'send' };

/**
 * 추천 받기 (/poll/new): 문장 → "추천 받기" 한 번 → 추천이 고른 후보 → "투표로 보내기"(링크 + 공유 창) → /poll/[id].
 * 후보의 바꾸기·빼기·하나 더 넣기는 "후보 고치기"를 눌렀을 때만 보인다 (후보가 모자라면 저절로 펼친다, lib/pollPickEdit.ts).
 * "추천 받기"는 새 문장이면 parse 로 조건을 찾고 지역이 있으면 이어서 recommend 를 부른다. 이미 읽은 문장이면 조건으로 바로 추천받는다.
 * 조건 칩은 접어 두고 한 줄 요약만 보인다. 지역을 찾지 못했거나 직접 고르려 할 때만 펼친다 (docs/product/ux-simplify.md 7-1절).
 * 문장은 조건을 찾을 때만 사용한다. 다른 조건으로 고른 후보를 보내지 않도록 조건을 바꾸면 후보를 지운다.
 */
export default function NewPollScreen() {
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  if (session === undefined) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
      </View>
    );
  }
  if (!session) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <LoginPrompt path="/poll/new" body="카카오로 로그인하면 저장한 곳에서 추천을 받고 투표를 보낼 수 있어요." />
      </View>
    );
  }
  return <NewPoll key={session.user.id} userId={session.user.id} />;
}

function NewPoll({ userId }: { userId: string }) {
  // 홈에서 넘긴 문장과 둘 다 찜한 곳에서 넘긴 장소만 자동으로 실행한다 (외부 링크로 열면 빈 입력칸이나 고르던 후보)
  const [start] = useState(() => {
    const text = takeHandoffPrompt() ?? '';
    const { ids: places, kind, friend } = takeHandoff();
    const kept = places.length === 0 ? readPollDraft(userId) : null;
    // 같은 문장을 다시 눌렀으면 Claude를 호출하지 않고 고르던 후보를 다시 보여 준다
    return { text, places, kind, friend, draft: kept && (text === '' || (kept.picks && text === kept.text)) ? kept : null };
  });
  const { draft, friend } = start;
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [text, setText] = useState(draft?.text ?? start.text);
  const [cond, setCond] = useState<Conditions>(draft?.conditions ?? EMPTY_CONDITIONS);
  const [regions, setRegions] = useState<string[]>([]);
  const [hint, setHint] = useState<string | null>(draft ? (draft.picks ? '고르던 후보를 이어서 보여 드려요.' : '쓰던 문장을 이어서 쓸 수 있어요.') : null);
  const [busy, setBusy] = useState<'parse' | 'recommend' | 'send' | null>(null);
  /** 조건 칩을 펼쳤는지. 지역을 찾지 못하면 저절로 펼친다 */
  const [editing, setEditing] = useState(false);
  /** 마지막으로 조건을 찾은 문장. 같은 문장으로 다시 누르면 Claude 를 부르지 않고 바로 추천받는다 */
  const parsed = useRef<string | null>(draft?.picks ? draft.text : null);
  const [error, setError] = useState<Notice | null>(null);
  const [picks, setPicks] = useState<Picks | null>(draft?.picks ?? null);
  /** "후보 고치기"를 눌러 바꾸기·빼기를 펼쳤는지. 새 후보를 받으면 다시 접는다 */
  const [fixing, setFixing] = useState(false);
  const [area, setArea] = useState<string | null>(draft?.area ?? null);
  /** 후보와 함께 받은 제목 지역. create 에 그대로 보낸다 */
  const [region, setRegion] = useState<SignedRegion | null>(draft?.region ?? null);
  const [kakao, setKakao] = useState<KakaoState>(draft?.kakao ?? 'ok');
  /** 둘 다 찜한 곳에서 넘긴 장소. 조건을 바꿔 다시 추천받아도 빼기 전까지 후보에 넣는다 */
  const [pinned, setPinned] = useState<Candidate[]>([]);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const scroll = useRef<ScrollViewInstance>(null);
  const reduced = useReducedMotion();
  /** 키보드가 닫힌 뒤 화면 아래에 생긴 후보를 놓치지 않도록 새 후보를 그린 뒤 그 위치로 스크롤할지 여부 */
  const revealPicks = useRef(Boolean(draft?.picks));
  /** 늦게 도착한 응답이 새 조건의 결과를 덮어쓰지 않게 하는 요청 번호 */
  const turn = useRef(0);
  // 투표는 한 번에 하나만 만든다. 보내는 동안 화면을 떠났으면 공유 창을 열지 않는다
  const sending = useRef(false);
  const focused = useRef(true);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );
  const condRef = useRef(cond);
  condRef.current = cond;

  /** 이미 정한 약속. 읽지 못하면 비워 두고 추천에서 빼지 않는다 */
  const planned = useRef<Promise<OwnerPoll[]>>(Promise.resolve([]));
  useEffect(() => {
    planned.current = withPollsAuth((t) => pollsClient.mine(t), authDeps).then((r) => (r.ok ? r.polls : [])).catch(() => []);
  }, []);
  /** 저장한 후보의 사진 (장소 id별). 읽지 못하면 사진 없이 보여 준다 */
  const [photos, setPhotos] = useState<ReadonlyMap<string, string>>(new Map());
  const savedKey = picks ? savedIds(picks).join() : '';
  useEffect(() => {
    if (!supabase || savedKey === '') return;
    let live = true;
    void supabase.from('places').select('id,posts(id,thumbnail_path,thumbnail_source_url)').in('id', savedKey.split(',')).then(({ data }) => {
      if (!live || !data) return;
      const rows = data as unknown as Array<{ id: string; posts: Record<string, unknown> | null }>;
      const byPost = toPostPhotos(rows.map((r) => r.posts), SUPABASE_URL);
      setPhotos(new Map(rows.flatMap((r) => {
        const url = byPost.get(String(r.posts?.id));
        return url ? [[r.id, url] as const] : [];
      })));
    });
    return () => { live = false; };
  }, [savedKey]);

  useEffect(() => {
    void (async () => {
      const r = await supabase?.from('places').select('address').not('address', 'is', null).limit(500);
      if (r && !r.error) setRegions(regionChoices((r.data as Array<{ address: string | null }>).map((p) => p.address)));
    })();
  }, []);

  const recommend = useCallback(async (c: Conditions, at: Notice['at']) => {
    const mine = ++turn.current;
    Keyboard.dismiss();
    setBusy('recommend');
    setError(null);
    setPicks(null);
    const r = await withPollsAuth((t) => pollsClient.recommend(c, t), authDeps);
    const polls = await planned.current;
    if (mine !== turn.current) return;
    setBusy(null);
    if (!r.ok) {
      setError({ ...describePollsFailure(r), at });
      return;
    }
    setKakao(r.kakao);
    setArea(r.area);
    setRegion(r.region);
    const next = withPinned(pinnedRef.current, withoutPlanned({ picked: r.candidates, spares: r.spares }, polls, pinnedRef.current));
    if (next.picked.length === 0) {
      setError({ title: '조건에 맞는 곳을 찾지 못했어요', message: '동네 이름을 역이나 동으로 바꾸거나 종류를 넓혀 보세요.', at });
      return;
    }
    revealPicks.current = true;
    setFixing(false);
    setPicks(next);
  }, []);

  const parse = useCallback(async (raw: string) => {
    const t = raw.trim();
    if (t === '' || sending.current) return;
    const mine = ++turn.current;
    // 결과와 실패 안내, 버튼이 키보드 뒤로 가지 않게 한다
    Keyboard.dismiss();
    setBusy('parse');
    setError(null);
    setPicks(null);
    setHint(null);
    const r = await withPollsAuth((token) => pollsClient.parse(t, token), authDeps);
    if (mine !== turn.current) return;
    setBusy(null);
    if (!r.ok) {
      setError({ ...describePollsFailure(r), at: 'find' });
      return;
    }
    parsed.current = t;
    const merged = r.understood ? mergeConditions(condRef.current, r.conditions) : condRef.current;
    setHint(parseNotice(r.understood, r.reason, merged, r));
    // 지역을 찾지 못했으면 바로 고를 수 있게 조건을 펼친다
    if (!r.understood || merged.region === null) setEditing(true);
    if (!r.understood) return;
    setCond(merged);
    if (merged.region !== null) void recommend(merged, 'find');
  }, [recommend]);

  // 보내기의 실패 안내는 내용의 끝에 있어 끝으로 스크롤해 보여 준다
  useEffect(() => {
    if (error === null || error.at !== 'send') return;
    const frame = requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: !reduced }));
    return () => cancelAnimationFrame(frame);
  }, [error, reduced]);

  /** 장소 내용은 본인 장소에서 다시 읽는다. 읽지 못하면 null */
  const loadPinned = useCallback(async (ids: readonly string[]): Promise<Candidate[] | null> => {
    const r = await supabase?.from('places').select(PINNED_COLUMNS).eq('user_id', userId).in('id', [...ids]);
    if (!r || r.error) return null;
    const list = pinnedCandidates(r.data, ids);
    pinnedRef.current = list;
    setPinned(list);
    return list;
  }, [userId]);

  /** 둘 다 찜한 곳에서 왔을 때: 그 장소의 지역으로 나머지 후보를 추천받는다 */
  const openPinned = useCallback(async (ids: readonly string[]) => {
    const mine = ++turn.current;
    setBusy('parse');
    const list = await loadPinned(ids);
    if (mine !== turn.current) return;
    setBusy(null);
    if (!list || list.length === 0) {
      setError({ title: `${handoffLabel(start.kind)}을 불러오지 못했어요`, message: '뒤로 가서 다시 눌러 주세요.', at: 'find' });
      return;
    }
    const c = { ...EMPTY_CONDITIONS, region: regionChoices([list[0].address], 1)[0] ?? null };
    setHint(`${pinnedHint(start.kind, list.length)}${c.region === null ? ' 지역을 적고 추천 받기를 눌러 주세요.' : ''}`);
    setCond(c);
    if (c.region === null) setEditing(true);
    else void recommend(c, 'find');
  }, [loadPinned, recommend, start]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current || draft) return;
    started.current = true;
    if (start.places.length > 0) void openPinned(start.places);
    else if (start.text !== '') void parse(start.text);
  }, [start, draft, parse, openPinned]);

  // 화면을 떠날 때 쓰던 문장과 고르던 후보를 기억한다. 보낸 뒤에는 지운다
  const sent = useRef(false);
  const request = useRef<{ picks: Picks; id: string } | null>(draft?.requestId && draft.picks ? { picks: draft.picks, id: draft.requestId } : null);
  const latest = useRef<Parameters<typeof keepPollDraft>[1] | null>(null);
  latest.current =
    picks && region
      ? { text, conditions: cond, picks, area, region, kakao, requestId: request.current?.picks === picks ? request.current.id : null }
      : text.trim() !== ''
        ? { text, conditions: cond, picks: null, area: null, region: null, kakao: 'ok', requestId: null }
        : null;
  useEffect(
    () => () => {
      if (latest.current && !sent.current) keepPollDraft(userId, latest.current);
      else clearPollDraft();
    },
    [userId],
  );

  const change = (patch: Partial<Conditions>) => {
    if (sending.current) return;
    turn.current += 1;
    setBusy(null);
    setPicks(null);
    setError(null);
    setHint(null);
    setCond((c) => ({ ...c, ...patch }));
  };
  const ready = { ...cond, region: cond.region?.trim() || null, keyword: cond.keyword?.trim() || null };

  /** 추천 받기 한 번: 새 문장이면 조건부터 찾고(지역이 있으면 이어서 추천), 아니면 지금 조건으로 바로 추천받는다 */
  const find = () => {
    if (busy !== null || sending.current) return;
    if (needsParse(text, parsed.current)) {
      void parse(text);
      return;
    }
    if (ready.region === null) {
      setEditing(true);
      setError({ title: '어느 동네인지 알려 주세요', message: '문장에 동네를 적거나 아래에서 지역을 골라 주세요.', at: 'find' });
      return;
    }
    void recommend(ready, 'find');
  };
  const summary = conditionSummary(cond);
  const regionOptions = useMemo(() => regions.map((r) => ({ value: r, label: r, accessibilityLabel: `지역 ${r}` })), [regions]);

  // 응답을 받지 못해 다시 보내도 투표가 두 개 생기지 않도록 같은 후보에는 같은 요청 id를 사용한다
  const choosing = useRef(false);
  const sender = useSendPlan({ poll: null, draft: friend === null, onPoll: () => undefined, here: () => focused.current });
  /** 앱 친구가 있으면 친구를 고르는 것이 먼저다 */
  const toApp = friend !== null || sender.toApp;
  const send = async (confirmedPlaceIds: string[], to: SendChoice) => {
    if (!picks || !region || sending.current) return;
    sending.current = true;
    setBusy('send');
    setError(null);
    if (request.current?.picks !== picks) request.current = { picks, id: newRequestId() };
    const requestId = request.current.id;
    const r = await withPollsAuth((t) => pollsClient.create(ready, region, picks.picked, confirmedPlaceIds, requestId, t), authDeps);
    if (!r.ok) {
      // 추천받은 뒤 지우거나 고친 장소는 다시 추천받지 않고 후보에서만 맞춘다
      const stale = r.error.code === 'NOT_FOUND' || r.error.code === 'CONFIRM_REQUIRED' ? await syncPicks(picks, r.error.code) : null;
      sending.current = false;
      setBusy(null);
      haptic('error');
      setError({ ...(stale ?? describePollsFailure(r)), at: 'send' });
      return;
    }
    haptic('success');
    sent.current = true;
    clearPollDraft();
    if (focused.current) {
      // 친구 화면에서 시작했으면 그 친구의 앱으로 보내고, 보낼 수 없는 서버면 공유 창을 연다
      let share = to.link || to.pairIds.length === 0 || !Array.isArray(r.poll.votePairIds);
      if (to.pairIds.length > 0 && Array.isArray(r.poll.votePairIds)) await sender.deliver(r.poll, to.pairIds, () => { share = true; });
      if (share && focused.current) await sharePoll(r.poll);
      router.replace(pollRoute(r.poll.id, friend?.id ?? null) as never);
      void planSaved(r.poll.date, false);
    }
    sending.current = false;
    setBusy(null);
  };

  /** 저장 장소 후보를 다시 읽어 지운 곳을 빼고 고친 곳을 바꾼 뒤 안내를 돌려준다 */
  const syncPicks = async (before: Picks, code: 'NOT_FOUND' | 'CONFIRM_REQUIRED'): Promise<{ title: string; message: string } | null> => {
    const ids = savedIds(before);
    const read = await supabase?.from('places').select(PINNED_COLUMNS).eq('user_id', userId).in('id', ids);
    if (!read || read.error) return { title: '장소를 확인하지 못했어요', message: '인터넷 연결을 확인하고 다시 보내 주세요.' };
    const { picks: next, gone } = syncSaved(before, read.data);
    if (code === 'NOT_FOUND' && gone.length === 0) {
      return { title: '후보 중 더는 쓸 수 없는 곳이 있어요', message: "어느 곳인지 확인하지 못했어요. '다시 추천 받기'를 눌러 후보를 새로 골라 주세요." };
    }
    setPicks(next);
    keepPinned(pinnedCandidates(read.data, pinned.map((c) => c.place_id).filter((v): v is string => v !== null)));
    return gone.length > 0
      ? { title: '지운 곳을 후보에서 뺐어요', message: `내 장소에서 지운 곳: ${gone.join(', ')}. 후보를 확인하고 다시 보내 주세요.` }
      : null;
  };

  const onSend = async (link: boolean) => {
    if (!picks || sending.current || choosing.current) return;
    choosing.current = true;
    const to: SendChoice | null = link ? { pairIds: [], link: true } : friend ? { pairIds: [friend.id], link: false } : await sender.choose();
    choosing.current = false;
    if (to === null) return;
    const manual = manualNames(picks.picked);
    const manualIds = picks.picked.filter((c) => c.manual).map((c) => c.place_id).filter((v): v is string => v !== null);
    if (manual.length === 0) {
      void send([], to);
      return;
    }
    Alert.alert(
      '이 장소를 공개해도 될까요?',
      `직접 추가하거나 고친 곳: ${manual.join(', ')}\n\n링크를 받은 사람은 이름과 주소를 볼 수 있으니 집이나 회사 주소라면 빼 주세요.`,
      [{ text: '돌아가기', style: 'cancel' }, { text: '공개하고 보내기', onPress: () => void send(manualIds, to) }],
    );
  };

  /** 남은 둘 다 찜한 곳만 다음 추천에 넣고, 줄었으면 안내의 수도 맞춘다 */
  const keepPinned = (list: Candidate[]) => {
    if (list.length !== pinned.length) setHint(list.length > 0 ? pinnedHint(start.kind, list.length) : null);
    setPinned(list);
  };

  /** 문장을 고치기 시작하면 앞 문장의 안내를 지워 버튼이 다시 키보드 위로 올라오게 한다 */
  const changeText = (t: string) => {
    setText(t);
    setHint(null);
    setError((e) => (e?.at === 'find' ? null : e));
  };
  /** 후보에서 뺀 둘 다 찜한 곳은 다시 추천받아도 넣지 않는다 */
  const drop = (c: Candidate, next: Picks) => {
    keepPinned(pinned.filter((p) => p.place_id !== c.place_id));
    setPicks(next);
  };

  const count = picks?.picked.length ?? 0;
  /** 저장한 한 곳만 남았으면 투표 없이 보낼 수 있다 */
  const onlyId = count === 1 ? picks?.picked[0].place_id ?? null : null;
  const savedCount = picks?.picked.filter((c) => c.source === 'saved').length ?? 0;
  const tools = pickToolsOpen(fixing, count);
  const toolsToggle = pickToolsToggle(fixing, count);

  const notice = (at: Notice['at']) => (error?.at === at ? <Message tone="error" title={error.title} body={error.message} /> : null);

  return (
    <KeyboardFormScroll ref={scroll} style={styles.flex} contentContainerStyle={styles.padded}>
      <Card style={styles.card}>
        <PromptInput value={text} onChange={changeText} onSubmit={find} />
        {hint ? (
          <Text style={styles.hint} accessibilityRole="alert">
            {hint}
          </Text>
        ) : null}
        <PressableScale
          feedback="row"
          accessibilityRole="button"
          accessibilityState={{ expanded: editing }}
          accessibilityLabel={summary ? `조건 ${summary}` : '조건 직접 고르기'}
          accessibilityHint={editing ? '조건 고르기를 접어요' : '지역, 종류, 날짜를 직접 골라요'}
          onPress={() => setEditing((v) => !v)}
          style={styles.condRow}
        >
          <Text style={summary ? styles.condText : styles.condPlaceholder} numberOfLines={2}>
            {summary ?? '조건 직접 고르기'}
          </Text>
          {editing || summary ? <Text style={styles.condLink}>{editing ? '접기' : '고치기'}</Text> : null}
        </PressableScale>
        {editing ? (
          <View style={styles.block}>
            <KeyboardBlock style={styles.field}>
              <Text style={styles.label}>지역 (꼭 필요해요)</Text>
              <TextInput
                value={cond.region ?? ''}
                onChangeText={(t) => change({ region: t === '' ? null : t })}
                placeholder="예: 성수, 강릉, 연남동"
                placeholderTextColor={colors.textTertiary}
                selectionColor={colors.accent}
                keyboardAppearance={scheme}
                maxLength={REGION_MAX}
                style={styles.input}
                accessibilityLabel="지역"
              />
            </KeyboardBlock>
            {regionOptions.length > 0 ? (
              <ChoiceChips title="저장한 곳이 많은 지역" choices={regionOptions} selected={new Set(cond.region ? [cond.region] : [])} onToggle={(v) => change({ region: v })} />
            ) : null}
            <ChoiceChips
              title="종류"
              choices={[{ value: '', label: '아무거나' }, ...POLL_KINDS.map((k) => ({ value: k, label: POLL_KIND_LABEL[k] }))]}
              selected={new Set([cond.kind ?? ''])}
              onToggle={(v) => change({ kind: v === '' ? null : (v as PollKind) })}
            />
            <DateChips title="날짜" date={cond.date} onPick={(v) => change({ date: v })} />
            <KeyboardBlock style={styles.field}>
              <Text style={styles.label}>더 자세히 (선택)</Text>
              <TextInput
                value={cond.keyword ?? ''}
                onChangeText={(t) => change({ keyword: t === '' ? null : t })}
                placeholder="예: 파스타, 전시"
                placeholderTextColor={colors.textTertiary}
                selectionColor={colors.accent}
                keyboardAppearance={scheme}
                maxLength={KEYWORD_MAX}
                style={styles.input}
                accessibilityLabel="음식이나 장소 종류"
              />
            </KeyboardBlock>
          </View>
        ) : null}
        <KeyboardBlock style={styles.block}>
          {notice('find')}
          <Button
            label={busy === 'parse' ? '조건 찾는 중…' : busy === 'recommend' ? '고르는 중…' : picks ? '다시 추천 받기' : '추천 받기'}
            variant={picks ? 'secondary' : 'primary'}
            onPress={find}
            disabled={busy !== null || (text.trim() === '' && ready.region === null)}
            accessibilityHint="문장에서 동네와 날짜를 찾아 바로 후보를 골라요"
          />
        </KeyboardBlock>
      </Card>

      {busy === 'parse' || busy === 'recommend' ? <ActivityIndicator color={colors.accent} accessibilityLabel="추천할 곳을 고르는 중" /> : null}

      {picks ? (
        <View
          style={styles.section}
          onLayout={(e) => {
            if (!revealPicks.current) return;
            revealPicks.current = false;
            const y = Math.max(0, e.nativeEvent.layout.y - spacing.md);
            requestAnimationFrame(() => scroll.current?.scrollTo({ y, animated: !reduced }));
          }}
        >
          <Text style={styles.sectionTitle} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">
            {savedCount > 0 ? `${count}곳 중 ${savedCount}곳은 저장해 둔 곳이에요` : `새로운 곳 ${count}곳을 찾았어요`}
          </Text>
          {areaNotice(area) ? <Text style={styles.hint}>{areaNotice(area)}</Text> : null}
          {kakao !== 'ok' ? <Text style={styles.hint}>카카오 검색 결과를 모두 가져오지 못해 찾은 곳만 보여 드려요.</Text> : null}
          {picks.picked.map((c, i) => (
            <PollPlaceCard key={`${c.source}-${c.place_id ?? c.place_name}-${c.address ?? ''}`} place={c} line={candidateLine(c) || undefined} photo={c.place_id ? photos.get(c.place_id) : null} badge={pinned.some((p) => p.place_id === c.place_id) ? handoffLabel(start.kind) : c.source === 'saved' ? '저장한 곳' : undefined}>
              {tools ? <TextLink label="바꾸기" a11y={`${c.place_name} 다른 곳으로 바꾸기`} disabled={busy !== null || picks.spares.length === 0} onPress={() => drop(c, swapPick(picks, i))} /> : null}
              {tools ? <TextLink label="빼기" a11y={`${c.place_name} 후보에서 빼기`} disabled={busy !== null} onPress={() => drop(c, removePick(picks, i))} /> : null}
            </PollPlaceCard>
          ))}
          {toolsToggle ? <LinkRow><ActionLink label={toolsToggle.label} accessibilityLabel={toolsToggle.a11y} disabled={busy !== null} onPress={() => setFixing((v) => !v)} /></LinkRow> : null}
          {tools && count < OPTIONS_MAX && picks.spares.length > 0 ? <Button label="후보 하나 더 넣기" variant="secondary" disabled={busy !== null} onPress={() => setPicks(addPick(picks))} /> : null}
          {count < OPTIONS_MIN ? <Text style={styles.hint}>투표로 보내려면 후보가 {OPTIONS_MIN}곳 이상 있어야 해요.</Text> : null}
          {onlyId ? <Button label="같이 가자고 하기" disabled={busy !== null} onPress={() => router.push(planRoute({ placeId: onlyId }, friend?.id ?? null) as never)} /> : null}
          <Text style={styles.hint}>링크를 받은 사람은 장소의 이름, 주소, 종류, 지도 링크를 볼 수 있어요. 내 이름과 메모, 저장한 영상은 보이지 않아요.</Text>
          <Button label={busy === 'send' ? (toApp ? '보내는 중…' : '링크 만드는 중…') : friend ? `${friend.nickname} 님에게 투표 보내기` : toApp ? '친구에게 보내기' : '투표로 보내기'} variant={onlyId ? 'secondary' : 'primary'} onPress={() => void onSend(false)} disabled={busy !== null || count < OPTIONS_MIN || sender.looking} accessibilityHint={toApp ? '투표를 만들어 친구의 앱으로 보내요' : '투표 링크를 만들고 카카오톡 같은 앱으로 공유해요'} />
          {toApp ? <LinkRow><ActionLink label="링크로 보내기" accessibilityLabel="친구의 앱 대신 투표 링크로 보내기" disabled={busy !== null || count < OPTIONS_MIN} onPress={() => void onSend(true)} /></LinkRow> : null}
          <Text style={styles.small}>약속 날짜가 끝나거나 7일이 지나면 마감해요. 만든 지 14일이 지나면 링크가 열리지 않고, 장소와 날짜를 정한 약속은 날짜 3일 뒤까지 열려요. 그 뒤에는 투표를 순서대로 지워요.</Text>
        </View>
      ) : null}
      {sender.status(() => undefined)}
      {notice('send')}
    </KeyboardFormScroll>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    card: { gap: spacing.lg, padding: spacing.lg },
    condRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: size.minTouch },
    condText: { flex: 1, fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    condPlaceholder: { flex: 1, fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    condLink: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
    block: { gap: spacing.lg },
    section: { gap: spacing.md },
    sectionTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    small: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
    hint: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    field: { gap: spacing.sm },
    label: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    input: {
      minHeight: size.minTouch,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
    },
  });
