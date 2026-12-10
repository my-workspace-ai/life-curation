import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Keyboard, Platform, StyleSheet, Text, TextInput, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { ChoiceChips, type Choice } from '@/components/ChoiceChips';
import { CourseMapPreview } from '@/components/CourseMap';
import { DraftAddLinks, DraftStopLinks } from '@/components/CourseDraftList';
import { CourseStopRow } from '@/components/CourseStopRow';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { LinkRow, TextLink } from '@/components/friends/FriendUi';
import { LoginPrompt } from '@/components/LoginPrompt';
import { ParkingLine } from '@/components/ParkingLine';
import { Message } from '@/components/Message';
import { authDeps, useSession } from '@/lib/auth';
import { hasCarOfTransport, initialTransport, shouldAskHasCar, type HasCar } from '@/lib/carPreference';
import { hasCarStore, useHasCar } from '@/lib/carPreferenceStore';
import {
  classifyCourseError,
  courseRegions,
  describeCourseError,
  SAVE_COURSE_RPC,
  saveCourseArgs,
  SLOT_LABEL,
  SLOT_ORDER,
  TASTE_MAX,
  tasteNotice,
  TRANSPORT_LABEL,
  TRANSPORTS,
  uncategorizedNotice,
  type CourseSlot,
  localDateString,
  noneLeft,
  type Transport,
} from '@/lib/course';
import { courseMapVisible, courseTotalLabel, previewNotice } from '@/lib/courseMap';
import { draftOfPlan, newCourseDraft, planWithDraft, swapPool, usableDraft, type EditablePlan, type PlannedInputs } from '@/lib/courseDraft';
import { courseSummary, needsReplan, planInputs, plannedOfDraft, shouldAutoPlan, shouldPlanOnRegion } from '@/lib/courseQuick';
import { haptic } from '@/lib/haptics';
import { selectPostsWithFallback, toSavedPosts, type SavedPost } from '@/lib/myPosts';
import { describePlacesFailure, placesClient, withPlacesAuth } from '@/lib/placesClient';
import { sampleAnalyzePath } from '@/lib/onboarding';
import { openSlots, type CourseDraft } from '@/lib/pollCourse';
import { planSaved } from '@/lib/planReminderSync';
import { SUPABASE_URL, supabase } from '@/lib/supabase';
import { useParking } from '@/lib/useParking';
import { fontSize, fontWeight, lineHeight, radius, segmentControl, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

const PARTY_CHOICES: Choice[] = [
  { value: '', label: '정하지 않음', accessibilityLabel: '인원 정하지 않음' },
  ...[1, 2, 3, 4].map((n) => ({ value: String(n), label: `${n}명` })),
  { value: '5', label: '5명 이상' },
];

/**
 * 코스 만들기 (/course/new). 입력을 먼저 받지 않고 완성된 코스부터 보여 준다 (docs/product/ux-simplify.md 9절).
 * - 열 때: 이어서 볼 코스(newCourseDraft)가 있으면 그대로 보여 주고, 없으면 저장한 곳이 가장 많은 동네로 한 번 짠다.
 *   이동수단은 기억한 값(lc.hasCar, 처음이면 걷기)이고 취향은 보내지 않는다 (AI 한도를 쓰지 않게).
 * - 맨 위: 동네 칩 한 줄(누르면 그 동네로 바로 다시 짠다) + "점심·볼거리·카페·저녁 · 걸어서" 요약 + "바꾸기".
 *   "바꾸기"를 누르면 코스 구성·이동수단·인원·취향이 펼쳐진다. 짠 코스와 값이 다르면 "다시 짜기"를 보인다(취향 포함).
 *   펼친 값을 바꿔도 미리보기는 지우지 않고, 저장은 마지막으로 짠 코스로 한다.
 * - 결과: 순서·직선 거리·지도, 칸마다 바꾸기·빼기·추가. 처음 한 번만 결과 머리 아래에서 "차로 다니세요?"를 묻고,
 *   답하면 기기에 기억하고(lc.hasCar) 그 이동수단으로 다시 짠다. 자동차 코스면 주차장 한 줄을 붙인다 (places parking action).
 * - 저장: 이름 칸 없이 기본 이름("성수 코스")으로 "이 코스 저장"(rpc/save_course) → /course/[id]. 날짜는 코스 상세 ⋯에서 정한다.
 * 코스는 places 함수 course action 이 규칙 기반으로 짠다 (docs/api-contract.md "코스 만들기 — course action").
 */
export default function NewCourseScreen() {
  const session = useSession();
  const hasCar = useHasCar();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [posts, setPosts] = useState<SavedPost[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    const client = supabase;
    const { data, error } = await selectPostsWithFallback((select) =>
      client.from('posts').select(select).order('created_at', { ascending: false }).order('position', { referencedTable: 'places', ascending: true }),
    );
    if (error) {
      console.log(`[course] posts error=${error.message}`);
      setLoadError(error.message);
      return;
    }
    setLoadError(null);
    setPosts(toSavedPosts(data, SUPABASE_URL));
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (session && posts === null) void load();
    }, [load, session, posts]),
  );

  if (!session) {
    return (
      <View style={[styles.flex, styles.padded]}>
        {session === undefined ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
        ) : (
          <LoginPrompt path="/course/new" body="카카오로 로그인하면 저장한 곳으로 코스를 만들 수 있어요." />
        )}
      </View>
    );
  }
  if (loadError) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Message tone="error" title="저장한 장소를 불러오지 못했어요" body={loadError}>
          <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
        </Message>
      </View>
    );
  }
  if (posts === null || hasCar === undefined) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="저장한 장소 불러오는 중" />
      </View>
    );
  }
  return <CourseForm key={session.user.id} userId={session.user.id} posts={posts} hasCar={hasCar} />;
}

