import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { ChoiceChips } from '@/components/ChoiceChips';
import { CourseMapPreview } from '@/components/CourseMap';
import { CourseStopRow } from '@/components/CourseStopRow';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { PressableScale } from '@/components/PressableScale';
import { useSession } from '@/lib/auth';
import { classifyCourseError, describeCourseError, ratingStars, TRANSPORT_LABEL } from '@/lib/course';
import { COPIED_COURSES_KEY, copiedCourses, withCopied } from '@/lib/copiedCourses';
import { alertFailure, alertInfo, haptic } from '@/lib/haptics';
import { courseMapVisible, previewNotice } from '@/lib/courseMap';
import { formatDistance } from '@/lib/nearby';
import {
  BLOCK_COURSE_AUTHOR_RPC,
  CLEAR_COURSE_AUTHOR_BLOCKS_RPC,
  COPY_PUBLIC_COURSE_RPC,
  isPlanRequired,
  lockMessage,
  parsePublicCoursePage,
  parsePublicRegions,
  PUBLIC_COURSE_REGIONS_RPC,
  PUBLIC_COURSES_RPC,
  REPORT_COURSE_RPC,
  REPORT_REASONS,
  type PublicCourse,
  type PublicCoursePage,
  type PublicRegion,
} from '@/lib/publicCourses';
import { supabase } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 다른 사람 코스 (/course/explore, 3차): 동네 → 공개 코스 목록(익명 닉네임·별점·공개한 후기 글).
 * 무료는 동네마다 최신 3개와 잠금 안내, 프리미엄(my_plan)은 전체와 "내 코스로 가져오기". 결제는 없다.
 * 데이터는 security definer RPC(public_course_regions·public_courses)로만 읽는다.
 * 신고 외에 "이 작성자 숨기기"(rpc/block_course_author)로 그 작성자의 코스를 내 화면에서 뺄 수 있고, 숨긴 작성자는 한 번에 다시 보이게 한다.
 */
