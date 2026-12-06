import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Animated from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { cardEntering, cardExiting } from '@/components/Motion';
import { devLog } from '@/lib/devLog';
import { isKakaoMapLink, isNaverMapLink } from '@/lib/naverList';
import {
  classifyClipboardText,
  EMPTY_MEMORY,
  hasRecentLink,
  linkKey,
  loadRecentLinks,
  noteClipboardChanged,
  noteHandled,
  noteProbe,
  noteReturnedFromBackground,
  shouldSuggest,
  type SuggestionMemory,
} from '@/lib/clipboardLink';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 클립보드에 링크가 있는지.
 * iOS 는 내용을 읽지 않아 붙여넣기 허용 창이 뜨지 않는다. Android 는 권한 창이 없으니 읽어서 지원 링크일 때만 true
 */
async function clipboardHasLink(): Promise<{ hasLink: boolean; key: string | null }> {
  try {
    if (Platform.OS === 'ios') return { hasLink: await Clipboard.hasUrlAsync(), key: null };
    if (Platform.OS === 'android') {
      const read = classifyClipboardText(await Clipboard.getStringAsync());
      return read.kind === 'supported' ? { hasLink: true, key: linkKey(read.url) } : { hasLink: false, key: null };
    }
    return { hasLink: false, key: null };
  } catch {
    return { hasLink: false, key: null };
  }
}

/** 버튼을 눌렀을 때만 내용을 읽는다 (iOS 는 이때 붙여넣기 허용 창이 뜰 수 있다) */
async function readClipboardText(): Promise<string> {
  if (Platform.OS === 'ios') {
    try {
      // 허용하지 않으면 null. 다시 묻지 않도록 getStringAsync 로 한 번 더 읽지 않는다
      return (await Clipboard.getUrlAsync()) ?? '';
    } catch {
      // getUrlAsync 자체가 실패한 경우에만 문자열로 읽는다
    }
  }
  try {
    return await Clipboard.getStringAsync();
  } catch {
    return '';
  }
}

/**
 * 홈 위쪽의 "복사한 링크로 장소를 찾을까요?" 카드.
 * 홈이 포커스되거나 앱이 앞으로 나올 때 링크가 있는지만 확인하고, 판정은 lib/clipboardLink.ts 가 한다.
 */
export function ClipboardSuggestion() {
  const styles = useThemedStyles(makeStyles);
  const [visible, setVisible] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mem = useRef<SuggestionMemory>(EMPTY_MEMORY);
  const focused = useRef(false);

  const probe = useCallback(async () => {
    const { hasLink, key } = await clipboardHasLink();
    mem.current = noteProbe(mem.current, hasLink, Date.now(), key);
    const show = shouldSuggest(mem.current, hasLink);
    setVisible(show);
    if (show) setNotice(null);
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void probe();
      return () => {
        focused.current = false;
        setNotice(null);
      };
    }, [probe]),
  );

  useEffect(() => {
    // 앱이 앞으로 나오면 다시 확인한다. 지난번에 분석했다면 다른 링크를 복사해 왔을 수 있어 다시 띄운다
    const appSub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      mem.current = noteReturnedFromBackground(mem.current, Date.now());
      if (focused.current) void probe();
    });
    // 앱이 앞에 있는 동안 복사하면 이벤트가 온다
    let clipSub: { remove(): void } | null = null;
    try {
      clipSub = Clipboard.addClipboardListener(() => {
        mem.current = noteClipboardChanged(mem.current, Date.now());
        if (focused.current) void probe();
      });
    } catch {
      clipSub = null;
    }
    return () => {
      appSub.remove();
      clipSub?.remove();
    };
  }, [probe]);

  const onDismiss = () => {
    mem.current = noteHandled(mem.current, Date.now());
    setVisible(false);
    setNotice(null);
  };

  const onFind = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const read = classifyClipboardText(await readClipboardText());
      mem.current = noteHandled(mem.current, Date.now(), read.kind === 'supported' ? 'analyzed' : 'dismissed');
      setVisible(false);
      if (read.kind === 'supported') {
        const seen = hasRecentLink(await loadRecentLinks(AsyncStorage), read.url);
        // 이미 찾아본 링크면 저장해 둔 결과가 바로 열린다 (외부 호출 없음)
        devLog(`[home] clipboard url=${read.url} seen=${seen}`);
        router.push({ pathname: '/handle-share', params: { url: read.url } });
      } else if (read.kind === 'unsupported' && (isNaverMapLink(read.url) || isKakaoMapLink(read.url))) {
        router.push({ pathname: '/import/naver', params: { url: read.url } });
      } else if (read.kind === 'unsupported') {
        setNotice('YouTube, Instagram, TikTok 링크만 찾을 수 있어요.');
      } else {
        setNotice('복사한 링크를 읽지 못했어요. 아래 입력창에 붙여 넣어도 돼요.');
      }
    } finally {
      setBusy(false);
    }
  };

  if (visible) {
    return (
      <Animated.View entering={cardEntering} exiting={cardExiting}>
        <Card style={styles.card}>
          <Text style={styles.title} accessibilityRole="header">
            복사한 링크로 장소를 찾을까요?
          </Text>
          <Text style={styles.body}>누르면 복사한 링크를 붙여 넣어 확인해요.</Text>
          <View style={styles.actions}>
            <View style={styles.action}>
              <Button
                label="닫기"
                variant="secondary"
                onPress={onDismiss}
                accessibilityLabel="복사한 링크 제안 닫기"
                accessibilityHint="이 링크는 다시 제안하지 않아요"
              />
            </View>
            <View style={styles.action}>
              <Button
                label="장소 찾기"
                onPress={() => void onFind()}
                disabled={busy}
                accessibilityLabel="복사한 링크로 장소 찾기"
                accessibilityHint="클립보드의 영상 링크를 붙여 넣어 장소를 찾아요"
              />
            </View>
          </View>
        </Card>
      </Animated.View>
    );
  }

  if (notice) {
    return (
      <Text style={styles.notice} accessibilityRole="alert" accessibilityLiveRegion="polite">
        {notice}
      </Text>
    );
  }

  return null;
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    // 코랄 테두리로 눈에 띄게 하되 채우지는 않는다 (코랄 채움은 "장소 찾기" 버튼 하나)
    card: { gap: spacing.sm, borderColor: c.accent },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
    action: { flex: 1 },
    notice: {
      fontSize: fontSize.caption,
      lineHeight: lineHeight.body,
      color: c.textSecondary,
      paddingHorizontal: spacing.xs,
    },
  });
