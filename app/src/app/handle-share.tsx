import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useIncomingShare } from 'expo-sharing';

import { Button } from '@/components/Button';
import {
  analyze,
  describeFailure,
  PLATFORM_LABEL,
  type AnalyzeOutcome,
  type AnalyzeSuccess,
  type Place,
} from '@/lib/analyzeClient';
import { extractUrlFromPayloads } from '@/lib/extractUrl';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * 공유 수신 화면.
 * - 다른 앱에서 공유 → +native-intent.ts 가 /handle-share?shareAt=... 로 라우팅 → useIncomingShare 로 payload 수신
 * - 화면이 떠 있는 동안 새 공유가 오면(shareAt 변경 또는 앱 복귀) payload 를 다시 읽어 새 URL 로 재분석
 * - 홈의 테스트 입력 → ?url= 파라미터로 진입
 */
export default function HandleShare() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const params = useLocalSearchParams<{ url?: string; shareAt?: string }>();
  const { sharedPayloads, clearSharedPayloads, refreshSharePayloads } = useIncomingShare();

  const [targetUrl, setTargetUrl] = useState<string | null>(null);
  const [noUrlFound, setNoUrlFound] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [outcome, setOutcome] = useState<AnalyzeOutcome | null>(null);
  const lastPayloadKey = useRef<string | null>(null);
  const currentUrl = useRef<string | null>(null);

  /** 새 URL 이면 분석 대상으로, 지금 분석 중이거나 방금 분석한 URL 이면 무시 */
  const acceptUrl = (url: string, source: string) => {
    if (url === currentUrl.current) {
      console.log(`[handle-share] skip duplicate url=${url} (${source})`);
      return;
    }
    console.log(`[handle-share] url=${url} (${source})`);
    currentUrl.current = url;
    setNoUrlFound(false);
    setTargetUrl(url);
  };

  // 홈에서 직접 입력한 URL
  useEffect(() => {
    if (typeof params.url === 'string' && params.url) acceptUrl(params.url, 'manual');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.url]);

  // 다른 앱에서 공유된 payload
  useEffect(() => {
    if (!sharedPayloads || sharedPayloads.length === 0) return;
    const key = JSON.stringify(sharedPayloads);
    if (key === lastPayloadKey.current) return; // 같은 payload 를 두 번 처리하지 않음
    lastPayloadKey.current = key;
    console.log('[handle-share] payloads=' + key);
    const url = extractUrlFromPayloads(sharedPayloads);
    if (url) {
      acceptUrl(url, 'share');
    } else {
      console.log('[handle-share] error=NO_URL_IN_PAYLOAD');
      currentUrl.current = null;
      setTargetUrl(null);
      setOutcome(null);
      setNoUrlFound(true);
    }
    // 같은 공유가 화면 재진입 시 다시 처리되지 않도록 비운다
    clearSharedPayloads();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedPayloads, clearSharedPayloads]);

  // 화면이 떠 있는 상태에서 새 공유가 들어온 경우: 딥링크 파라미터 변경 / 앱 복귀 시 payload 다시 읽기
  useEffect(() => {
    if (params.shareAt) refreshSharePayloads();
  }, [params.shareAt, refreshSharePayloads]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshSharePayloads();
    });
    return () => sub.remove();
  }, [refreshSharePayloads]);

  // 분석 호출 (새 URL 이 오면 이전 요청 결과는 버린다)
  useEffect(() => {
    if (!targetUrl) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setOutcome(null);
    analyze(targetUrl).then((res) => {
      if (cancelled) return;
      if (res.ok) {
        console.log(`[analyze] platform=${res.platform} url=${res.sourceUrl}`);
        console.log('[analyze] places=' + JSON.stringify(res.places));
      } else {
        console.log(`[analyze] error=${res.error.code} message=${res.error.message}`);
      }
      setOutcome(res);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [targetUrl, attempt]);

  const failure = outcome && !outcome.ok ? describeFailure(outcome) : null;
  const httpStatus =
    outcome && !outcome.ok && 'httpStatus' in outcome.error ? outcome.error.httpStatus : undefined;

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      {targetUrl ? <Text style={styles.sourceUrl} numberOfLines={1}>{targetUrl}</Text> : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.muted}>캡션을 분석하고 있어요…</Text>
        </View>
      ) : outcome?.ok ? (
        <ResultList data={outcome} />
      ) : failure ? (
        <Message
          tone="error"
          title={failure.title}
          body={failure.message}
          meta={httpStatus ? `${failure.code} · HTTP ${httpStatus}` : failure.code}
        />
      ) : noUrlFound ? (
        <Message tone="error" title="공유된 내용에서 링크를 찾지 못했어요" body="영상의 공유 버튼에서 다시 시도해 주세요." />
      ) : (
        <Message title="공유된 링크를 기다리고 있어요" body="영상 앱에서 공유 → Life Curation을 선택하세요." />
      )}

      <View style={styles.actions}>
        {failure?.retryable && targetUrl && !loading ? (
          <Button label="다시 시도" onPress={() => setAttempt((n) => n + 1)} />
        ) : null}
        <Button label="홈으로" variant="secondary" onPress={() => router.replace('/')} />
      </View>
    </ScrollView>
  );
}

