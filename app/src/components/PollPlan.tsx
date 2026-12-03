import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { AccessibilityInfo, ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { CourseDraftList } from '@/components/CourseDraftList';
import { DateChips } from '@/components/DateChips';
import { LinkRow, TextLink } from '@/components/friends/FriendUi';
import { NextTogether } from '@/components/NextTogether';
import { useSendPlan, type SendChoice } from '@/components/SendPlan';
import { authDeps, useSession } from '@/lib/auth';
import { classifyCourseError, describeCourseError, formatCourseDate, SAVE_COURSE_RPC } from '@/lib/course';
import { courseSaver, type CourseSaved, type PollCourse } from '@/lib/courseSaver';
import { CALL_TIMEOUT_MS, withTimeout } from '@/lib/friends';
import { alertFailure, haptic } from '@/lib/haptics';
import { describeVisitError, formatVisitedLabel, setPlaceVisit } from '@/lib/placeVisit';
import { canLinkCourse, clearCourseDraft, draftPlanning, keepCourseDraft, manualStops, mergeDraft, nextAction, planDraft, pollCourseArgs, readCourseDraft, sendCourse, type CourseDraft } from '@/lib/pollCourse';
import { askPublic, findPollCourse, findSameCourse, makeCourseDraft, setCourseDate, setPollCourse } from '@/lib/pollCourseApi';
import { defaultPlanDate, describePollsFailure, pollsClient, upcomingDate, withPollsAuth, type OwnerPoll, type PollOption } from '@/lib/polls';
import { shareCourse, shareDecision } from '@/lib/pollShare';
import { planSaved, refreshPlanReminders } from '@/lib/planReminderSync';
import { confirmPublic } from '@/lib/publicConfirm';
import { describePlanFailure } from '@/lib/receivedPlans';
import { supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

type Saved = { id: string; postId: string; visitedAt: string | null };
type Busy = 'plan' | 'date' | 'send' | 'save' | 'check' | 'visit';

const COURSE_UNSURE = { title: '저장했는지 확인하지 못했어요', message: "같은 코스가 두 번 저장되지 않게 먼저 확인해야 해요. 잠시 뒤 '코스 다시 확인하기'를 눌러 주세요." };

/**
 * 정한 뒤의 할 일 하나 (docs/product/connected-flow.md): 이곳으로 코스 짜기 → 친구에게 보내기 → 코스 보기.
 * 보내기는 코스 저장, 투표 링크에 붙이기, 공유 창까지 한 번에 한다. 정한 곳이 바뀌면 key 로 새로 그린다.
 */
export function PollPlan({ poll, decided, userId, changed, onPoll, onReload, onOpenDraft }: {
  poll: OwnerPoll;
  decided: PollOption;
  userId: string;
  /** 방금 정한 곳을 바꿨는지. 친구에게 알리기를 권한다 */
  changed: boolean;
  onPoll: (p: OwnerPoll) => void;
  /** 저장하지 못한 값 대신 서버의 값을 다시 읽는다 */
  onReload: () => void;
  /** 초안을 보여 주는 동안에는 나머지 화면을 접는다 */
  onOpenDraft: (open: boolean) => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const key = `${userId}:${poll.id}:${decided.position}`;
  const [ready, setReady] = useState(false);
  const [course, setCourse] = useState<PollCourse | null | undefined>(undefined);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [justVisited, setJustVisited] = useState(false);
  const [draft, setDraftState] = useState<CourseDraft | null>(null);
  const [before, setBefore] = useState<CourseDraft | null>(null);
  /** undefined = 투표의 날짜를 따른다. 투표에 날짜가 없으면 이번 토요일을 채워 두고 칩으로 바꾸게 한다 */
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [told, setTold] = useState(false);
  /** 친구가 본 뒤에 날짜를 바꿨다 */
  const [moved, setMoved] = useState(false);
  const [pickDate, setPickDate] = useState(false);
  const [busy, setBusy] = useState<Busy | null>(null);
  // 누른 순간 막는다. 화면을 떠났거나 회원이 바뀌었으면 묻지도 공개하지도 이동하지도 않는다
  const running = useRef(false);
  const visible = useRef(true);
  const user = useRef<string | null>(userId);
  user.current = useSession()?.user.id ?? null;
  const here = () => visible.current && user.current === userId;
  useFocusEffect(useCallback(() => {
    visible.current = true;
    return () => { visible.current = false; };
  }, []));

  const sender = useSendPlan({ poll, onPoll, here });

  const once = async (kind: Busy, run: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(kind);
    try {
      await run();
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const setDraft = useCallback((d: CourseDraft | null) => {
    setDraftState(d);
    onOpenDraft(d !== null);
    if (d) keepCourseDraft(key, d);
    else clearCourseDraft(key);
  }, [key, onOpenDraft]);

  // 투표를 다시 읽을 때마다 확인한다. 늦게 온 앞 결과는 버린다
  const turn = useRef(0);
  const load = useCallback(async (): Promise<boolean> => {
    const mine = ++turn.current;
    // 나갔다 오기 전에 누른 저장이 끝난 뒤에 확인한다
    await courseSaver.pending(key);
    const [found, place] = await Promise.all([
      findPollCourse(poll, decided),
      decided.place_id === null ? null : supabase?.from('places').select('id,post_id,visited_at').eq('id', decided.place_id).maybeSingle(),
    ]);
    if (mine !== turn.current) return true;
    const checked = courseSaver.checked(key, found);
    setCourse((c) => (checked === undefined ? c || undefined : checked));
    if (!place?.error) {
      const row = (place?.data ?? null) as { id: string; post_id: string; visited_at: string | null } | null;
      setSaved(row ? { id: row.id, postId: row.post_id, visitedAt: row.visited_at } : null);
    }
    setReady(true);
    return checked !== undefined;
  }, [poll, decided, key]);
  useEffect(() => {
    void load();
    return () => { turn.current += 1; };
  }, [load]);

  // 나갔다 와도 짜던 초안을 이어서 보여 준다. 코스 짜기를 다시 부르지 않는다
  useEffect(() => {
    let alive = true;
    const kept = readCourseDraft(key);
    if (kept) setDraft(kept);
    void draftPlanning(key)?.then((d) => { if (alive && d) setDraft(d); });
    return () => {
      alive = false;
      onOpenDraft(false);
    };
  }, [key, setDraft, onOpenDraft]);

  const suggested = useMemo(() => defaultPlanDate(), []);
  const action = nextAction(poll, decided, ready ? course : poll.courseId ? undefined : null);
  const shown = draft === null && course ? course : null;
  const planDate = poll.planDate;
  const canDate = planDate !== undefined && !poll.hidden;
  const dateMax = poll.planDateMax ?? null;
  const first = upcomingDate(planDate !== undefined ? planDate : poll.date) ?? (dateMax !== null && suggested > dateMax ? null : suggested);
  const linkedCourse = shown !== null && poll.courseId === shown.id;
  const date = chosen !== undefined ? chosen : shown ? upcomingDate(canDate && (linkedCourse || (dateMax !== null && shown.date !== null && shown.date > dateMax)) ? planDate : shown.date) : first;
  const canLink = canLinkCourse(poll);

  const plan = () => once('plan', async () => {
    const kept = readCourseDraft(key);
    setBefore(null);
    if (kept && !kept.retry) return setDraft(kept);
    const alone = mergeDraft(poll, decided, null, []);
    // 찾는 동안 정한 곳을 먼저 보여 준다
    if (alone) {
      setDraftState({ ...alone, notice: null });
      onOpenDraft(true);
    }
    const d = await planDraft(key, () => makeCourseDraft(poll, decided, userId, date).catch(() => null));
    setDraft(d ?? alone);
    if (d && visible.current) AccessibilityInfo.announceForAccessibility(`코스 초안, 장소 ${d.stops.length}곳`);
  });

  const saveDraft = async (d: CourseDraft): Promise<CourseSaved> => {
    if (!supabase) return { kind: 'unsure' };
    const client = supabase;
    return courseSaver.run(key, {
      find: () => findSameCourse(poll, d.stops, date),
      save: async () => {
        const abort = new AbortController();
        const { data, error } = await withTimeout(client.rpc(SAVE_COURSE_RPC, pollCourseArgs(poll, d.stops, date)).abortSignal(abort.signal), CALL_TIMEOUT_MS, () => abort.abort());
        return !error && typeof data === 'string' ? { id: data } : { error: classifyCourseError(error) };
      },
      same: async () => (await client.auth.getSession()).data.session?.user.id === userId,
      date,
      places: d.stops.map((s) => s.place_name),
    });
  };

  /** 저장이 끝난 코스로 바꾼다. 앞서 읽던 결과가 덮어쓰지 않게 한다 */
  const keep = (c: PollCourse) => {
    turn.current += 1;
    setReady(true);
    setCourse(c);
    setBefore(null);
    setDraft(null);
  };
  const notSaved = (r: Exclude<CourseSaved, { kind: 'saved' }>) => {
    if (r.kind === 'stale') return;
    if (r.kind === 'unsure') setCourse(undefined);
    if (!here()) return;
    const d = r.kind === 'unsure' ? COURSE_UNSURE : describeCourseError(r.error);
    alertFailure(d.title, d.message);
  };

  /** 약속 날짜를 저장한다. 저장하지 못했으면 null */
  const storeDate = async (value: string | null): Promise<OwnerPoll | null> => {
    const r = await withPollsAuth((t) => pollsClient.date(poll.id, value, t), authDeps);
    if (r.ok) {
      onPoll(r.poll);
      refreshPlanReminders();
      return r.poll;
    }
    onReload();
    if (here()) {
      const d = describePlanFailure(r, { title: '날짜를 저장했는지 확인하지 못했어요', message: '지금 날짜를 다시 불러올게요. 다르면 다시 골라 주세요.' });
      alertFailure(d.title, d.message);
    }
    return null;
  };

  const changeDate = (value: string | null) => {
    if (!canDate) return setChosen(value);
    return once('date', async () => {
      const seen = poll.courseId != null || sender.hasSent || told;
      setChosen(value);
      const next = await storeDate(value);
      if (!next) return setChosen(undefined);
      // 링크에 붙이지 않은 내 코스의 날짜도 맞춘다
      if (shown && !linkedCourse) {
        const failed = await setCourseDate(shown.id, value);
        if (failed === null) keep({ ...shown, date: value });
        else if (here()) {
          const d = describeCourseError(failed);
          alertFailure(d.title, `약속 날짜는 바꿨지만 코스의 날짜는 바꾸지 못했어요. ${d.message}`);
        }
      }
      // '정하지 않음'은 제안 날짜로 되돌아가지 않게 남긴다
      if (value !== null) setChosen(undefined);
      setPickDate(false);
      if (seen && value !== planDate) setMoved(true);
      haptic('selection');
      AccessibilityInfo.announceForAccessibility(`약속 날짜, ${formatCourseDate(value) ?? '정하지 않음'}`);
    });
  };

  /** 보내는 내용의 날짜를 약속 날짜로 저장한다 */
  const withDate = async (): Promise<OwnerPoll | null> => (canDate && date !== planDate ? storeDate(date) : poll);

  /** 고른 친구에게 보낸다. 링크만 고르면 보내지 않는다. 못 보냈으면 알리고 false */
  const deliver = async (p: OwnerPoll, to: SendChoice): Promise<boolean> => to.pairIds.length === 0 || (await sender.deliver(p, to.pairIds)) !== null;

  const send = () => once('send', async () => {
    const to = await sender.choose();
    if (to === null) return;
    // 돌아가서 그 칸을 뺄 수 있게 저장하기 전에 묻는다
    const manual = draft && canLink ? manualStops(draft) : [];
    if (manual.length > 0 && !(await confirmPublic(manual.map((m) => m.name)))) return;
    if (canLink && !(await withDate())) return;
    const r = await sendCourse({
      save: async () => (draft ? saveDraft(draft) : course ? { kind: 'saved', course } : { kind: 'unsure' }),
      canLink,
      link: (c, ids) => setPollCourse(poll.id, c.id, ids),
      ask: (c) => askPublic(poll, c.id),
      here,
      confirmed: manual.map((m) => m.id),
    });
    if (r.kind === 'not_saved') return notSaved(r.result);
    keep(r.course);
    if (r.kind === 'linked') {
      onPoll(r.poll);
      const ok = !here() || (await deliver(r.poll, to));
      if (to.pairIds.length === 0) haptic('success');
      if (here() && to.link) await shareCourse(r.poll, { ...r.course, date: planDate === undefined ? r.course.date : r.poll.planDate ?? null });
      if (ok || to.link) markTold();
    } else if (r.kind === 'link_failed') {
      if (!here()) return;
      const d = describePollsFailure(r.failure);
      alertFailure('코스는 저장했어요', `투표 링크에는 넣지 못했어요. ${d.message} ${r.failure.error.code === 'BAD_REQUEST' ? "'코스 다시 짜기'에서 그 칸을 뺄 수 있어요." : "다시 보내려면 '친구에게 보내기'를 눌러 주세요."}`);
    } else if (r.why === 'unsupported') {
      haptic('success');
      if (here()) await shareDecision(poll, decided, date);
      markTold();
    }
    // 공유 창을 닫은 뒤에 묻는다
    if (here()) await planSaved(r.course.date);
  });

  const saveOnly = () => once('save', async () => {
    if (!draft) return;
    const r = await saveDraft(draft);
    if (r.kind !== 'saved') return notSaved(r);
    keep(r.course);
    haptic('success');
    AccessibilityInfo.announceForAccessibility('코스를 저장했어요');
    if (here()) await planSaved(r.course.date);
  });

  const check = () => once('check', async () => {
    const sure = await load();
    if (!sure && here()) alertFailure(COURSE_UNSURE.title, COURSE_UNSURE.message);
  });

  const visit = (visited: boolean) => once('visit', async () => {
    if (!supabase || !saved) return;
    const client = supabase;
    const r = await setPlaceVisit((fn, args) => client.rpc(fn, args), saved.id, visited, null);
    if (!r.ok) {
      const d = describeVisitError(r.kind);
      return alertFailure(d.title, d.message);
    }
    haptic(visited ? 'success' : 'selection');
    AccessibilityInfo.announceForAccessibility(visited ? '다녀온 곳으로 기록했어요' : '다녀온 기록을 되돌렸어요');
    turn.current += 1;
    setSaved({ ...saved, visitedAt: r.visit.visitedAt });
    setJustVisited(visited);
    refreshPlanReminders();
  });

  const markTold = () => {
    setTold(true);
    setMoved(false);
  };
  const shareNow = async (p: OwnerPoll) => {
    if (action === 'open' && course) await shareCourse(p, { ...course, date: p.planDate !== undefined ? p.planDate : course.date });
    else await shareDecision(p, decided, date);
  };
  /** 코스를 새로 붙이지 않고 지금 약속을 보낸다 */
  const announce = () => once('send', async () => {
    const to = await sender.choose();
    if (to === null) return;
    const p = await withDate();
    if (!p || !here()) return;
    const ok = await deliver(p, to);
    if (here() && to.link) await shareNow(p);
    if (ok || to.link) markTold();
  });
  /** 바뀐 약속은 이미 보낸 친구의 앱에도 보이므로 공유 창만 연다 */
  const tellAgain = () => once('send', async () => {
    const p = await withDate();
    if (!p || !here()) return;
    await shareNow(p);
    markTold();
  });
  const open = () => course && router.push(`/course/${course.id}`);
  const off = busy !== null || !ready;
  const change = (next: CourseDraft) => {
    setBefore(draft);
    setDraft(next);
  };

  /** 짠 결과는 남겨 다시 열 때 코스 짜기를 부르지 않는다 */
  const closeDraft = () => {
    setBefore(null);
    setDraftState(null);
    onOpenDraft(false);
  };

  const primary = draft
    ? { label: busy === 'send' ? '보내는 중…' : canLink ? '친구에게 보내기' : '저장하고 친구에게 알리기', run: send, note: canLink ? '투표 링크를 가진 사람에게 장소와 순서, 날짜가 보여요. 받은 친구가 담으면 링크를 닫아도 남아요.' : '정한 곳과 날짜만 글로 보내요. 코스는 나에게만 저장돼요.' }
    : action === 'draft' ? { label: '이곳으로 코스 짜기', run: plan, note: null }
    : action === 'open' ? { label: '코스 보기', run: open, note: '투표 링크에서 친구도 이 코스를 볼 수 있어요.' }
    : action === 'send' ? { label: busy === 'send' ? '보내는 중…' : '친구에게 보내기', run: send, note: '코스를 저장했어요. 보내면 투표 링크를 가진 사람에게 장소와 순서, 날짜가 보여요. 받은 친구가 담으면 링크를 닫아도 남아요.' }
    : action === 'check' && ready ? { label: busy === 'check' ? '확인하는 중…' : '코스 다시 확인하기', run: check, note: '저장한 코스가 있는지 확인하지 못했어요.' }
    : action === 'check' ? { label: '코스 보기', run: open, note: null }
    : { label: '친구에게 알리기', run: announce, note: null };
  const tellChange = ((changed && !told) || moved) && draft === null;
  const announceOnly = primary.run === announce;

  return (
    <Card style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">그럼, 같이 가요</Text>
      {tellChange ? (
        <View>
          <Text style={styles.text} accessibilityLiveRegion="polite" lineBreakStrategyIOS="hangul-word">{moved ? '약속 날짜를 바꿨어요.' : '정한 곳이 바뀌었어요.'} 친구는 아직 모를 수 있어요.</Text>
          <LinkRow><TextLink label="바뀐 약속 알리기" accessibilityLabel="바뀐 약속을 친구에게 알리기" disabled={busy !== null} onPress={() => void tellAgain()} /></LinkRow>
        </View>
      ) : null}
      {shown ? (
        <View>
          <Text style={styles.text}>{formatCourseDate(linkedCourse && canDate ? planDate : shown.date) ?? '날짜는 아직 정하지 않았어요'}</Text>
          {canDate && !shown.fixed ? <LinkRow><TextLink label={pickDate ? '날짜 그대로 두기' : '날짜 바꾸기'} accessibilityLabel={pickDate ? '약속 날짜 그대로 두기' : '약속 날짜 바꾸기'} disabled={off} onPress={() => setPickDate(!pickDate)} /></LinkRow> : null}
        </View>
      ) : null}
      {shown && !(pickDate && canDate && !shown.fixed) ? null : (
        <DateChips title="언제 갈까요?" disabled={busy === 'send' || busy === 'save' || busy === 'date'} date={date} max={dateMax} onPick={(v) => void changeDate(v)} />
      )}
      {draft ? (
        <>
          <CourseDraftList draft={draft} disabled={off} onChange={change} />
          {busy === 'plan' ? (
            <View style={styles.planning}>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.text}>가까운 곳으로 나머지를 채우고 있어요</Text>
            </View>
          ) : null}
          {draft.notice ? <Text style={styles.text} accessibilityRole="alert" lineBreakStrategyIOS="hangul-word">{draft.notice}</Text> : null}
          {before || (draft.retry && busy !== 'plan') ? (
            <LinkRow>
              {before ? <TextLink label="되돌리기" accessibilityLabel="방금 바꾼 칸 되돌리기" disabled={off} onPress={() => { setDraft(before); setBefore(null); }} /> : null}
              {draft.retry ? <TextLink label="나머지 다시 채우기" disabled={off} onPress={() => void plan()} /> : null}
            </LinkRow>
          ) : null}
        </>
      ) : null}
      <Button label={primary.label} onPress={() => void primary.run()} disabled={off} accessibilityHint={primary.run === plan || primary.run === open || primary.run === check ? undefined : poll.sentPairIds === undefined ? '카카오톡 같은 앱으로 보내요' : '연결된 친구나 카카오톡 같은 앱으로 보내요'} />
      {primary.note ? <Text style={styles.text} lineBreakStrategyIOS="hangul-word">{primary.note}</Text> : null}
      {sender.status(() => void announce())}
      {saved?.visitedAt ? <Text style={styles.title} accessibilityLiveRegion="polite">{formatVisitedLabel(saved.visitedAt)}</Text> : null}
      <LinkRow>
        {draft ? (
          <>
            {canLink ? <TextLink label="나만 저장하기" accessibilityLabel="코스를 나만 볼 수 있게 저장하기" disabled={off} onPress={() => void saveOnly()} /> : null}
            <TextLink label="초안 닫기" disabled={off} onPress={closeDraft} />
          </>
        ) : (
          <>
            {saved?.visitedAt ? (
              <>
                <TextLink label="한 줄 남기기" accessibilityLabel={`${decided.place_name} 한 줄 남기기`} onPress={() => router.push({ pathname: '/post/[id]', params: { id: saved.postId } })} />
                <NextTogether />
                {justVisited ? <TextLink label="되돌리기" accessibilityLabel="다녀온 기록 되돌리기" disabled={off} onPress={() => void visit(false)} /> : null}
              </>
            ) : null}
            {action === 'open' && course ? <TextLink label="친구에게 다시 보내기" disabled={off} onPress={() => void announce()} /> : null}
            {course && primary.run !== open ? <TextLink label="코스 보기" disabled={off} onPress={open} /> : null}
            {announceOnly && !course && decided.lat !== null ? <TextLink label="코스 짜기" disabled={off} onPress={() => void (ready && course === undefined ? check() : plan())} /> : null}
            {action === 'draft' && !tellChange ? <TextLink label="알리기만 하기" accessibilityLabel="코스 없이 정한 곳만 친구에게 알리기" disabled={off} onPress={() => void announce()} /> : null}
            {course && decided.lat !== null && !poll.hidden ? <TextLink label="코스 다시 짜기" disabled={off} onPress={() => void plan()} /> : null}
            {saved && !saved.visitedAt ? <TextLink label="가 봤어요" accessibilityLabel={`${decided.place_name} 가 봤어요`} disabled={off} onPress={() => void visit(true)} /> : null}
          </>
        )}
      </LinkRow>
    </Card>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: { gap: spacing.md, padding: spacing.lg },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    text: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    planning: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  });
