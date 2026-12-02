import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, Keyboard, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ChoiceChips } from '@/components/ChoiceChips';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { Message } from '@/components/Message';
import { PollPlaceCard, TextLink } from '@/components/PollPlaceCard';
import { PromptInput } from '@/components/PromptInput';
import { authDeps, useSession } from '@/lib/auth';
import { haptic } from '@/lib/haptics';
import {
  addPick, areaNotice, dateChoices, describePollsFailure, EMPTY_CONDITIONS, KEYWORD_MAX, manualNames, mergeConditions, newRequestId, OPTIONS_MAX, OPTIONS_MIN, parseNotice, POLL_KIND_LABEL, POLL_KINDS,
  pollsClient, REGION_MAX, regionChoices, removePick, swapPick, takeHandoffPrompt, withPollsAuth, type Conditions, type KakaoState, type Picks, type PollKind, type SignedRegion,
} from '@/lib/polls';
import { sharePoll } from '@/lib/pollShare';
import { supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** at: 안내를 표시할 묶음. 키보드가 올라와도 보이도록 누른 버튼과 같은 묶음에 표시 */
type Notice = { title: string; message: string; at: 'parse' | 'recommend' | 'send' };

/**
 * 추천 받기 (/poll/new): 문장 → 조건 칩(고칠 수 있음) → 후보(빼기·바꾸기) → "투표로 보내기"(링크 + 공유 창) → /poll/[id].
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
        <Message title="로그인이 필요해요" body="카카오로 로그인하면 저장한 곳에서 추천을 받고 투표를 보낼 수 있어요.">
          <Button label="로그인하러 가기" onPress={() => router.navigate('/my')} />
        </Message>
      </View>
    );
  }
  return <NewPoll />;
}

function NewPoll() {
  // 홈에서 넘긴 문장만 자동으로 실행한다 (외부 링크로 열면 빈 입력칸)
  const [initial] = useState(() => takeHandoffPrompt() ?? '');
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [text, setText] = useState(initial);
  const [cond, setCond] = useState<Conditions>(EMPTY_CONDITIONS);
  const [regions, setRegions] = useState<string[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState<'parse' | 'recommend' | 'send' | null>(null);
  const [error, setError] = useState<Notice | null>(null);
  const [picks, setPicks] = useState<Picks | null>(null);
  const [area, setArea] = useState<string | null>(null);
  /** 후보와 함께 받은 제목 지역. create 에 그대로 보낸다 */
  const [region, setRegion] = useState<SignedRegion | null>(null);
  const [kakao, setKakao] = useState<KakaoState>('ok');
  const scroll = useRef<ScrollViewInstance>(null);
  const reduced = useReducedMotion();
  /** 키보드가 닫힌 뒤 화면 아래에 생긴 후보를 놓치지 않도록 새 후보를 그린 뒤 그 위치로 스크롤할지 여부 */
  const revealPicks = useRef(false);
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

  useEffect(() => {
    void (async () => {
      const r = await supabase?.from('places').select('address').not('address', 'is', null).limit(500);
      if (r && !r.error) setRegions(regionChoices((r.data as Array<{ address: string | null }>).map((p) => p.address)));
    })();
  }, []);

  const recommend = useCallback(async (c: Conditions, at: 'parse' | 'recommend') => {
    const mine = ++turn.current;
    Keyboard.dismiss();
    setBusy('recommend');
    setError(null);
    setPicks(null);
    const r = await withPollsAuth((t) => pollsClient.recommend(c, t), authDeps);
    if (mine !== turn.current) return;
    setBusy(null);
    if (!r.ok) {
      setError({ ...describePollsFailure(r), at });
      return;
    }
    setKakao(r.kakao);
    setArea(r.area);
    setRegion(r.region);
    if (r.candidates.length === 0) {
      setError({ title: '조건에 맞는 곳을 찾지 못했어요', message: '동네 이름을 역이나 동으로 바꾸거나 종류를 넓혀 보세요.', at });
      return;
    }
    revealPicks.current = true;
    setPicks({ picked: r.candidates, spares: r.spares });
  }, []);

  const parse = useCallback(async (raw: string) => {
    const t = raw.trim();
    if (t === '' || sending.current) return;
    const mine = ++turn.current;
    setBusy('parse');
    setError(null);
    setPicks(null);
    setHint(null);
    const r = await withPollsAuth((token) => pollsClient.parse(t, token), authDeps);
    if (mine !== turn.current) return;
    setBusy(null);
    if (!r.ok) {
      setError({ ...describePollsFailure(r), at: 'parse' });
      return;
    }
    const merged = r.understood ? mergeConditions(condRef.current, r.conditions) : condRef.current;
    setHint(parseNotice(r.understood, r.reason, merged, r));
    if (!r.understood) return;
    setCond(merged);
    if (merged.region !== null) void recommend(merged, 'parse');
  }, [recommend]);

  // 추천과 보내기의 실패 안내는 내용의 끝에 있어 끝으로 스크롤해 보여 준다
  useEffect(() => {
    if (error === null || error.at === 'parse') return;
    const frame = requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: !reduced }));
    return () => cancelAnimationFrame(frame);
  }, [error, reduced]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current || initial === '') return;
    started.current = true;
    void parse(initial);
  }, [initial, parse]);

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
  const dates = useMemo(() => dateChoices(cond.date), [cond.date]);
  const regionOptions = useMemo(() => regions.map((r) => ({ value: r, label: r, accessibilityLabel: `지역 ${r}` })), [regions]);

  // 응답을 받지 못해 다시 보내도 투표가 두 개 생기지 않도록 같은 후보에는 같은 요청 id를 사용한다
  const request = useRef<{ picks: Picks; id: string } | null>(null);
  const send = async (confirmedPlaceIds: string[]) => {
    if (!picks || !region || sending.current) return;
    sending.current = true;
    setBusy('send');
    setError(null);
    if (request.current?.picks !== picks) request.current = { picks, id: newRequestId() };
    const requestId = request.current.id;
    const r = await withPollsAuth((t) => pollsClient.create(ready, region, picks.picked, confirmedPlaceIds, requestId, t), authDeps);
    if (!r.ok) {
      sending.current = false;
      setBusy(null);
      haptic('error');
      // 추천받은 뒤 장소를 고쳤으면 바뀐 내용으로 다시 확인을 요청한다
      if (r.error.code === 'CONFIRM_REQUIRED') await recommend(ready, 'recommend');
      setError({ ...describePollsFailure(r), at: 'send' });
      return;
    }
    haptic('success');
    if (focused.current) {
      await sharePoll(r.poll);
      router.replace(`/poll/${r.poll.id}`);
    }
    sending.current = false;
    setBusy(null);
  };

  const onSend = () => {
    if (!picks) return;
    const manual = manualNames(picks.picked);
    const manualIds = picks.picked.filter((c) => c.manual).map((c) => c.place_id).filter((v): v is string => v !== null);
    if (manual.length === 0) {
      void send([]);
      return;
    }
    Alert.alert(
      '이 장소를 공개해도 될까요?',
      `${manual.join(', ')}은(는) 직접 추가하거나 고친 곳이에요. 링크를 받은 사람은 이름과 주소를 볼 수 있으니 집이나 회사 주소라면 빼 주세요.`,
      [{ text: '돌아가기', style: 'cancel' }, { text: '공개하고 보내기', onPress: () => void send(manualIds) }],
    );
  };

  const count = picks?.picked.length ?? 0;
  const savedCount = picks?.picked.filter((c) => c.source === 'saved').length ?? 0;

  const notice = (at: Notice['at']) => (error?.at === at ? <Message tone="error" title={error.title} body={error.message} /> : null);

  return (
    <KeyboardFormScroll ref={scroll} style={styles.flex} contentContainerStyle={styles.padded}>
      <Card style={styles.card}>
        <PromptInput value={text} onChange={setText} onSubmit={() => {
          if (busy === null) void parse(text);
        }} />
        {hint ? (
          <Text style={styles.hint} accessibilityRole="alert">
            {hint}
          </Text>
        ) : null}
        {notice('parse')}
        <Button label={busy === 'parse' ? '조건 찾는 중…' : '이 문장으로 찾기'} variant="secondary" onPress={() => void parse(text)} disabled={busy !== null || text.trim() === ''} />
      </Card>

      <View style={styles.box}>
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
        <ChoiceChips title="날짜" choices={dates} selected={new Set([cond.date ?? ''])} onToggle={(v) => change({ date: v === '' ? null : v })} />
        <KeyboardBlock style={styles.block}>
          <View style={styles.field}>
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
          </View>
          {notice('recommend')}
          <Button label={busy === 'recommend' ? '고르는 중…' : picks ? '다시 추천 받기' : '추천 받기'} variant={picks ? 'secondary' : 'primary'} onPress={() => void recommend(ready, 'recommend')} disabled={busy !== null || ready.region === null} />
        </KeyboardBlock>
      </View>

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
          <Text style={styles.sectionTitle} accessibilityRole="header">
            {savedCount > 0 ? `${count}곳 중 ${savedCount}곳은 저장해 둔 곳이에요` : `새로운 곳 ${count}곳을 찾았어요`}
          </Text>
          {areaNotice(area) ? <Text style={styles.hint}>{areaNotice(area)}</Text> : null}
          {kakao !== 'ok' ? <Text style={styles.hint}>카카오 검색 결과를 모두 가져오지 못해 찾은 곳만 보여 드려요.</Text> : null}
          {picks.picked.map((c, i) => (
            <PollPlaceCard key={`${c.source}-${c.place_id ?? c.place_name}-${c.address ?? ''}`} place={c} line={c.reason} badge={c.source === 'saved' ? '저장한 곳' : undefined}>
              <TextLink label="바꾸기" a11y={`${c.place_name} 다른 곳으로 바꾸기`} disabled={busy !== null || picks.spares.length === 0} onPress={() => setPicks(swapPick(picks, i))} />
              <TextLink label="빼기" a11y={`${c.place_name} 후보에서 빼기`} disabled={busy !== null} onPress={() => setPicks(removePick(picks, i))} />
            </PollPlaceCard>
          ))}
          {count < OPTIONS_MAX && picks.spares.length > 0 ? <Button label="후보 하나 더 넣기" variant="secondary" disabled={busy !== null} onPress={() => setPicks(addPick(picks))} /> : null}
          {count < OPTIONS_MIN ? <Text style={styles.hint}>투표로 보내려면 후보가 {OPTIONS_MIN}곳 이상 있어야 해요.</Text> : null}
          <Text style={styles.hint}>링크를 받은 사람은 장소의 이름, 주소, 종류, 지도 링크를 볼 수 있어요. 내 이름과 메모, 저장한 영상은 보이지 않아요. 약속 날짜가 끝나거나 7일이 지나면 마감해요. 14일이 지나면 링크가 열리지 않고 투표는 순서대로 지워요.</Text>
          <Button label={busy === 'send' ? '링크 만드는 중…' : '투표로 보내기'} onPress={onSend} disabled={busy !== null || count < OPTIONS_MIN} accessibilityHint="투표 링크를 만들고 카카오톡 같은 앱으로 공유해요" />
        </View>
      ) : null}
      {notice('send')}
    </KeyboardFormScroll>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    card: { gap: spacing.lg, padding: spacing.lg },
    box: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.lg,
    },
    block: { gap: spacing.lg },
    section: { gap: spacing.md },
    sectionTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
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