function CourseForm({ userId, posts, hasCar }: { userId: string; posts: SavedPost[]; hasCar: HasCar }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  // 날짜는 이 화면에서 고르지 않는다. 후보는 오늘 기준으로 고른다
  const regions = useMemo(() => courseRegions(posts, null), [posts]);
  const none = regions.length === 0;

  // 뒤로 밀어 떠났다 와도 고르던 값과 짠 코스를 이어서 보여 준다
  const [draft] = useState(() => usableDraft(newCourseDraft.read(userId), regions, localDateString(new Date())));
  // 이어서 본 코스에 날짜가 있었으면 그대로 저장에 넘긴다 (새로 짜는 코스는 날짜 없음)
  const date = draft?.date ?? null;
  const [region, setRegion] = useState<string | null>(draft?.region ?? regions[0]?.region ?? null);
  const [slots, setSlots] = useState<ReadonlySet<CourseSlot>>(() => new Set(draft?.slots ?? SLOT_ORDER));
  const [transport, setTransport] = useState<Transport>(() => initialTransport(draft?.transport, hasCar));
  const [party, setParty] = useState<string>(draft?.party ?? '');
  const [taste, setTaste] = useState(draft?.taste ?? '');
  const [plan, setPlan] = useState<EditablePlan | null>(draft?.plan ?? null);
  /** plan 을 짠 값. 펼친 값과 다르면 "다시 짜기"를 보인다 */
  const [planned, setPlanned] = useState<PlannedInputs | null>(() => plannedOfDraft(draft));
  /** "바꾸기"로 펼친 상태 */
  const [open, setOpen] = useState(false);
  // 처음 한 번만 묻는다. 답하거나 이동수단 칩을 누르면 닫는다
  const [askCar, setAskCar] = useState(() => shouldAskHasCar(hasCar, draft !== null));
  const stackAsk = useWindowDimensions().fontScale >= segmentControl.stackFontScale;
  const scroll = useRef<ScrollViewInstance | null>(null);
  const reveal = useRef(false);
  const reduced = useReducedMotion();
  /** 다시 짤 때마다 결과를 새로 그려 위치를 다시 잰다 */
  const [planTurn, setPlanTurn] = useState(0);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<{ title: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ title: string; message: string } | null>(null);
  /** 마지막으로 짜려던 값 ("다시 시도") */
  const lastAttempt = useRef<PlannedInputs | null>(null);
  /** 늦게 온 응답이 새 요청의 결과를 덮지 않게 */
  const turn = useRef(0);

  const placesOf = (name: string | null) => regions.find((r) => r.region === name)?.places ?? [];
  const plannedRegion = planned?.region ?? region;
  const plannedPlaces = placesOf(plannedRegion);
  const plannedIds = plannedPlaces.map((p) => p.id);

  // 고르던 값을 기억한다. 저장한 뒤에는 지운다
  const saved = useRef(false);
  const touched = useRef(draft !== null);
  const latest = useRef<Parameters<typeof newCourseDraft.keep>[1] | null>(null);
  latest.current = { region, excluded: [], slots: [...slots], transport, date, party, taste, plan, title: '', planned };
  const initial = useRef(JSON.stringify(latest.current));
  touched.current = touched.current || JSON.stringify(latest.current) !== initial.current;
  useEffect(
    () => () => {
      if (latest.current && touched.current && !saved.current) newCourseDraft.keep(userId, latest.current);
      else newCourseDraft.clear();
    },
    [userId],
  );

  /** 결과나 오류 위치로 옮긴다 (펼친 칸 아래에 생길 때) */
  const onResultLayout = (y: number) => {
    if (!reveal.current) return;
    reveal.current = false;
    scroll.current?.scrollTo({ y: Math.max(0, y - spacing.lg), animated: !reduced });
  };
  const fail = (e: { title: string; message: string }, scrollTo: boolean) => {
    reveal.current = scrollTo;
    setPlanError(e);
    AccessibilityInfo.announceForAccessibility(`${e.title}. ${e.message}`);
  };

  const runPlan = async (inputs: PlannedInputs, scrollTo: boolean) => {
    const placeIds = placesOf(inputs.region).map((p) => p.id);
    if (placeIds.length === 0 || inputs.slots.length === 0) return;
    Keyboard.dismiss();
    const mine = ++turn.current;
    lastAttempt.current = inputs;
    // 다른 동네로 짜면 이전 동네의 코스를 저장하지 않게 지운다
    if (inputs.region !== planned?.region) {
      setPlan(null);
      setPlanned(null);
    }
    setPlanning(true);
    setPlanError(null);
    setSaveError(null);
    const r = await withPlacesAuth((t) => placesClient.course(placeIds, inputs.slots, inputs.transport, t, inputs.taste || null), authDeps);
    if (mine !== turn.current) return;
    setPlanning(false);
    if (!r.ok) {
      const d = describePlacesFailure(r);
      fail({ title: r.error.code === 'NOT_DEPLOYED' ? '코스 만들기를 아직 쓸 수 없어요' : d.title, message: d.message }, scrollTo);
      return;
    }
    if (r.plan.stops.length === 0) {
      fail({ title: '코스를 짜지 못했어요', message: '근처에서 맞는 가게를 찾지 못했어요. "바꾸기"에서 칸이나 이동수단을 바꿔 다시 짜 주세요.' }, scrollTo);
      return;
    }
    reveal.current = scrollTo;
    setPlanTurn((n) => n + 1);
    setPlan({ ...r.plan, pool: swapPool(posts, new Set(placeIds), r.plan.stops, inputs.transport) });
    setPlanned(inputs);
    AccessibilityInfo.announceForAccessibility(`${inputs.region} 코스를 짰어요. ${r.plan.stops.map((s) => s.place_name).join(', ')}`);
  };

  // 이어서 볼 코스가 없으면 열자마자 한 번 짠다 (취향 없이)
  const autoPlanned = useRef(false);
  useEffect(() => {
    if (autoPlanned.current) return;
    autoPlanned.current = true;
    if (!shouldAutoPlan({ resumedPlan: plan !== null, region, placeCount: placesOf(region).length, slotCount: slots.size }) || region === null) return;
    void runPlan(planInputs({ region, slots, transport, taste }, false), false);
    // 처음 한 번만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (none) {
    return (
      <View style={[styles.flex, styles.padded]}>
        <Message
          title={noneLeft(posts) ? '안 간 곳이 없어요' : '코스를 짤 장소가 없어요'}
          body={
            noneLeft(posts)
              ? '영상을 공유해 가고 싶은 곳을 저장해 주세요.'
              : '지도 위치가 있는 저장 장소가 필요해요. 영상을 공유해 장소를 저장하거나, 내 장소에서 장소를 검색해 추가해 주세요.'
          }
        >
          <Button label="예시 영상으로 해 보기" onPress={() => router.replace(sampleAnalyzePath() as never)} />
          <Button label="내 장소로 가기" variant="secondary" onPress={() => router.replace('/my')} />
        </Message>
      </View>
    );
  }

  const toggleSlot = (value: CourseSlot) =>
    setSlots((set) => {
      const next = new Set(set);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });

  /** 동네 칩: 고른 동네를 다시 누르면 아무것도 하지 않는다 */
  const pickRegion = (v: string) => {
    if (!shouldPlanOnRegion(region, v)) return;
    setRegion(v);
    void runPlan(planInputs({ region: v, slots, transport, taste }, false), false);
  };
  const pickTransport = (t: Transport) => {
    setTransport(t);
    setAskCar(false);
    void hasCarStore.set(hasCarOfTransport(t));
  };
  /** "차로 다니세요?" 답. 기억하고 그 이동수단으로 바로 다시 짠다 */
  const answerCar = (yes: boolean) => {
    haptic('selection');
    const t: Transport = yes ? 'car' : 'walk';
    setTransport(t);
    setAskCar(false);
    void hasCarStore.set(yes);
    const at = planned?.region ?? region;
    if (at !== null && planned?.transport !== t) void runPlan(planInputs({ region: at, slots: planned?.slots ?? slots, transport: t, taste: planned?.taste ?? '' }, true), false);
  };
  const replan = () => {
    if (region === null) return;
    haptic('selection');
    void runPlan(planInputs({ region, slots, transport, taste }, true), true);
  };
  const retry = () => {
    if (lastAttempt.current) void runPlan(lastAttempt.current, true);
  };

  const save = async () => {
    if (!plan || !supabase || !plannedRegion) return;
    setSaving(true);
    setSaveError(null);
    // 이름이 비면 saveCourseArgs 가 기본 이름("성수 코스")을 넣는다
    const args = saveCourseArgs(plan, { title: '', region: plannedRegion, date, partySize: party === '' ? null : Number(party) });
    const { data, error } = await supabase.rpc(SAVE_COURSE_RPC, args);
    setSaving(false);
    if (error || typeof data !== 'string') {
      console.log(`[course] save error=${error?.message ?? 'no id'}`);
      haptic('error');
      setSaveError(describeCourseError(classifyCourseError(error)));
      return;
    }
    haptic('success');
    saved.current = true;
    router.replace(`/course/${data}`);
    void planSaved(date);
  };

  // 바꾸거나 뺀 코스. 서버를 다시 부르지 않는다
  const edited = plan ? draftOfPlan(plan, new Set(plannedIds)) : null;
  const edit = (next: CourseDraft) => {
    haptic('selection');
    setPlan((p) => (p ? planWithDraft(p, next) : p));
    setSaveError(null);
    AccessibilityInfo.announceForAccessibility(`코스를 바꿨어요. ${next.stops.map((s) => s.place_name).join(', ')}`);
  };
  const unfilled = edited ? edited.missing.filter((s) => !openSlots(edited).includes(s)) : [];

  const parking = useParking(plan ? plan.stops : null, plan?.transport ?? 'walk');
  const total = plan ? courseTotalLabel(plan.stops.map((s) => s.leg_distance_m), plan.transport) : null;
  const notice = plan ? previewNotice(plan.stops.length, courseMapVisible(Platform.OS, plan.stops)) : null;
  const summary = courseSummary({ slots, transport, party });
  const showReplan = plan !== null && !planning && needsReplan(planned, { region, slots, transport, taste });
  const uncategorized = uncategorizedNotice(plannedPlaces, plannedIds);

  return (
    <KeyboardFormScroll ref={scroll} style={styles.flex} contentContainerStyle={styles.padded}>
      <View style={styles.card}>
        <ChoiceChips
          title="동네"
          oneLine
          disabled={saving}
          choices={regions.map((r) => ({ value: r.region, label: `${r.region} ${r.places.length}`, accessibilityLabel: `동네 ${r.region}, 저장한 곳 ${r.places.length}곳` }))}
          selected={new Set(region ? [region] : [])}
          onToggle={pickRegion}
        />
        <View style={styles.summaryRow}>
          <Text style={styles.summaryText} lineBreakStrategyIOS="hangul-word" accessibilityLabel={`코스 구성 ${summary}`}>{summary}</Text>
          <LinkRow>
            <TextLink
              label={open ? '접기' : '바꾸기'}
              accessibilityLabel={open ? '코스 구성·이동수단·인원·취향 접기' : '코스 구성·이동수단·인원·취향 바꾸기'}
              onPress={() => setOpen((o) => !o)}
            />
          </LinkRow>
        </View>
        {open ? (
          <>
            <ChoiceChips
              title="코스 구성"
              multiple
              choices={SLOT_ORDER.map((s) => ({ value: s, label: SLOT_LABEL[s] }))}
              selected={slots}
              onToggle={(v) => toggleSlot(v as CourseSlot)}
            />
            <ChoiceChips
              title="이동수단"
              choices={TRANSPORTS.map((t) => ({ value: t, label: TRANSPORT_LABEL[t] }))}
              selected={new Set([transport])}
              onToggle={(v) => pickTransport(v as Transport)}
            />
            <ChoiceChips title="인원" choices={PARTY_CHOICES} selected={new Set([party])} onToggle={setParty} />
            <KeyboardBlock style={styles.field}>
              <Text style={styles.label}>취향 (선택)</Text>
              <TextInput
                value={taste}
                onChangeText={setTaste}
                placeholder="예: 조용한 곳 위주로, 비 오는 날이라 실내로"
                placeholderTextColor={colors.textTertiary}
                maxLength={TASTE_MAX}
                style={styles.input}
                accessibilityLabel="코스 취향"
                accessibilityHint="적고 다시 짜기를 누르면 저장한 장소 중 취향에 맞는 곳을 먼저 골라요. 하루 10번까지 쓸 수 있어요"
              />
              <Text style={styles.meta} lineBreakStrategyIOS="hangul-word">적고 "다시 짜기"를 누르면 AI가 저장한 장소 중 취향에 맞는 곳을 먼저 골라요 (하루 10번).</Text>
            </KeyboardBlock>
          </>
        ) : null}
        {slots.size === 0 ? <Text style={styles.hint} lineBreakStrategyIOS="hangul-word">코스 구성에서 칸을 하나 이상 골라 주세요.</Text> : null}
        {showReplan ? (
          <Button
            label="다시 짜기"
            variant="secondary"
            accessibilityHint="바꾼 값으로 코스를 다시 짜요. 지금 보이는 코스는 이전 값으로 짠 코스예요"
            onPress={replan}
            disabled={saving || slots.size === 0}
          />
        ) : null}
      </View>

      {planning ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} accessibilityLabel="코스 짜는 중" />
          <Text style={styles.hint}>코스 짜는 중…</Text>
        </View>
      ) : null}
      {planError && !planning ? (
        <View onLayout={(e) => onResultLayout(e.nativeEvent.layout.y)}>
          <Message tone="error" title={planError.title} body={planError.message}>
            {lastAttempt.current ? <Button label="다시 시도" variant="secondary" onPress={retry} /> : null}
          </Message>
        </View>
      ) : null}

      {plan ? (
        <View key={planTurn} style={styles.section} onLayout={(e) => onResultLayout(e.nativeEvent.layout.y)}>
          <Text style={styles.sectionTitle} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">
            {`${plannedRegion ? `${plannedRegion} ` : ''}추천 코스 · ${TRANSPORT_LABEL[plan.transport]}${total ? ` · ${total}` : ''}`}
          </Text>
          {askCar ? (
            <View style={styles.ask} accessibilityRole="summary">
              <Text style={styles.askTitle} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">차로 다니세요?</Text>
              <Text style={styles.meta} lineBreakStrategyIOS="hangul-word">답에 맞춰 코스를 다시 짤게요. 설정에서 바꿀 수 있어요.</Text>
              <View style={[styles.askButtons, stackAsk && styles.askButtonsStacked]}>
                <View style={stackAsk ? null : styles.flex1}>
                  <Button label="예" variant="secondary" accessibilityLabel="예, 차로 다녀요" onPress={() => answerCar(true)} />
                </View>
                <View style={stackAsk ? null : styles.flex1}>
                  <Button label="아니요" variant="secondary" accessibilityLabel="아니요, 차 없이 다녀요" onPress={() => answerCar(false)} />
                </View>
              </View>
            </View>
          ) : null}
          {plan.taste.summary ? <Text style={styles.summary} lineBreakStrategyIOS="hangul-word">{plan.taste.summary}</Text> : null}
          {tasteNotice(plan.taste) ? <Text style={styles.hint} lineBreakStrategyIOS="hangul-word">{tasteNotice(plan.taste)}</Text> : null}
          <CourseMapPreview stops={plan.stops} />
          {notice ? <Text style={styles.meta}>{notice}</Text> : null}
          <Text style={styles.meta}>영업시간은 지도에서 확인해 주세요.</Text>
          {plan.stops.map((s, i) => (
            <CourseStopRow key={`${s.slot}-${s.place_name}`} stop={s} index={i + 1} transport={plan.transport}>
              <ParkingLine spot={parking.get(i)} />
              {edited ? <DraftStopLinks draft={edited} slot={s.slot} disabled={saving} onChange={edit} /> : null}
            </CourseStopRow>
          ))}
          {edited ? <DraftAddLinks draft={edited} disabled={saving} onChange={edit} /> : null}
          {uncategorized ? <Text style={styles.hint} lineBreakStrategyIOS="hangul-word">{uncategorized}</Text> : null}
          {unfilled.length > 0 ? (
            <Text style={styles.hint} lineBreakStrategyIOS="hangul-word">
              {`${unfilled.map((s) => SLOT_LABEL[s]).join('·')} 칸은 넣을 곳이 없어 비워 뒀어요.`}
            </Text>
          ) : null}

          {saveError ? <Message tone="error" title={saveError.title} body={saveError.message} /> : null}
          <Button label={saving ? '저장 중…' : '이 코스 저장'} onPress={() => void save()} disabled={saving || planning} />
        </View>
      ) : null}
    </KeyboardFormScroll>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    padded: { padding: spacing.xl, gap: spacing.lg },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.lg,
    },
    section: { gap: spacing.md },
    flex1: { flex: 1 },
    ask: { gap: spacing.sm, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.md },
    askTitle: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    askButtons: { flexDirection: 'row', gap: spacing.sm },
    askButtonsStacked: { flexDirection: 'column' },
    summaryRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm, rowGap: spacing.xs },
    summaryText: { flexShrink: 1, fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    sectionTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    hint: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    label: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    field: { gap: spacing.sm },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    summary: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.accentText },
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
