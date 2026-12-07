import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Keyboard, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { LoginPrompt } from '@/components/LoginPrompt';
import { Message } from '@/components/Message';
import { authDeps, useSession } from '@/lib/auth';
import { haptic } from '@/lib/haptics';
import {
  classifyNaverInput,
  importNoticeBox,
  importResult,
  isNaverListOff,
  naverListErrorText,
  previewCopy,
  NAVER_LIST_GUIDE,
  KAKAO_LIST_UNSUPPORTED,
  NAVER_LIST_NOT_LIST,
  NAVER_LIST_OFF,
  NAVER_LIST_OTHER,
  type NaverListPreview,
} from '@/lib/naverList';
import { placesClient, withPlacesAuth } from '@/lib/placesClient';
import { authAvailable } from '@/lib/supabase';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

type Preview =
  | { state: 'idle' }
  | { state: 'loading'; url: string }
  | { state: 'ready'; url: string; list: NaverListPreview }
  | { state: 'error'; url: string; message: string };

/**
 * 네이버 지도 리스트 가져오기 (/import/naver?url=). 명세: docs/api-contract.md "네이버 지도 리스트 가져오기",
 * 사용 단계: docs/product/naver-list-import.md 3절.
 * - 링크 입력칸 하나. 붙여 넣기·공유·복사한 링크 안내로 들어온 링크는 버튼 없이 바로 미리보기를 부른다.
 *   한 글자씩 칠 때는 짧은 코드가 될 때마다 부르지 않게 "확인" 버튼(또는 키보드 완료)을 누를 때 부른다
 * - 새로 저장할 곳이 없으면(postId null, added 0) 화면에 남아 "새로 가져올 곳이 없어요"를 보여 준다
 * - "가져오기" 한 번 → 저장하고 내 장소로 돌아간다. 결과 안내는 내 장소가 위에 한 번 보여 준다 (importNoticeBox)
 * - 로그인 전이면 보던 자리에서 로그인한다 (LoginPrompt). 입력한 링크는 남아 있어 로그인 뒤 바로 미리보기를 부른다
 * - 서버 스위치가 꺼져 있으면(503 NAVER_LIST_UNAVAILABLE) 화면 전체를 "지금은 가져올 수 없어요" 안내와 버튼 하나로 바꾼다.
 *   공유로 들어온 경우에도 미리 상태를 묻지 않고 이 응답으로만 안다 (docs/product/naver-list-import.md 3절)
 */