export default function ExploreCoursesScreen() {
  const session = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [regions, setRegions] = useState<PublicRegion[] | null>(null);
  const [region, setRegion] = useState<string | null>(null);
  const [page, setPage] = useState<PublicCoursePage | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const userId = session?.user.id ?? null;
  // 이미 가져온 코스 (공개 코스 id → 내 코스 id)
  const [copied, setCopied] = useState<ReadonlyMap<string, string>>(new Map());
  const [copying, setCopying] = useState<string | null>(null);
  const copyingRef = useRef(false);
  const visible = useRef(true);
  const pageTurn = useRef(0);
  const [open, setOpen] = useState<string | null>(null);

  const loadRegions = useCallback(async () => {
    if (!supabase) return;
    const { data, error: e } = await supabase.rpc(PUBLIC_COURSE_REGIONS_RPC);
    if (e) {
      console.log(`[explore] regions error=${e.message}`);
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    const list = parsePublicRegions(data);
    setError(null);
    setRegions(list);
    setRegion((r) => r ?? list[0]?.region ?? null);
  }, []);

  useFocusEffect(
    useCallback(() => {
      visible.current = true;
      if (userId) {
        void loadRegions();
        void readCopied(userId).then(setCopied);
      }
      return () => {
        visible.current = false;
      };
    }, [loadRegions, userId]),
  );

  const loadPage = useCallback(async (target: string) => {
    if (!supabase) return;
    const mine = ++pageTurn.current;
    setLoadingPage(true);
    setError(null);
    const { data, error: e } = await supabase.rpc(PUBLIC_COURSES_RPC, { p_region: target });
    if (mine !== pageTurn.current) return;
    setLoadingPage(false);
    if (e) {
      console.log(`[explore] page error=${e.message}`);
      setError(describeCourseError(classifyCourseError(e)));
      return;
    }
    setError(null);
    setPage(parsePublicCoursePage(data));
  }, []);

  useEffect(() => {
    // 다른 동네의 코스를 남겨 두지 않는다
    setPage(null);
    if (region) void loadPage(region);
  }, [region, loadPage]);

  const copy = async (course: PublicCourse) => {
    if (!supabase || !userId || copyingRef.current) return;
    const mine = copied.get(course.id);
    if (mine) {
      router.push(`/course/${mine}`);
      return;
    }
    copyingRef.current = true;
    setCopying(course.id);
    const { data, error: e } = await Promise.resolve(supabase.rpc(COPY_PUBLIC_COURSE_RPC, { p_course_id: course.id })).finally(() => {
      copyingRef.current = false;
      setCopying(null);
    });
    if (e) {
      if (isPlanRequired(e)) {
        haptic('warning');
        alertInfo('프리미엄에서 쓸 수 있어요', '다른 사람 코스를 내 코스로 가져오는 기능은 프리미엄에서 열려요. 프리미엄은 준비 중이에요.');
        return;
      }
      const d = describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
      return;
    }
    if (typeof data === 'string') {
      haptic('success');
      setCopied((m) => new Map(m).set(course.id, data));
      await rememberCopied(userId, course.id, data);
      if (visible.current) router.push(`/course/${data}`);
    }
  };

  const report = (course: PublicCourse) => {
    Alert.alert('이 코스를 신고할까요?', '신고가 쌓이면 코스가 숨겨져요.', [
      ...REPORT_REASONS.map((r) => ({
        text: r.label,
        onPress: async () => {
          if (!supabase) return;
          const { error: e } = await supabase.rpc(REPORT_COURSE_RPC, { p_course_id: course.id, p_reason: r.value });
          if (e) {
            const d = describeCourseError(classifyCourseError(e));
            alertFailure(d.title, d.message);
            return;
          }
          alertInfo('신고했어요', '관리자가 확인한 뒤 필요하면 숨겨요. 이 작성자의 코스를 바로 안 보려면 "이 작성자 숨기기"를 누르세요.');
        },
      })),
      { text: '취소', style: 'cancel' as const },
    ]);
  };

  const reload = async () => {
    setOpen(null);
    await loadRegions();
    if (region) await loadPage(region);
  };

  const blockAuthor = (course: PublicCourse) => {
    Alert.alert(`${course.nickname}님의 코스를 숨길까요?`, '이 작성자가 공개한 코스가 내 화면에 보이지 않아요. 다른 사람 코스 화면 아래에서 다시 보이게 할 수 있어요.', [
      { text: '취소', style: 'cancel' },
      {
        text: '숨기기',
        style: 'destructive',
        onPress: async () => {
          if (!supabase) return;
          const { error: e } = await supabase.rpc(BLOCK_COURSE_AUTHOR_RPC, { p_course_id: course.id });
          if (e) {
            const d = describeCourseError(classifyCourseError(e));
            alertFailure(d.title, d.message);
            return;
          }
          await reload();
        },
      },
    ]);
  };

  const clearBlocks = async () => {
    if (!supabase) return;
    const { error: e } = await supabase.rpc(CLEAR_COURSE_AUTHOR_BLOCKS_RPC);
    if (e) {
      const d = describeCourseError(classifyCourseError(e));
      alertFailure(d.title, d.message);
      return;
    }
    await reload();
  };

  if (!session) {
    return (
      <View style={[styles.flex, styles.padded]}>
        {session === undefined ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
        ) : (
          <LoginPrompt path="/course/explore" body="카카오로 로그인하면 다른 사람 코스를 볼 수 있어요." />
        )}
      </View>
    );
  }

  const lock = page ? lockMessage(page) : null;

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.padded}>
      <Text style={styles.muted}>다른 사람이 공개한 코스예요. 작성자는 익명 닉네임으로만 보여요.</Text>
      {error ? (
        <Message tone="error" title={error.title} body={error.message}>
          <Button label="다시 시도" variant="secondary" onPress={() => void (regions !== null && region ? loadPage(region) : loadRegions())} />
        </Message>
      ) : null}
      {regions === null && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="동네 불러오는 중" /> : null}
      {regions !== null && regions.length === 0 ? <Text style={styles.muted}>아직 공개된 코스가 없어요.</Text> : null}
      {regions && regions.length > 0 ? (
        <ChoiceChips
          title="동네"
          choices={regions.map((r) => ({ value: r.region, label: `${r.region} ${r.count}`, accessibilityLabel: `동네 ${r.region}, 공개 코스 ${r.count}개` }))}
          selected={new Set(region ? [region] : [])}
          onToggle={(v) => {
            setOpen(null);
            setRegion(v);
          }}
        />
      ) : null}
      {loadingPage ? <ActivityIndicator color={colors.accent} accessibilityLabel="코스 불러오는 중" /> : null}

      {page?.courses.map((c) => {
        const expanded = open === c.id;
        const distance = formatDistance(c.totalDistanceM);
        const notice = previewNotice(c.stops.length, courseMapVisible(Platform.OS, c.stops));
        const meta = [c.nickname, TRANSPORT_LABEL[c.transport], distance ? `총 ${distance}` : null, `장소 ${c.stops.length}곳`].filter(Boolean).join(' · ');
        return (
          <View key={c.id} style={styles.card}>
            <PressableScale
              feedback="row"
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityLabel={`${c.title}, ${meta}`}
              onPress={() => setOpen(expanded ? null : c.id)}
              style={styles.header}
            >
              <Text style={styles.title}>{c.title}</Text>
              <Text style={styles.meta}>{meta}</Text>
              <Text style={styles.route} numberOfLines={expanded ? undefined : 2}>
                {c.stops.map((s) => s.place_name).join(' → ')}
              </Text>
            </PressableScale>
            {expanded ? (
              <View style={styles.stops}>
                <CourseMapPreview stops={c.stops} />
                {notice ? <Text style={styles.meta}>{notice}</Text> : null}
                {c.stops.map((s, i) => (
                  <CourseStopRow key={`${c.id}-${i}`} stop={{ ...s, place_id: null }} index={i + 1} transport={c.transport}>
                    {s.rating !== null ? (
                      <View style={styles.review}>
                        <Text style={styles.stars} accessibilityLabel={`별점 ${s.rating}점`}>
                          {ratingStars(s.rating)}
                        </Text>
                        {s.reviewBody ? <Text style={styles.muted}>{s.reviewBody}</Text> : null}
                      </View>
                    ) : null}
                  </CourseStopRow>
                ))}
                {c.mine ? (
                  <Text style={styles.meta}>내가 공개한 코스예요.</Text>
                ) : (
                  <View style={styles.actions}>
                    <View style={styles.flex1}>
                      <Button
                        label={copied.has(c.id) ? '가져온 코스 보기' : copying === c.id ? '가져오는 중…' : page.plan === 'premium' ? '내 코스로 가져오기' : '가져오기 (프리미엄)'}
                        disabled={copying !== null}
                        variant={page.plan === 'premium' ? 'primary' : 'secondary'}
                        onPress={() => void copy(c)}
                      />
                    </View>
                    <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${c.title} 신고`} onPress={() => report(c)} style={styles.reportButton}>
                      <Text style={styles.reportText}>신고</Text>
                    </PressableScale>
                  </View>
                )}
                {c.mine ? null : (
                  <PressableScale
                    feedback="link"
                    accessibilityRole="button"
                    accessibilityLabel={`작성자 ${c.nickname} 숨기기`}
                    accessibilityHint="이 작성자가 공개한 코스를 내 화면에서 모두 숨겨요"
                    onPress={() => blockAuthor(c)}
                    style={styles.blockButton}
                  >
                    <Text style={styles.blockText}>이 작성자 숨기기</Text>
                  </PressableScale>
                )}
              </View>
            ) : null}
          </View>
        );
      })}

      {lock ? <Message title={lock.title} body={lock.message} /> : null}
      {/* 숨긴 작성자 다시 보기. 공개 코스가 하나도 안 보이면(모두 숨겼을 수도 있으므로) 개수 없이 보여 준다 */}
      {(page && page.blockedAuthors > 0) || regions?.length === 0 ? (
        <PressableScale feedback="link" accessibilityRole="button" onPress={() => void clearBlocks()} style={styles.blockButton}>
          <Text style={styles.link}>{page && page.blockedAuthors > 0 ? `숨긴 작성자 ${page.blockedAuthors}명 다시 보기` : '숨긴 작성자 다시 보기'}</Text>
        </PressableScale>
      ) : null}
    </ScrollView>
  );
}

async function readCopied(userId: string): Promise<ReadonlyMap<string, string>> {
  const raw = await AsyncStorage.getItem(COPIED_COURSES_KEY).catch(() => null);
  const list = copiedCourses(raw, userId);
  if (!supabase || list.size === 0) return list;
  // 가져온 뒤 지운 코스는 다시 가져올 수 있게 한다
  const { data, error } = await supabase.from('courses').select('id').in('id', [...list.values()]);
  if (error) return list;
  const alive = new Set((data as Array<{ id: string }>).map((r) => r.id));
  return new Map([...list].filter(([, mine]) => alive.has(mine)));
}

async function rememberCopied(userId: string, source: string, mine: string): Promise<void> {
  try {
    await AsyncStorage.setItem(COPIED_COURSES_KEY, withCopied(await AsyncStorage.getItem(COPIED_COURSES_KEY), userId, source, mine));
  } catch {
    console.log('[explore] remember failed');
  }
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    flex1: { flex: 1 },
    padded: { padding: spacing.xl, gap: spacing.lg },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
      gap: spacing.md,
    },
    header: { gap: spacing.xs },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    route: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    stops: { gap: spacing.md },
    review: { gap: spacing.xs, backgroundColor: c.surfaceMuted, borderRadius: radius.md, padding: spacing.md },
    stars: { fontSize: fontSize.bodyLarge, color: c.accentText },
    actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    reportButton: { paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
    reportText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.danger },
    blockButton: { alignSelf: 'center', paddingVertical: spacing.sm, paddingHorizontal: spacing.lg },
    blockText: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textSecondary },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
  });
