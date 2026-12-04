import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, Keyboard, Platform, StyleSheet, Text, TextInput, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { ChoiceChips, type Choice } from '@/components/ChoiceChips';
import { DateChips } from '@/components/DateChips';
import { CourseMapPreview } from '@/components/CourseMap';
import { DraftAddLinks, DraftStopLinks } from '@/components/CourseDraftList';
import { CourseStopRow } from '@/components/CourseStopRow';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { ParkingLine } from '@/components/ParkingLine';
import { Message } from '@/components/Message';
import { authDeps, useSession } from '@/lib/auth';
import { hasCarOfTransport, initialTransport, shouldAskHasCar, type HasCar } from '@/lib/carPreference';
import { hasCarStore, useHasCar } from '@/lib/carPreferenceStore';
import {
  classifyCourseError,
  COURSE_TITLE_MAX,
  courseRegions,
  defaultCourseTitle,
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
import { draftOfPlan, newCourseDraft, planWithDraft, swapPool, usableDraft, type EditablePlan } from '@/lib/courseDraft';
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
 * 코스 만들기 (/course/new): 동네 → 후보 장소 → 칸(점심·볼거리·카페·저녁) → 이동수단 → 날짜·인원 → "코스 짜기"
 * → 미리보기(순서·직선 거리·지도, 칸마다 바꾸기·빼기) → 제목 → "이 코스 저장"(rpc/save_course) → /course/[id].
 * 코스는 places 함수 course action 이 규칙 기반으로 짠다 (docs/api-contract.md "코스 만들기 — course action").
 * 입력을 바꾸면 미리보기를 지운다 (다른 입력으로 짠 코스를 저장하지 않게).
 * 처음 열면 이동수단 위에서 "차로 다니세요?"를 한 번 묻고 기기에 기억한다(lc.hasCar). 칩으로 바꿔도 기억한다.
 * 자동차 코스면 첫 장소와 차로 오는 장소 아래에 주차장 한 줄을 붙인다 (places 함수 parking action).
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

  // 뒤로 밀어 떠났다 와도 고르던 값과 짠 코스를 이어서 보여 준다
  const [draft] = useState(() => {
    const today = localDateString(new Date());
    const kept = newCourseDraft.read(userId);
    return usableDraft(kept, courseRegions(posts, kept?.date && kept.date >= today ? kept.date : null), today);
  });
  const [date, setDate] = useState<string | null>(draft?.date ?? null);
  // 고른 날짜 전에 끝나는 곳은 후보에서 빠진다
  const regions = useMemo(() => courseRegions(posts, date), [posts, date]);
  const none = useMemo(() => courseRegions(posts).length === 0, [posts]);
  const [region, setRegion] = useState<string | null>(draft?.region ?? regions[0]?.region ?? null);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set(draft?.excluded ?? []));
  const [slots, setSlots] = useState<ReadonlySet<CourseSlot>>(() => new Set(draft?.slots ?? SLOT_ORDER));
  const [transport, setTransport] = useState<Transport>(() => initialTransport(draft?.transport, hasCar));
  // 처음 한 번만 묻는다. 답하거나 칩을 누르면 닫는다
  const [askCar, setAskCar] = useState(() => shouldAskHasCar(hasCar, draft !== null));
  const stackAsk = useWindowDimensions().fontScale >= segmentControl.stackFontScale;
  const pickTransport = (t: Transport) => {
    setTransport(t);
    setAskCar(false);
    void hasCarStore.set(hasCarOfTransport(t));
  };
  const answerCar = (yes: boolean) => {
    haptic('selection');
    setTransport(yes ? 'car' : 'walk');
    setAskCar(false);
    void hasCarStore.set(yes);
  };
  const [party, setParty] = useState<string>(draft?.party ?? '');
  const [taste, setTaste] = useState(draft?.taste ?? '');
  const [plan, setPlan] = useState<EditablePlan | null>(draft?.plan ?? null);
  const scroll = useRef<ScrollViewInstance | null>(null);
  const reveal = useRef(false);
  const reduced = useReducedMotion();
  /** 다시 짤 때마다 결과를 새로 그려 위치를 다시 잰다 */
  const [planTurn, setPlanTurn] = useState(0);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<{ title: string; message: string } | null>(null);
  const [title, setTitle] = useState(draft?.title ?? '');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ title: string; message: string } | null>(null);

  const current = regions.find((r) => r.region === region) ?? null;
  const placeIds = (current?.places ?? []).map((p) => p.id).filter((id) => !excluded.has(id));

  // 입력이 바뀌면 미리보기를 지운다
  const opened = useRef(false);
  useEffect(() => {
    // 처음 그릴 때는 이어서 보여 주는 코스를 지우지 않는다
    if (!opened.current) {
      opened.current = true;
      return;
    }
    setPlan(null);
    setPlanError(null);
    setSaveError(null);
  }, [region, excluded, slots, transport, taste]);

  // 날짜를 바꿔 빠진 곳이 짠 코스에 있으면 다시 짜게 한다
  useEffect(() => {
    const ids = new Set(current?.places.map((p) => p.id));
    setPlan((p) => (p?.stops.some((s) => s.place_id !== null && !ids.has(s.place_id)) ? null : p));
  }, [current, plan]);

  // 고르던 값을 기억한다. 저장한 뒤에는 지운다
  const saved = useRef(false);
  const touched = useRef(draft !== null);
  const latest = useRef<Parameters<typeof newCourseDraft.keep>[1] | null>(null);
  latest.current = { region, excluded: [...excluded], slots: [...slots], transport, date, party, taste, plan, title };
  const initial = useRef(JSON.stringify(latest.current));
  touched.current = touched.current || JSON.stringify(latest.current) !== initial.current;
  useEffect(
    () => () => {
      if (latest.current && touched.current && !saved.current) newCourseDraft.keep(userId, latest.current);
      else newCourseDraft.clear();
    },
    [userId],
  );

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

  const toggleSet = <T extends string>(set: ReadonlySet<T>, value: T): Set<T> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  /** 결과나 오류가 화면 아래에 생기므로 그 위치로 옮기고 낭독기에도 알린다 */
  const onResultLayout = (y: number) => {
    if (!reveal.current) return;
    reveal.current = false;
    scroll.current?.scrollTo({ y: Math.max(0, y - spacing.lg), animated: !reduced });
  };
  const fail = (e: { title: string; message: string }) => {
    reveal.current = true;
    setPlanError(e);
    AccessibilityInfo.announceForAccessibility(`${e.title}. ${e.message}`);
  };

  const makePlan = async () => {
    if (placeIds.length === 0 || slots.size === 0) return;
    // 결과와 오류가 버튼 아래에 나온다
    Keyboard.dismiss();
    setPlanning(true);
    setPlanError(null);
    const orderedSlots = SLOT_ORDER.filter((s) => slots.has(s));
    const tasteText = taste.trim() || null;
    const r = await withPlacesAuth((t) => placesClient.course(placeIds, orderedSlots, transport, t, tasteText), authDeps);
    setPlanning(false);
    if (!r.ok) {
      const d = describePlacesFailure(r);
      fail({
        title: r.error.code === 'NOT_DEPLOYED' ? '코스 만들기를 아직 쓸 수 없어요' : d.title,
        message: d.message,
      });
      return;
    }
    if (r.plan.stops.length === 0) {
      fail({ title: '코스를 짜지 못했어요', message: '근처에서 맞는 가게를 찾지 못했어요. 칸이나 이동수단을 바꿔 다시 시도해 주세요.' });
      return;
    }
    reveal.current = true;
    setPlanTurn((n) => n + 1);
    setPlan({ ...r.plan, pool: swapPool(posts, new Set(placeIds), r.plan.stops, transport) });
    AccessibilityInfo.announceForAccessibility(`코스를 짰어요. ${r.plan.stops.map((s) => s.place_name).join(', ')}`);
  };

  const save = async () => {
    if (!plan || !supabase || !region) return;
    setSaving(true);
    setSaveError(null);
    const args = saveCourseArgs(plan, { title, region, date, partySize: party === '' ? null : Number(party) });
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
  const edited = plan ? draftOfPlan(plan, new Set(placeIds)) : null;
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

  return (
    <KeyboardFormScroll ref={scroll} style={styles.flex} contentContainerStyle={styles.padded}>
      <View style={styles.card}>
        <ChoiceChips
          title="동네"
          choices={regions.map((r) => ({ value: r.region, label: `${r.region} ${r.places.length}`, accessibilityLabel: `동네 ${r.region}, 저장한 곳 ${r.places.length}곳` }))}
          selected={new Set(region ? [region] : [])}
          onToggle={(v) => {
            setRegion(v);
            setExcluded(new Set());
          }}
        />
        {current ? (
          <ChoiceChips
            title={`후보 장소 (${placeIds.length}/${current.places.length}곳, 빼려면 누르세요)`}
            multiple
            choices={current.places.map((p) => ({ value: p.id, label: p.name, accessibilityLabel: `후보 ${p.name}${p.category ? `, ${p.category}` : ''}` }))}
            selected={new Set(current.places.filter((p) => !excluded.has(p.id)).map((p) => p.id))}
            onToggle={(v) => setExcluded((s) => toggleSet(s, v))}
          />
        ) : null}
      </View>

      <View style={styles.card}>
        <ChoiceChips
          title="코스 구성"
          multiple
          choices={SLOT_ORDER.map((s) => ({ value: s, label: SLOT_LABEL[s] }))}
          selected={slots}
          onToggle={(v) => setSlots((s) => toggleSet(s, v as CourseSlot))}
        />
        {askCar ? (
          <View style={styles.ask} accessibilityRole="summary">
            <Text style={styles.askTitle} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">차로 다니세요?</Text>
            <Text style={styles.meta} lineBreakStrategyIOS="hangul-word">답에 맞춰 이동수단을 골라 둘게요. 설정에서 바꿀 수 있어요.</Text>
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
        <ChoiceChips
          title="이동수단"
          choices={TRANSPORTS.map((t) => ({ value: t, label: TRANSPORT_LABEL[t] }))}
          selected={new Set([transport])}
          onToggle={(v) => pickTransport(v as Transport)}
        />
        <DateChips title="날짜" date={date} onPick={setDate} />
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
            accessibilityHint="적으면 저장한 장소 중 취향에 맞는 곳을 먼저 골라요. 하루 10번까지 쓸 수 있어요"
          />
          <Text style={styles.meta}>적으면 AI가 저장한 장소 중 취향에 맞는 곳을 먼저 골라요 (하루 10번).</Text>
        </KeyboardBlock>
      </View>

      {placeIds.length === 0 ? <Text style={styles.hint}>{current ? '후보 장소를 하나 이상 남겨 주세요.' : regions.length === 0 ? '이 날짜에 갈 수 있는 안 간 곳이 없어요.' : '동네를 골라 주세요.'}</Text> : null}
      {slots.size === 0 ? <Text style={styles.hint}>코스 구성에서 칸을 하나 이상 골라 주세요.</Text> : null}
      <Button
        label={planning ? '코스 짜는 중…' : plan ? '다시 짜기' : '코스 짜기'}
        onPress={() => void makePlan()}
        disabled={planning || placeIds.length === 0 || slots.size === 0}
      />
      {planning ? <ActivityIndicator color={colors.accent} accessibilityLabel="코스 짜는 중" /> : null}
      {planError ? (
        <View onLayout={(e) => onResultLayout(e.nativeEvent.layout.y)}>
          <Message tone="error" title={planError.title} body={planError.message} />
        </View>
      ) : null}

      {plan ? (
        <View key={planTurn} style={styles.section} onLayout={(e) => onResultLayout(e.nativeEvent.layout.y)}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            {`추천 코스 · ${TRANSPORT_LABEL[plan.transport]}${total ? ` · ${total}` : ''}`}
          </Text>
          {plan.taste.summary ? <Text style={styles.summary}>{plan.taste.summary}</Text> : null}
          {tasteNotice(plan.taste) ? <Text style={styles.hint}>{tasteNotice(plan.taste)}</Text> : null}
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
          {uncategorizedNotice(current?.places ?? [], placeIds) ? (
            <Text style={styles.hint}>{uncategorizedNotice(current?.places ?? [], placeIds)}</Text>
          ) : null}
          {unfilled.length > 0 ? (
            <Text style={styles.hint}>
              {`${unfilled.map((s) => SLOT_LABEL[s]).join('·')} 칸은 넣을 곳이 없어 비워 뒀어요.`}
            </Text>
          ) : null}

          <KeyboardBlock style={styles.card}>
            <Text style={styles.label}>코스 이름</Text>
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder={defaultCourseTitle(region ?? '')}
              placeholderTextColor={colors.textTertiary}
              maxLength={COURSE_TITLE_MAX}
              style={styles.input}
              accessibilityLabel="코스 이름"
            />
            {saveError ? <Message tone="error" title={saveError.title} body={saveError.message} /> : null}
            <Button label={saving ? '저장 중…' : '이 코스 저장'} onPress={() => void save()} disabled={saving} />
          </KeyboardBlock>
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