export default function NaverImportScreen() {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const session = useSession();
  const params = useLocalSearchParams<{ url?: string; at?: string }>();
  const [text, setText] = useState(typeof params.url === 'string' ? params.url : '');
  const [preview, setPreview] = useState<Preview>({ state: 'idle' });
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  /** 가져오기를 눌렀지만 새로 저장한 곳이 없을 때의 안내 */
  const [nothingNew, setNothingNew] = useState<string | null>(null);
  /** 미리보기를 부를 링크. 붙여 넣은 링크는 바로, 손으로 친 링크는 "확인"을 누를 때 정해진다 */
  const [confirmed, setConfirmed] = useState<string | null>(null);
  /** 오류에서 "다시 시도"를 누를 때마다 늘려 미리보기를 다시 부른다 */
  const [attempt, setAttempt] = useState(0);
  /** 서버가 네이버 가져오기를 껐다 */
  const [off, setOff] = useState(false);
  /** 늦게 온 앞 미리보기가 새 링크의 결과를 덮어쓰지 않게 하는 요청 번호 */
  const turn = useRef(0);
  const busy = useRef(false);
  /** 마지막 입력이 한 번에 여러 글자(붙여 넣기)였는지 */
  const pasted = useRef(true);

  // 화면이 떠 있는 동안 새 링크를 공유받으면 바꿔 넣는다
  useEffect(() => {
    if (typeof params.url !== 'string' || !params.url) return;
    pasted.current = true;
    setText(params.url);
  }, [params.url, params.at]);

  const input = classifyNaverInput(text);
  const link = input.kind === 'list' ? input.url : null;
  const signedIn = Boolean(session);
  /** 지금 입력한 링크의 미리보기를 불렀는지. 아니면 "확인" 버튼을 보인다 */
  const ready = link !== null && confirmed === link;

  // 붙여 넣거나 공유로 받은 링크는 바로 확인한다. 손으로 친 링크는 "확인"을 기다린다
  useEffect(() => {
    if (link && pasted.current) setConfirmed(link);
  }, [link]);

  useEffect(() => {
    const mine = ++turn.current;
    setImportError(null);
    setNothingNew(null);
    if (!ready || !link || !signedIn) {
      setPreview({ state: 'idle' });
      return;
    }
    setPreview({ state: 'loading', url: link });
    let cancelled = false;
    void withPlacesAuth((token) => placesClient.naverListPreview(link, token), authDeps).then((r) => {
      if (cancelled || mine !== turn.current) return;
      if (r.ok) {
        setPreview({ state: 'ready', url: link, list: r.list });
        return;
      }
      console.log(`[naver-import] preview error=${r.error.code}`);
      if (isNaverListOff(r)) {
        setOff(true);
        return;
      }
      const message = naverListErrorText(r);
      AccessibilityInfo.announceForAccessibility(message);
      setPreview({ state: 'error', url: link, message });
    });
    return () => {
      cancelled = true;
    };
  }, [ready, link, signedIn, attempt]);

  const confirm = () => {
    if (!link) return;
    Keyboard.dismiss();
    setConfirmed(link);
  };

  const onImport = async () => {
    if (busy.current || preview.state !== 'ready') return;
    const { url } = preview;
    busy.current = true;
    setImporting(true);
    setImportError(null);
    Keyboard.dismiss();
    const r = await withPlacesAuth((token) => placesClient.naverListImport(url, token), authDeps);
    busy.current = false;
    setImporting(false);
    if (r.ok) {
      console.log(`[naver-import] added=${r.added} already=${r.alreadySaved} skipped=${r.skipped} truncated=${r.truncated} post=${r.postId ? 'yes' : 'none'}`);
      const result = importResult(r);
      if (result.kind === 'nothing') {
        AccessibilityInfo.announceForAccessibility(result.message);
        setNothingNew(result.message);
        return;
      }
      haptic('success');
      importNoticeBox.put(result.notice);
      router.dismissTo('/my');
      return;
    }
    console.log(`[naver-import] import error=${r.error.code}`);
    if (isNaverListOff(r)) {
      setOff(true);
      return;
    }
    haptic('error');
    const message = naverListErrorText(r);
    AccessibilityInfo.announceForAccessibility(message);
    setImportError(message);
  };

  const retry = () => setAttempt((n) => n + 1);

  if (off) return <NaverListOff />;

  if (!authAvailable) {
    return (
      <View style={[styles.flex, styles.container]}>
        <Message title="지금은 가져올 수 없어요" />
      </View>
    );
  }

  const hint =
    input.kind === 'notList' ? NAVER_LIST_NOT_LIST : input.kind === 'kakao' ? KAKAO_LIST_UNSUPPORTED : input.kind === 'other' ? NAVER_LIST_OTHER : null;

  return (
    <KeyboardFormScroll style={styles.flex} contentContainerStyle={styles.container}>
      <Text style={styles.lead} lineBreakStrategyIOS="hangul-word">
        네이버 지도에 저장한 리스트를 한 번에 내 장소로 옮겨요.
      </Text>
      <KeyboardBlock style={styles.form}>
        <TextInput
          value={text}
          onChangeText={(t) => {
            pasted.current = t.length - text.length > 1;
            setText(t);
          }}
          onSubmitEditing={confirm}
          editable={!importing}
          autoFocus={!text}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="done"
          clearButtonMode="while-editing"
          placeholder="https://naver.me/..."
          placeholderTextColor={colors.textTertiary}
          selectionColor={colors.accent}
          keyboardAppearance={scheme}
          accessibilityLabel="네이버 지도 리스트 링크"
          accessibilityHint="붙여 넣으면 바로 가져올 곳을 확인해요. 직접 입력했다면 확인 버튼을 눌러 주세요"
          style={styles.input}
        />
        {link && !ready && signedIn ? <Button label="확인" variant="secondary" onPress={confirm} accessibilityHint="이 링크의 리스트를 확인해요" /> : null}
        {hint ? (
          <Text style={styles.hint} accessibilityLiveRegion="polite" lineBreakStrategyIOS="hangul-word">
            {hint}
          </Text>
        ) : null}
        <Text style={styles.guide} lineBreakStrategyIOS="hangul-word">
          {NAVER_LIST_GUIDE}
        </Text>
      </KeyboardBlock>

      {session === undefined ? (
        <ActivityIndicator color={colors.accent} accessibilityLabel="로그인 상태 확인 중" />
      ) : session === null ? (
        <LoginPrompt
          body="가져온 장소는 내 장소에 저장돼요. 로그인하면 바로 이어서 가져올 수 있어요."
          path={link ? `/import/naver?url=${encodeURIComponent(link)}` : '/import/naver'}
        />
      ) : preview.state === 'loading' ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.muted} accessibilityLiveRegion="polite">
            리스트를 확인하고 있어요
          </Text>
        </View>
      ) : preview.state === 'error' ? (
        <Message tone="error" title="리스트를 확인하지 못했어요" body={preview.message}>
          <Button label="다시 시도" variant="secondary" onPress={retry} />
        </Message>
      ) : preview.state === 'ready' ? (
        <PreviewCard list={preview.list} importing={importing} error={importError} nothingNew={nothingNew} onImport={() => void onImport()} />
      ) : null}
    </KeyboardFormScroll>
  );
}