/** 게시물 요약(썸네일·플랫폼·장소 수·캡션) + 장소 카드들. 장소 0개면 요약 아래 안내 */
function ResultList({ data }: { data: AnalyzeSuccess }) {
  const styles = useThemedStyles(makeStyles);
  const { places } = data;
  const numbered = places.length > 1;

  return (
    <View style={styles.list}>
      <SourceCard data={data} />
      {places.length === 0 ? (
        <Message title="캡션에서 장소를 찾지 못했어요" body="가게 이름이 캡션이 아닌 영상·사진 속에만 있으면 찾지 못할 수 있어요." />
      ) : (
        places.map((p, i) => <PlaceCard key={`${i}-${p.place_name}`} place={p} index={numbered ? i + 1 : null} />)
      )}
    </View>
  );
}

/** 썸네일 크기: 쇼츠·릴스 비율(9:16)에 가까운 세로형 */
const THUMB_WIDTH = 72;
const THUMB_HEIGHT = 96;

function SourceCard({ data }: { data: AnalyzeSuccess }) {
  const styles = useThemedStyles(makeStyles);
  const { platform, places, caption, thumbnailUrl } = data;
  // CDN 썸네일은 만료·차단될 수 있다 → 로드 실패하면 자리째 숨김
  const [thumbFailed, setThumbFailed] = useState(false);
  const showThumb = thumbnailUrl !== null && !thumbFailed;

  return (
    <View style={styles.card}>
      <View style={styles.sourceRow}>
        {showThumb ? (
          <Image
            source={{ uri: thumbnailUrl }}
            style={styles.thumb}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
            accessibilityLabel={`${PLATFORM_LABEL[platform] ?? platform} 게시물 썸네일`}
            onError={() => setThumbFailed(true)}
          />
        ) : null}
        <View style={styles.sourceInfo}>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{PLATFORM_LABEL[platform] ?? platform}</Text>
          </View>
          <Text style={styles.summaryText}>
            {places.length > 0 ? `장소 ${places.length}곳을 찾았어요` : '장소를 찾지 못했어요'}
          </Text>
        </View>
      </View>
      <Caption text={caption} />
    </View>
  );
}

function PlaceCard({ place, index }: { place: Place; index: number | null }) {
  const styles = useThemedStyles(makeStyles);
  const menu = place.recommended_menu;

  return (
    <View style={styles.card}>
      <View style={styles.placeHeader}>
        {index !== null ? (
          <View style={styles.indexBadge}>
            <Text style={styles.indexText}>{index}</Text>
          </View>
        ) : null}
        <Text style={styles.placeName}>{place.place_name}</Text>
      </View>

      <Field label="주소" value={place.address} />
      <Field label="카테고리" value={place.category} />
      <Field label="분위기" value={place.mood} />

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>추천 메뉴</Text>
        {menu.length > 0 ? (
          <View style={styles.chips}>
            {menu.map((m, i) => (
              <View key={`${i}-${m}`} style={styles.chip}>
                <Text style={styles.chipText}>{m}</Text>
              </View>
            ))}
          </View>
        ) : (
          <Text style={styles.fieldEmpty}>-</Text>
        )}
      </View>

      <MapButtons place={place} />
    </View>
  );
}

