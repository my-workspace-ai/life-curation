import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { Keyboard, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { PromptInput } from '@/components/PromptInput';
import { PressableScale } from '@/components/PressableScale';
import { extractFirstUrl } from '@/lib/extractUrl';
import { pollsReady, putHandoffPrompt, readPollDraft } from '@/lib/polls';
import { fontSize, fontWeight, lineHeight, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 홈에서 문장을 쓰거나(키보드 받아쓰기) 눌러 후보를 추천받고 투표로 보내는 카드. 설계 docs/product/prompt-poll.md */
export function PromptCard({ userId, compact = false }: { userId: string | null; compact?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const [text, setText] = useState('');
  /** 서버가 투표까지 보낼 준비가 됐는지. 준비됐을 때만 카드를 보여 준다 */
  const [ready, setReady] = useState(pollsReady.last);
  /** 추천 화면에서 고르던 후보나 쓰던 문장이 남아 있으면 이어 가는 링크의 문구 */
  const [draftLabel, setDraftLabel] = useState<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      const draft = readPollDraft(userId);
      setDraftLabel(draft === null ? null : draft.picks ? '고르던 후보 이어서 보기' : '쓰던 문장 이어서 쓰기');
      void pollsReady.check().then((v) => {
        if (alive) setReady(v);
      });
      return () => {
        alive = false;
      };
    }, [userId]),
  );
  const url = extractFirstUrl(text);
  const go = () => {
    if (text.trim() === '') return;
    Keyboard.dismiss();
    // 영상 링크를 여기에 붙여 넣었으면 장소를 찾는다
    if (url) {
      setText('');
      router.push({ pathname: '/handle-share', params: { url } });
      return;
    }
    putHandoffPrompt(text);
    router.push('/poll/new');
  };
  if (!ready) return null;
  return (
    <Card style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        어디로 갈지 같이 정하기
      </Text>
      {compact ? null : <Text style={styles.body}>가고 싶은 곳을 말하듯 적으면 저장한 곳부터 골라 드려요. 친구에게 투표로 보낼 수도 있어요.</Text>}
      <PromptInput value={text} onChange={setText} onSubmit={go} />
      <Button label={url ? '장소 찾기' : '추천 받기'} onPress={go} disabled={text.trim() === ''} />
      {userId !== null ? (
        <View style={styles.row}>
          {draftLabel ? (
            <PressableScale feedback="link" accessibilityRole="link" onPress={() => {
              Keyboard.dismiss();
              putHandoffPrompt('');
              router.push('/poll/new');
            }} style={styles.link}>
              <Text style={styles.linkText}>{draftLabel}</Text>
            </PressableScale>
          ) : null}
          <PressableScale feedback="link" accessibilityRole="link" onPress={() => router.push('/poll')} style={styles.link}>
            <Text style={styles.linkText}>투표와 약속 보기</Text>
          </PressableScale>
        </View>
      ) : null}
    </Card>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: { gap: spacing.md },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    row: { alignItems: 'center' },
    link: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.md },
    linkText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
  });