/** 서버 스위치가 꺼졌을 때. 버튼은 하나, 누르면 들어오기 전 화면으로 돌아간다 */
function NaverListOff() {
  const styles = useThemedStyles(makeStyles);
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${NAVER_LIST_OFF.title}. ${NAVER_LIST_OFF.body}`);
  }, []);
  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  return (
    <View style={[styles.flex, styles.container, styles.center]}>
      <Message title={NAVER_LIST_OFF.title} body={NAVER_LIST_OFF.body}>
        <Button label={NAVER_LIST_OFF.button} onPress={close} />
      </Message>
    </View>
  );
}

function PreviewCard({
  list,
  importing,
  error,
  nothingNew,
  onImport,
}: {
  list: NaverListPreview;
  importing: boolean;
  error: string | null;
  /** 가져오기를 눌렀는데 새로 저장한 곳이 없었다 (미리보기 뒤에 다른 기기에서 저장한 경우 등) */
  nothingNew: string | null;
  onImport: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const base = previewCopy(list);
  const copy = nothingNew ? { ...base, headline: nothingNew, canImport: false } : base;
  return (
    <Card>
      <View style={styles.previewText} accessible accessibilityLiveRegion="polite">
        <Text style={styles.listName} accessibilityRole="header" lineBreakStrategyIOS="hangul-word">
          {copy.title}
        </Text>
        <Text style={copy.canImport ? styles.headline : styles.muted} lineBreakStrategyIOS="hangul-word">
          {copy.headline}
        </Text>
        {copy.detail ? (
          <Text style={styles.detail} lineBreakStrategyIOS="hangul-word">
            {copy.detail}
          </Text>
        ) : null}
      </View>
      {copy.canImport ? (
        <Button label={importing ? '가져오는 중…' : '가져오기'} onPress={onImport} disabled={importing} />
      ) : null}
      {error ? (
        <Text style={styles.error} accessibilityRole="alert" lineBreakStrategyIOS="hangul-word">
          {error}
        </Text>
      ) : null}
    </Card>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { padding: spacing.xl, gap: spacing.lg },
    center: { justifyContent: 'center' },
    lead: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    form: { gap: spacing.sm },
    input: {
      minHeight: size.minTouch,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      fontSize: fontSize.body,
      color: c.textPrimary,
    },
    hint: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textSecondary },
    guide: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
    loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    muted: { flexShrink: 1, fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    previewText: { gap: spacing.xs },
    listName: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    headline: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    detail: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
    error: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.danger },
  });