/** 네이버·카카오 지도 웹 링크. 지도 앱이 있으면 iOS가 앱으로 연다 */
function MapButtons({ place }: { place: Place }) {
  const styles = useThemedStyles(makeStyles);
  const links = [
    { label: '네이버 지도', url: place.naver_map_url },
    { label: '카카오맵', url: place.kakao_map_url },
  ].filter((l): l is { label: string; url: string } => l.url !== null);
  if (links.length === 0) return null;

  const open = (url: string) => {
    Linking.openURL(url).catch((e) => console.log(`[handle-share] map open failed: ${String(e)}`));
  };

  return (
    <View style={styles.mapRow}>
      {links.map((l) => (
        <View key={l.label} style={styles.mapButton}>
          <Button label={l.label} variant="secondary" onPress={() => open(l.url)} />
        </View>
      ))}
    </View>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text style={value ? styles.fieldValue : styles.fieldEmpty}>{value ?? '-'}</Text>
    </View>
  );
}

function Caption({ text }: { text: string }) {
  const styles = useThemedStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  return (
    <View style={styles.field}>
      <Pressable onPress={() => setExpanded((v) => !v)} accessibilityRole="button" style={styles.captionHeader}>
        <Text style={styles.fieldLabel}>캡션 원문</Text>
        <Text style={styles.toggle}>{expanded ? '접기' : '펼치기'}</Text>
      </Pressable>
      {expanded ? <Text style={styles.captionText}>{text}</Text> : null}
    </View>
  );
}

function Message({
  title,
  body,
  meta,
  tone = 'neutral',
}: {
  title: string;
  body?: string;
  meta?: string;
  tone?: 'neutral' | 'error';
}) {
  const styles = useThemedStyles(makeStyles);
  const isError = tone === 'error';
  return (
    <View
      style={[styles.card, isError && styles.errorCard]}
      accessibilityRole={isError ? 'alert' : undefined}
    >
      {isError ? (
        // 오류는 색(danger)만으로 구분하지 않는다: 코랄 포인트와 혼동되지 않도록 아이콘 + "오류" 문구 (ADR-017)
        <View style={styles.errorLabelRow}>
          <View style={styles.errorIcon}>
            <Text style={styles.errorIconText}>!</Text>
          </View>
          <Text style={styles.errorLabel}>오류</Text>
        </View>
      ) : null}
      <Text style={styles.messageTitle}>{title}</Text>
      {body ? <Text style={styles.muted}>{body}</Text> : null}
      {meta ? <Text style={styles.meta}>{meta}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.lg },
    center: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xxl },
    sourceUrl: { fontSize: fontSize.caption, color: c.textTertiary },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.xl,
      gap: spacing.lg,
    },
    errorCard: { borderColor: c.danger },
    errorLabelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: -spacing.sm },
    errorIcon: {
      width: 20,
      height: 20,
      borderRadius: radius.pill,
      backgroundColor: c.dangerMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorIconText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.danger },
    errorLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.danger },
    messageTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    badge: {
      alignSelf: 'flex-start',
      backgroundColor: c.accentMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    badgeText: { fontSize: fontSize.caption, fontWeight: fontWeight.medium, color: c.accentOnMuted },
    placeHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    placeName: { flexShrink: 1, fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: fontWeight.bold, color: c.textPrimary },
    indexBadge: {
      width: 24,
      height: 24,
      borderRadius: radius.pill,
      backgroundColor: c.accentMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    indexText: { fontSize: fontSize.caption, fontWeight: fontWeight.bold, color: c.accentOnMuted },
    sourceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    sourceInfo: { flex: 1, gap: spacing.sm },
    thumb: { width: THUMB_WIDTH, height: THUMB_HEIGHT, borderRadius: radius.md, backgroundColor: c.surfaceMuted },
    field: { gap: spacing.xs },
    fieldLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary },
    fieldValue: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textPrimary },
    fieldEmpty: { fontSize: fontSize.body, color: c.textTertiary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    chip: {
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    chipText: { fontSize: fontSize.body, color: c.textPrimary },
    list: { gap: spacing.lg },
    mapRow: { flexDirection: 'row', gap: spacing.sm },
    mapButton: { flex: 1 },
    summaryText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textSecondary },
    captionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    toggle: { fontSize: fontSize.caption, color: c.accentText, fontWeight: fontWeight.medium },
    captionText: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    actions: { gap: spacing.sm },
  });
